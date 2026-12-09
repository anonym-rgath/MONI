"""TLS and pairing state of the agent in <data_dir>/tls/ (D2, D3, D4, D10)."""
import hmac
import json
import os
import secrets
import ssl
from datetime import datetime
from pathlib import Path

from moni import pki

_CN = "moni-agent"


class TlsError(Exception):
    """Fixed text for the admin, never an ssl traceback."""


class TlsState:
    def __init__(self, data_dir: Path):
        self.dir = Path(data_dir) / "tls"
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)  # always the same object; the server holds on to it
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2
        self._cert = None
        self._token: str | None = None

    def _p(self, name: str) -> Path:
        return self.dir / name

    @property
    def paired(self) -> bool:
        return self._p("ca.pem").exists()

    @property
    def cert_not_after(self) -> datetime:
        return self._cert.not_valid_after_utc

    def ensure(self, now: datetime) -> None:
        if not self._p("cert.pem").exists():
            self._provisional(now)
        else:
            self._recover()
            if not self.paired and not self._p("pairing.json").exists():
                self._new_token()
        self._load()

    def _recover(self) -> None:
        """Crash in install(): the certificate is new, the key is still pending_key.pem; complete the pair."""
        try:
            cert = pki.load_cert(self._p("cert.pem").read_bytes())
            if pki.matches_key(cert, pki.load_key(self._p("key.pem").read_bytes())):
                return
            pending = self._p("pending_key.pem")
            if pending.exists() and pki.matches_key(cert, pki.load_key(pending.read_bytes())):
                os.replace(pending, self._p("key.pem"))
                return
        except ValueError:  # file broken: treat like a mismatched pair
            pass
        raise TlsError("Agent certificate and key do not match – "
                       "run 'python -m moni.cli pair reset' and pair the agent again")

    def _provisional(self, now: datetime) -> None:
        self.dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Certificate and CA first: if it stops halfway, ensure() recreates everything on the next start.
        for name in ("ca.pem", "cert.pem", "pending_key.pem"):
            self._p(name).unlink(missing_ok=True)
        key = pki.new_key()
        pki.write_private(self._p("key.pem"), pki.key_pem(key))
        cert = pki.self_signed(key, _CN, ["localhost"], now, 3650)
        pki.write_private(self._p("cert.pem"), pki.cert_pem(cert))
        self._cert = cert
        self._new_token()

    def _new_token(self) -> None:
        token = secrets.token_urlsafe(32)
        pki.write_private(self._p("pairing.json"), json.dumps({"token": token}).encode())
        self._token = token

    def _load(self) -> None:
        cert_pem, key_pem = self._p("cert.pem").read_bytes(), self._p("key.pem").read_bytes()
        ca_pem = self._p("ca.pem").read_bytes() if self.paired else None
        pj = self._p("pairing.json")
        self._token = json.loads(pj.read_bytes())["token"] if pj.exists() else None
        pki.server_context(cert_pem, key_pem, ca_pem)  # check fresh first, so the running context is never half loaded
        pki.load_chain_into(self.context, cert_pem, key_pem)
        if ca_pem is not None:
            self.context.load_verify_locations(cadata=ca_pem.decode())
            self.context.verify_mode = ssl.CERT_OPTIONAL
        self._cert = pki.load_cert(cert_pem)

    def pairing_code(self, public_url: str) -> str | None:
        if self.paired or self._token is None:
            return None
        code = f"moni-pair-v1:{pki.fingerprint(self._cert)}:{self._token}"
        return f"{code}:{public_url}" if public_url else code

    def check_token(self, token: str) -> bool:
        if self.paired or self._token is None:
            return False
        # isascii first: lone surrogates or non-ASCII letters must not raise
        return isinstance(token, str) and token.isascii() and hmac.compare_digest(token.encode(), self._token.encode())

    def new_csr(self) -> bytes:
        """Call only in the event loop thread, like install(): never change pairing state and SSLContext in parallel."""
        key = pki.new_key()
        pki.write_private(self._p("pending_key.pem"), pki.key_pem(key))
        return pki.make_csr(key, _CN)

    def install(self, cert_pem: bytes, ca_pem: bytes, now: datetime) -> None:
        """Call only in the event loop thread (reloads the running SSLContext, which is not thread-safe)."""
        ok = False
        try:
            key_pem = self._p("pending_key.pem").read_bytes()
            cert, ca = pki.load_cert(cert_pem), pki.load_cert(ca_pem)
            cert.verify_directly_issued_by(ca)
            ok = (pki.matches_key(cert, pki.load_key(key_pem)) and pki.has_eku(cert, "server")
                  and cert.not_valid_before_utc <= now <= cert.not_valid_after_utc)
            if ok:
                pki.server_context(cert_pem, key_pem, ca_pem)  # everything ssl checks, before the first write
        except Exception:  # trust boundary: every error yields the same fixed message
            ok = False
        if not ok:  # outside of except, so no __context__ comes along
            raise ValueError("Certificate does not match")
        # Order for ensure(): pending_key.pem stays until the last step, then it replaces key.pem atomically
        # cert.pem before ca.pem: if it stops in between, the agent stays unpaired and ensure() can have it paired again
        pki.write_private(self._p("cert.pem"), cert_pem)
        pki.write_private(self._p("ca.pem"), ca_pem)
        self._p("pairing.json").unlink(missing_ok=True)
        os.replace(self._p("pending_key.pem"), self._p("key.pem"))
        self._load()

    def reset(self, now: datetime, public_url: str = "") -> str:
        """D10: new key, provisional certificate, new token. Takes effect only after the agent restarts."""
        self._provisional(now)
        return self.pairing_code(public_url)
