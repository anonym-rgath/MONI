"""One authentication for all routes: bearer token (agent and manager), session cookie (manager only)
or the manager's client certificate (only a paired agent with TLS, D3)."""
import hmac
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import Request

from .. import pki
from ..errors import ApiProblem
from ..manager import db
from ..timeutil import utcnow
from . import audit
from .sessions import COOKIE, Session, SessionStore
from .tokens import SCOPES
from .users import User, UserStore

log = logging.getLogger("moni.auth")
_UNAUTH = {"WWW-Authenticate": "Bearer"}
_SAFE = ("GET", "HEAD", "OPTIONS")
MANAGER_CN = "moni-manager"
RANK = {"read": 1, "admin": 2}  # admin includes read
if set(RANK) != SCOPES:
    raise RuntimeError("RANK and tokens.SCOPES do not match")


@dataclass(frozen=True)
class Principal:
    scope: str
    actor: str
    user_id: int | None
    session: Session | None = field(default=None, repr=False)


def client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def manager_cert(request: Request) -> bool:
    """D3: peer certificate with EKU clientAuth, CN moni-manager, valid in time and signed by the stored CA.

    OpenSSL has already checked the chain; this is an additional safeguard. Every error yields False.
    """
    if request.app.state.settings.role != "agent":
        return False
    tls = getattr(request.app.state, "tls", None)  # only set in the agent role with MONI_TLS=on
    if tls is None or not tls.paired:
        return False
    try:
        cert = pki.load_cert(request.scope["extensions"]["tls"]["client_cert_chain"][0].encode())
        ca = pki.load_cert((tls.dir / "ca.pem").read_bytes())
        ca.public_key().verify(cert.signature, cert.tbs_certificate_bytes, ec.ECDSA(cert.signature_hash_algorithm))
        now = utcnow()
        return (pki.has_eku(cert, "client") and pki.common_name(cert) == MANAGER_CN
                and cert.not_valid_before_utc <= now <= cert.not_valid_after_utc)
    except Exception:
        return False


_MANAGER = Principal("read", "manager", None)
_DENIED_EVERY = 60  # seconds: at most one audit entry per caller, action and IP, so probing cannot flood the log


def _denied(request: Request, actor: str, action: str) -> None:
    """Audit for a rejected token or a missing right (manager only, the agent has no DB). Never the token itself."""
    if request.app.state.settings.role != "manager":
        return
    ip = client_ip(request)
    now = int(time.time())
    seen: dict | None = getattr(request.app.state, "audit_denied", None)
    if seen is None:
        seen = request.app.state.audit_denied = {}
    key = (actor, action, ip)
    if now - seen.get(key, -_DENIED_EVERY) < _DENIED_EVERY:
        return
    if len(seen) > 10_000:  # bounded memory under a spray of addresses
        seen.clear()
    seen[key] = now
    try:
        with db.request_conn(request) as conn:
            audit.record(conn, actor, action, ip=ip, details={"method": request.method, "path": request.url.path}, now=now)
    except Exception as e:  # the 401/403 answer must not turn into a 500
        log.error("Audit of a denied request failed (%s)", type(e).__name__)


def _bearer(request: Request):
    parts = request.headers.get("authorization", "").split(" ")
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1]:
        raise ApiProblem(401, "token_invalid", "Token missing or invalid", headers=_UNAUTH)
    try:
        tok = request.app.state.tokens.verify(parts[1])
    except Exception as e:  # never details or tokens to the outside
        log.error("Token check failed (%s)", type(e).__name__)
        raise ApiProblem(500, "internal_error", "Internal error") from None
    if tok is None:
        _denied(request, "anonymous", "access.token_rejected")
        raise ApiProblem(401, "token_invalid", "Token missing or invalid", headers=_UNAUTH)
    return tok


def _session(request: Request, stages: tuple[str, ...]) -> tuple[Session, User]:
    plain = request.cookies.get(COOKIE)
    s = user = None
    if plain and request.app.state.settings.role == "manager":
        # role and status fresh from the DB on every request, so demoting and disabling take effect immediately
        with db.request_conn(request) as conn:
            s = SessionStore(conn, request.app.state.settings).get(plain, int(time.time()))
            user = UserStore(conn, request.app.state.box).get(s.user_id) if s else None
    if s is None or s.stage not in stages or user is None or user.disabled:
        raise ApiProblem(401, "not_signed_in", "Not signed in", headers=_UNAUTH)
    if request.method not in _SAFE and not hmac.compare_digest(
            request.headers.get("x-csrf-token", "").encode(), s.csrf.encode()):
        raise ApiProblem(403, "csrf_invalid", "CSRF token missing or invalid")
    return s, user


def require_scope(scope: str) -> Callable[[Request], Principal]:
    if scope not in RANK:
        raise ValueError(f"Unknown scope: {scope!r}")

    def dep(request: Request) -> Principal:
        if scope == "read" and manager_cert(request):  # the certificate wins over a bearer token
            return _MANAGER
        # Only the Bearer scheme excludes the cookie, even if the token is broken; other schemes (e.g. Basic
        # from a proxy in front) do not count. The agent only knows tokens.
        scheme = request.headers.get("authorization", "").split(" ", 1)[0]
        if scheme.lower() == "bearer" or request.app.state.settings.role != "manager":
            tok = _bearer(request)
            if tok.created_by is not None and request.app.state.settings.role == "manager":
                with db.request_conn(request) as conn:  # N7: a disabled or deleted creator locks the token immediately
                    owner = UserStore(conn, request.app.state.box).get(tok.created_by)
                if owner is None or owner.disabled:
                    _denied(request, f"token:{tok.id}", "access.token_rejected")
                    raise ApiProblem(401, "token_invalid", "Token missing or invalid", headers=_UNAUTH)
            if RANK.get(tok.scope, 0) < RANK[scope]:
                _denied(request, f"token:{tok.id}", "access.denied")
                raise ApiProblem(403, "scope_missing", "Token lacks the required scope")
            return Principal(tok.scope, f"token:{tok.id}", None)
        s, user = _session(request, ("full",))
        have = "admin" if user.role == "admin" else "read"
        if RANK[have] < RANK[scope]:
            _denied(request, f"user:{user.email}", "access.denied")
            raise ApiProblem(403, "permission_denied", "Permission denied")
        return Principal(have, f"user:{user.email}", user.id, s)
    return dep


def require_manager() -> Callable[[Request], Principal]:
    """Only the manager signed in by certificate (D9); a valid token of any kind yields 403."""
    def dep(request: Request) -> Principal:
        if manager_cert(request):
            return _MANAGER
        _bearer(request)  # without or with an invalid token: 401
        raise ApiProblem(403, "manager_only", "Only for the manager")
    return dep


def require_stage(*stages: str) -> Callable[[Request], tuple[Session, User]]:
    """Session cookie only, for the sign-in steps (e.g. "mfa", "enroll")."""
    def dep(request: Request) -> tuple[Session, User]:
        return _session(request, stages)
    return dep
