"""Pairing with an agent via pairing code (D2): pin the fingerprint, fetch the CSR, sign, hand over the certificate.

Never pairing token, code or response contents in error messages or logs.
"""
import base64
import hashlib
import hmac
import http.client
import json
import logging
import re
import ssl
import time
from datetime import datetime
from urllib.parse import urlsplit

from moni import pki
from moni.secretbox import SecretError
from .ca import ManagerPki
from .poller import AgentClient, AgentError
from .servers import Server, ServerStore

log = logging.getLogger("moni.manager.pairing")

_PART = re.compile(r"[A-Za-z0-9_-]{43}")  # fingerprint (SHA-256) and token_urlsafe(32), both base64url without "="
_INVALID = "Pairing code is invalid"
_FP_MISMATCH = "Agent fingerprint does not match the pairing code"
_UNREACHABLE = "Agent unreachable"
_BAD_ANSWER = "Invalid response from the agent"
_LOCAL = "Manager certificates not readable"
_PAIRED_BUT = ("Agent was paired but does not respond as expected – run 'python -m moni.cli pair reset' "
               "on the agent and pair again")
_TOO_SLOW = "Pairing takes too long"
_MAX_BODY = 64 * 1024
_clock = time.monotonic
_AGENT_STATUS = {401: (401, "Invalid pairing token"), 409: (409, "Agent is already paired"),
                 422: (502, "Certificate does not match")}


class PairingError(Exception):
    """Fixed text; `status` is the HTTP status for the manager API."""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


def parse_code(code) -> tuple[str, str, str | None]:
    parts = code.split(":", 3) if isinstance(code, str) else []
    if not (len(parts) >= 3 and parts[0] == "moni-pair-v1" and _PART.fullmatch(parts[1]) and _PART.fullmatch(parts[2])
            and (len(parts) == 3 or parts[3])):
        raise ValueError(_INVALID)
    return parts[1], parts[2], parts[3] if len(parts) == 4 else None


def _pinned_context() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    # the only exception to the CA check: the fingerprint is compared by hand before the first request
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    return ctx


def _fingerprint(der: bytes) -> str:  # like pki.fingerprint, directly over the DER
    return base64.urlsafe_b64encode(hashlib.sha256(der).digest()).rstrip(b"=").decode()


def _post(conn: http.client.HTTPSConnection, path: str, token: str, body: dict | None = None,
          deadline: float = float("inf")) -> tuple[int, bytes]:
    if _clock() > deadline:  # before sending: up to here the agent is not paired
        raise PairingError(_TOO_SLOW, 504)
    conn.request("POST", path, body=json.dumps(body).encode() if body is not None else b"",
                 headers={"X-Moni-Pairing-Token": token, "Content-Type": "application/json", "Accept": "application/json"})
    r = conn.getresponse()
    return r.status, r.read(_MAX_BODY + 1)


def _agent_error(status: int) -> PairingError:
    st, msg = _AGENT_STATUS.get(status, (502, f"Agent responds with HTTP {status}"))
    return PairingError(msg, st)


def _local(mp: ManagerPki, client: bool = False):
    """Everything that can fail locally, before the first contact with the agent: otherwise it would wrongly say "unreachable"."""
    try:
        out = mp.agent_signer(), mp.ca_pem.decode(), mp.client_context() if client else None
    except (SecretError, OSError, ValueError):  # ssl.SSLError is an OSError
        out = None
    if out is None:  # outside of except: no __context__ with paths or key contents
        raise PairingError(_LOCAL, 500)
    return out


def _signed(sign, csr_answer, host: str, now: datetime) -> bytes | PairingError:
    try:
        return sign(csr_answer["csr"].encode(), host, now)
    except (ValueError, KeyError, TypeError, AttributeError):  # the agent's response is not trustworthy
        return PairingError(_BAD_ANSWER)


