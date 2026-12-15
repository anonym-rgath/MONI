"""Manager CA and client certificate in <data_dir>/tls/ (D1, D4). Private keys exist only encrypted with SecretBox."""
import os
import ssl
from datetime import datetime
from pathlib import Path
from typing import Callable

from cryptography import x509

from moni import pki
from moni.fsutil import write_private, write_temp
from moni.secretbox import SecretBox

CLIENT_CN = "moni-manager"
_AGENT_CN = "moni-agent"
_CLIENT_DAYS, _CLIENT_RENEW_DAYS = 365, 60
_AGENT_DAYS = 90
_HTTPS_CN = "moni-manager-https"  # never CLIENT_CN; SANs can be longer than the 64 characters of a CN
_HTTPS_DAYS, _HTTPS_RENEW_DAYS = 397, 30
_KEY_FILES = ("ca.key.enc", "client.key.enc")


class ManagerPki:
    def __init__(self, data_dir: Path, box: SecretBox):
        self.dir = Path(data_dir) / "tls"
        self._box = box
        self._cached: tuple[bytes, ssl.SSLContext] | None = None  # (client.crt, context); swapped as a whole, thread-safe
        self._ca: tuple[bytes, object, object] | None = None  # (ca.crt, key, certificate); swapped as a whole

    def _p(self, name: str) -> Path:
        return self.dir / name

    def _key_pem(self, name: str) -> bytes:
        return self._box.decrypt(self._p(name).read_text()).encode()

    def _write_key(self, name: str, key) -> None:
        write_private(self._p(name), self._box.encrypt(pki.key_pem(key).decode()).encode())

    def _ca_pair(self):
        """Decrypt the CA key once and keep it; re-read as soon as ca.crt changes."""
        pem, cached = self.ca_pem, self._ca
        if cached is None or cached[0] != pem:
            cached = self._ca = (pem, pki.load_key(self._key_pem("ca.key.enc")), pki.load_cert(pem))
        return cached[1], cached[2]

    @property
    def ca_pem(self) -> bytes:
        return self._p("ca.crt").read_bytes()

    def expiries(self, https: bool) -> dict[str, int]:
        """Expiry (Unix seconds) of the manager's own certificates for alerting; missing or broken files are left out
        (ensure and ensure_https replace them)."""
        names = {"manager_ca": "ca.crt", "manager_client": "client.crt"}
        if https:
            names["manager_https"] = "https.crt"
        out = {}
        for label, file in names.items():
            try:
                out[label] = int(pki.load_cert(self._p(file).read_bytes()).not_valid_after_utc.timestamp())
            except (OSError, ValueError):
                continue
        return out

    def ensure(self, now: datetime) -> None:
        """Creates CA and client certificate; renews the client certificate from 60 days remaining validity (D1)."""
        self.dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        have = self._p("ca.crt").exists(), self._p("ca.key.enc").exists()
        if have == (False, False):  # first start: without a CA no agent can be paired yet
            key, cert = pki.create_ca(now)
            self._write_key("ca.key.enc", key)
            write_private(self._p("ca.crt"), pki.cert_pem(cert))
        elif not all(have):  # never silently a new CA: all pairings would become invalid (D1, P4-R5)
            raise RuntimeError("CA files incomplete (ca.crt or ca.key.enc missing) – restore the backup or "
                               "delete both to create a new CA (all pairings are lost)")
        ca_key, ca_cert = pki.load_key(self._key_pem("ca.key.enc")), pki.load_cert(self.ca_pem)
        if not pki.matches_key(ca_cert, ca_key):
            raise RuntimeError("CA key does not match the CA certificate")
        if self._client_ok(ca_cert, now):
            return
        key = pki.new_key()
        cert = pki.issue(ca_key, ca_cert, pki.make_csr(key, CLIENT_CN), cn=CLIENT_CN, sans=[CLIENT_CN], usage="client",
                         now=now, days=_CLIENT_DAYS)
        self._write_key("client.key.enc", key)  # if it then does not match the certificate, the next call renews it
        write_private(self._p("client.crt"), pki.cert_pem(cert))

    def ensure_https(self, hostnames: tuple[str, ...], now: datetime) -> bool:
        """HTTPS certificate for nginx (D7); True if newly written (from 30 days remaining or with new host names)."""
        ca_key, ca_cert = self._ca_pair()
        if self._https_ok(ca_cert, list(hostnames), now):
            return False
        key = pki.new_key()
        cert = pki.issue(ca_key, ca_cert, pki.make_csr(key, _HTTPS_CN), cn=_HTTPS_CN, sans=list(hostnames),
                         usage="server", now=now, days=_HTTPS_DAYS)
        write_private(self._p("https.key"), pki.key_pem(key))  # plaintext with 0600, nginx needs it that way (D4)
        write_private(self._p("https.crt"), pki.cert_pem(cert))
        return True

    def _https_ok(self, ca_cert, hostnames: list[str], now: datetime) -> bool:
        try:
            cert = pki.load_cert(self._p("https.crt").read_bytes())
            cert.verify_directly_issued_by(ca_cert)
            sans = [str(n.value) for n in cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value]
            return (sans == hostnames and pki.days_left(cert, now) >= _HTTPS_RENEW_DAYS
                    and pki.matches_key(cert, pki.load_key(self._p("https.key").read_bytes())))
        except Exception:  # missing, broken or from an old CA: replaceable at any time
            return False

    def _client_ok(self, ca_cert, now: datetime) -> bool:
        try:
            cert = pki.load_cert(self._p("client.crt").read_bytes())
            cert.verify_directly_issued_by(ca_cert)
            return (pki.matches_key(cert, pki.load_key(self._key_pem("client.key.enc")))
                    and pki.days_left(cert, now) >= _CLIENT_RENEW_DAYS)
        except Exception:  # missing, broken or from an old CA: the client certificate is replaceable at any time
            return False

    def agent_signer(self) -> Callable[[bytes, str, datetime], bytes]:
        """Reads CA key and certificate right away, so local errors show up before any contact with the agent (P4-R4)."""
        ca_key, ca_cert = self._ca_pair()

        def sign(csr_pem: bytes, host: str, now: datetime) -> bytes:
            """The SAN comes from the host of the agent URL, never from the CSR (D1)."""
            return pki.cert_pem(pki.issue(ca_key, ca_cert, csr_pem, cn=_AGENT_CN, sans=pki.san_for_host(host),
                                          usage="server", now=now, days=_AGENT_DAYS))
        return sign

    def sign_agent(self, csr_pem: bytes, host: str, now: datetime) -> bytes:
        return self.agent_signer()(csr_pem, host, now)

    def client_context(self) -> ssl.SSLContext:
        """Strict client context with the Moni CA and client certificate; rebuilt as soon as client.crt changes.

        After building it is only read, so the poller threads may share it.
        """
        crt = self._p("client.crt").read_bytes()
        cached = self._cached
        if cached is not None and cached[0] == crt:
            return cached[1]
        ctx = pki.client_context(self.ca_pem, crt, self._key_pem("client.key.enc"))
        self._cached = (crt, ctx)
        return ctx

    def prepare_reencrypt(self) -> tuple[int, Callable[[], None], Callable[[], None]]:
        """Writes the re-encrypted keys as temporary files; `commit` puts them in place, `abort` discards them."""
        staged: list[tuple[Path, Path]] = []

        def abort() -> None:
            for tmp, _ in staged:
                tmp.unlink(missing_ok=True)

        def commit() -> None:
            try:
                for tmp, path in staged:
                    os.replace(tmp, path)
            finally:
                abort()  # only leftovers after an error; files put in place no longer exist under the tmp name

        try:
            for name in _KEY_FILES:
                path = self._p(name)
                if path.exists():  # never started: nothing to rotate
                    staged.append((write_temp(path, self._box.rotate(path.read_text()).encode()), path))
        except BaseException:
            abort()
            raise
        return len(staged), commit, abort