def _exchange(conn, token: str, host: str, sign, ca_pem: str, now: datetime, deadline: float) -> PairingError | int:
    status, body = _post(conn, "/api/v1/tls/csr", token, deadline=deadline)
    if status != 200:
        return _agent_error(status)
    try:
        answer = json.loads(body) if len(body) <= _MAX_BODY else None
    except ValueError:
        answer = None
    cert_pem = _signed(sign, answer, host, now)
    if isinstance(cert_pem, PairingError):
        return cert_pem
    status, _ = _post(conn, "/api/v1/tls/cert", token, {"certificate": cert_pem.decode(), "ca": ca_pem}, deadline)
    if status != 204:
        return _agent_error(status)
    return int(pki.load_cert(cert_pem).not_valid_after_utc.timestamp())


def renew(client: AgentClient, url: str, mp: ManagerPki, now: datetime) -> int:
    """Renews the certificate of a paired agent via mTLS; returns the new expiry date (Unix seconds)."""
    sign, ca_pem, _ = _local(mp)
    cert_pem = _signed(sign, client.post("/api/v1/tls/csr", {}), urlsplit(url).hostname, now)
    if isinstance(cert_pem, PairingError):
        raise cert_pem
    client.post("/api/v1/tls/cert", {"certificate": cert_pem.decode(), "ca": ca_pem})
    return int(pki.load_cert(cert_pem).not_valid_after_utc.timestamp())


def pair(url: str, code: str, mp: ManagerPki, now: datetime, timeout: float) -> int:
    """Pairs the agent at `url`; returns the expiry date of its new certificate (Unix seconds).

    `timeout` applies per socket operation; all steps together may take at most 3 x timeout (504).
    """
    deadline = _clock() + timeout * 3
    fp, token, _ = parse_code(code)
    u = urlsplit(url)
    if u.scheme != "https" or not u.hostname:
        raise ValueError("mTLS requires an https:// URL")
    host, port = u.hostname, u.port or 443
    pki.san_for_host(host)  # invalid host: abort before the agent sees anything
    sign, ca_pem, ctx = _local(mp, client=True)
    result: PairingError | int
    conn = http.client.HTTPSConnection(host, port, context=_pinned_context(), timeout=timeout)
    try:
        conn.connect()
        conn.auto_open = 0  # never silently reconnect: the new connection would not be pinned (NotConnected)
        if not hmac.compare_digest(_fingerprint(conn.sock.getpeercert(binary_form=True) or b"").encode(), fp.encode()):
            result = PairingError(_FP_MISMATCH)
        else:  # the same pinned connection for CSR and certificate
            result = _exchange(conn, token, host, sign, ca_pem, now, deadline)
    except (OSError, http.client.HTTPException):  # connection, timeout, TLS abort
        result = PairingError(_UNREACHABLE)
    finally:
        conn.close()
    if isinstance(result, PairingError):  # outside of except: no __context__ with connection details
        raise result
    # control request with real CA and host name verification; from here on the agent is already paired
    if _clock() > deadline:  # the agent is paired from here on: the same hint as for a failed control request
        log.warning("Overall pairing deadline exceeded before the control request")
        raise PairingError(_PAIRED_BUT, 504)
    try:
        info = AgentClient(url, "", {}, timeout, ssl_context=ctx).get("/api/v1/info")
        reason = None if info.get("paired") is True else "Agent does not confirm the pairing"
    except AgentError as e:
        reason = "Agent TLS verification failed" if e.fatal else _UNREACHABLE
    if reason is not None:  # outside of except; reason only to the log, the admin needs the hint about pair reset
        log.warning("Control request after pairing failed: %s", reason)
        raise PairingError(_PAIRED_BUT)
    return result


def add_server(store: ServerStore, mp: ManagerPki, name: str, code, url: str | None, now: datetime,
               timeout: float) -> Server:
    """Shared flow for API and CLI: check everything possible without the agent, then pair and store."""
    _, _, code_url = parse_code(code)
    if url and code_url and url.rstrip("/") != code_url.rstrip("/"):
        raise ValueError("URL in the pairing code does not match")
    url = url or code_url
    if not url:
        raise ValueError("URL missing")
    store.check_mtls(name, url)
    return store.add_mtls(name, url, pair(url, code, mp, now, timeout))
