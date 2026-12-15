"""OIDC sign-in of the manager (D3, D7): authorization code flow with PKCE, state and nonce.

Accounts are never created, only previously created accounts with kind="oidc" are linked.
Never client secret, code, id_token or access_token in logs, responses, audit or error messages.
"""
import base64
import hashlib
import hmac
import http.client
import json
import logging
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from typing import Annotated

import jwt
from fastapi import APIRouter, Depends, Path, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, StrictStr, StringConstraints, field_validator

from ..errors import ApiProblem
from ..manager import db
from ..manager.poller import _OPENER  # no proxy from the environment, no redirects (like P2-R6)
from ..secretbox import SecretBox, SecretError
from . import audit
from .api import _set_cookie
from .throttle import throttle_key
from .deps import Principal, client_ip, require_scope
from .sessions import SessionStore
from .users import Conflict, User, UserStore

log = logging.getLogger("moni.oidc")
router = APIRouter(prefix="/api/v1/auth/oidc")
admin = Depends(require_scope("admin"))

FLOW_COOKIE = "moni_oidc"
FLOW_SECONDS = 600
_FLOW_ATTRS = {"path": "/api/v1/auth/oidc", "secure": True, "httponly": True, "samesite": "lax"}
_FAIL_URL = "/login?error=oidc"
_KEY = "oidc"
_MAX_BYTES = 1024 * 1024
_TIMEOUT = 10
_CACHE_SECONDS = 3600
_LEEWAY = 60
_ASYMMETRIC = {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "EdDSA"}
_ENDPOINTS = ("authorization_endpoint", "token_endpoint", "jwks_uri")
_UNREACHABLE = "OIDC provider unreachable or configuration does not match"
_ID = re.compile(r"[a-z0-9-]{1,32}")
_MAX_PROVIDERS = 10
# Microsoft's own tenant for personal accounts: no foreign tenant can set addresses there (P3-R9)
MS_CONSUMER_ISSUER = "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0"
_MS_CONSUMERS_ALIAS = "https://login.microsoftonline.com/consumers/v2.0"
_TENANT_HINT = ("For Microsoft use the tenant-specific issuer URL: "
                "https://login.microsoftonline.com/<tenant ID>/v2.0")
_CONSUMER_HINT = f"For personal Microsoft accounts enter {MS_CONSUMER_ISSUER} as issuer"


class OidcError(Exception):
    """Fixed text without token, secret or response content."""


class _UnknownKid(OidcError):
    pass


class _Hint(OidcError):
    """Configuration hint for the admin."""


# --- HTTP (the only network access) -------------------------------------------

def _https(url) -> bool:
    if not isinstance(url, str):
        return False
    try:
        p = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    return p.scheme == "https" and bool(p.hostname)


def _http(method: str, url: str, data: dict | None = None, headers: dict | None = None) -> dict:
    if not _https(url):
        raise OidcError("OIDC addresses must start with https://")
    hdrs = {"Accept": "application/json", **(headers or {})}
    body = None
    if data is not None:
        body = urllib.parse.urlencode(data).encode()
        hdrs["Content-Type"] = "application/x-www-form-urlencoded"
    req = urllib.request.Request(url, data=body, method=method, headers=hdrs)
    raw = None
    deadline = time.monotonic() + _TIMEOUT  # overall deadline: the urllib timeout only applies per socket operation
    try:
        with _OPENER.open(req, timeout=_TIMEOUT) as resp:
            buf = bytearray()
            while len(buf) <= _MAX_BYTES and (chunk := resp.read1(65536)):
                buf += chunk
                if time.monotonic() > deadline:
                    raise TimeoutError
            raw = buf
    except urllib.error.HTTPError as e:  # non-2xx and every redirect (_NoRedirect never follows)
        e.close()
    except (OSError, http.client.HTTPException, ValueError):  # URLError, timeout, abort
        pass
    data_out = None
    if raw is not None and len(raw) <= _MAX_BYTES:
        try:
            data_out = json.loads(raw)
        except (ValueError, RecursionError):
            pass
    if raw is None:  # outside of except: no __context__ with request or response details
        raise OidcError("OIDC provider unreachable")
    if not isinstance(data_out, dict):
        raise OidcError("Invalid response from the OIDC provider")
    return data_out


def _basic(client_id: str, client_secret: str) -> str:
    """client_secret_basic per RFC 6749 §2.3.1: both parts form-encoded before Base64."""
    q = urllib.parse.quote_plus
    return "Basic " + base64.b64encode(f"{q(client_id, safe='')}:{q(client_secret, safe='')}".encode()).decode()


_cache: dict[str, tuple[float, dict]] = {}  # URL -> (fetched, response); discovery and JWKS
_cache_lock = threading.Lock()
_FAIL_SECONDS = 30
_failed: dict[str, tuple[float, str]] = {}  # URL -> (time, message): an outage is remembered briefly, not queried again on every login


def reset_caches() -> None:
    with _cache_lock:
        _cache.clear()
        _failed.clear()


def _fetch(url: str, now: float, fresh: bool = False) -> dict:
    with _cache_lock:
        hit, bad = _cache.get(url), _failed.get(url)
    if hit and not fresh and 0 <= now - hit[0] < _CACHE_SECONDS:
        return hit[1]
    if bad and not fresh and 0 <= now - bad[0] < _FAIL_SECONDS:
        raise OidcError(bad[1])
    try:
        data = _http("GET", url)
    except OidcError as e:
        with _cache_lock:
            _failed[url] = (now, str(e))
        raise
    with _cache_lock:
        _failed.pop(url, None)
    with _cache_lock:
        _cache[url] = (now, data)
    return data


def _discover(issuer: str, now: float, fresh: bool = False) -> dict:
    d = _fetch(issuer.rstrip("/") + "/.well-known/openid-configuration", now, fresh)
    # /common and /organizations: multi-tenant, cause of the "nOAuth" account takeovers
    if isinstance(d.get("issuer"), str) and "{tenantid}" in d["issuer"].lower():
        raise _Hint(_TENANT_HINT)
    if (d.get("issuer") != issuer or not all(_https(d.get(k)) for k in _ENDPOINTS)
            or not isinstance(d.get("id_token_signing_alg_values_supported", []), list)):
        raise OidcError(_UNREACHABLE)
    return d


# --- configuration in meta (D7) -----------------------------------------------
# {"public_url": str | None, "providers": [{"id", "issuer", "client_id", "client_secret_enc", "label"}]}

def _check_base(url: str) -> str:
    if not _https(url) or "?" in url or "#" in url or "@" in url or not url.isprintable() or " " in url:
        raise ValueError("Address must start with https:// and must contain neither query nor fragment")
    return url


def _check_public_url(url: str) -> str:
    """Only https://host[:port]: a path would break the cookie path of moni_oidc and the fixed return targets."""
    if urllib.parse.urlsplit(_check_base(url)).path not in ("", "/"):
        raise ValueError("public_url must not contain a path")
    return url.rstrip("/")


def _stored(conn: sqlite3.Connection) -> dict:
    r = conn.execute("SELECT value FROM meta WHERE key=?", (_KEY,)).fetchone()
    return {"public_url": None, "providers": []} if r is None else json.loads(r[0])


@contextmanager
def _tx(conn: sqlite3.Connection):
    """Read and write atomically; do not commit within the CLI transaction of `secret reencrypt`."""
    if conn.in_transaction:
        yield
        return
    conn.execute("BEGIN IMMEDIATE")
    with conn:
        yield


def _put(conn: sqlite3.Connection, cfg: dict) -> None:
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (_KEY, json.dumps(cfg)))


def _find(cfg: dict, pid: str | None) -> dict | None:
    return next((p for p in cfg["providers"] if p["id"] == pid), None)


def set_public_url(conn: sqlite3.Connection, url: str) -> str:
    """Changes only public_url; secrets stay untouched."""
    url = _check_public_url(url)
    with _tx(conn):
        _put(conn, {**_stored(conn), "public_url": url})
    return url


def save_provider(conn: sqlite3.Connection, box: SecretBox, pid: str, *, issuer: str, client_id: str,
                  client_secret: str | None, label: str | None) -> None:
    """client_secret=None keeps the stored secret, only for the same provider with the same issuer and client ID."""
    if not _ID.fullmatch(pid):
        raise ValueError("Invalid provider ID")
    _check_base(issuer)
    with _tx(conn):
        cfg = _stored(conn)
        if cfg["public_url"] is None:
            raise ValueError("Set public_url first")
        old = _find(cfg, pid)
        if old is None and len(cfg["providers"]) >= _MAX_PROVIDERS:
            raise ValueError(f"At most {_MAX_PROVIDERS} SSO providers")
        # keep the secret only if it goes to the same provider; otherwise a new issuer could grab it
        if client_secret is None and (old is None or (old["issuer"], old["client_id"]) != (issuer, client_id)):
            raise ValueError("Client secret missing")
        enc = old["client_secret_enc"] if client_secret is None else box.encrypt(client_secret)
        new = {"id": pid, "issuer": issuer, "client_id": client_id, "client_secret_enc": enc, "label": label or pid}
        cfg["providers"] = [new if p is old else p for p in cfg["providers"]] if old else [*cfg["providers"], new]
        _put(conn, cfg)


def delete_provider(conn: sqlite3.Connection, pid: str) -> bool:
    with _tx(conn):
        cfg = _stored(conn)
        rest = [p for p in cfg["providers"] if p["id"] != pid]
        if len(rest) == len(cfg["providers"]):
            return False
        _put(conn, {**cfg, "providers": rest})
    return True


def provider(conn: sqlite3.Connection, pid: str) -> dict | None:
    """Provider without secret, or None."""
    p = _find(_stored(conn), pid)
    return None if p is None else {k: v for k, v in p.items() if k != "client_secret_enc"}


def load_provider(conn: sqlite3.Connection, box: SecretBox, pid: str) -> dict | None:
    """Provider with decrypted secret and public_url, or None."""
    cfg = _stored(conn)
    p = _find(cfg, pid)
    if p is None:
        return None
    out = {k: v for k, v in p.items() if k != "client_secret_enc"}
    return {**out, "client_secret": box.decrypt(p["client_secret_enc"]), "public_url": cfg["public_url"]}


def reencrypt(conn: sqlite3.Connection, box: SecretBox) -> int:
    with _tx(conn):
        cfg = _stored(conn)
        ps = [p for p in cfg["providers"] if p.get("client_secret_enc")]
        for p in ps:
            p["client_secret_enc"] = box.rotate(p["client_secret_enc"])
        if ps:
            _put(conn, cfg)
    return len(ps)


# --- running sign-ins ---------------------------------------------------------

def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Flows:
    """state -> (nonce, PKCE verifier, start, provider); in memory only, every state can be used once.

    Provider = (id, issuer, client_id) at the time of the start.
    """
    MAX = 1000

    def __init__(self):
        self._d: dict[str, tuple[str, str, float, tuple]] = {}
        self._lock = threading.Lock()

    def add(self, now: float, provider: tuple) -> tuple[str, str, str]:
        state, nonce, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        with self._lock:
            for s in [s for s, e in self._d.items() if now - e[2] >= FLOW_SECONDS]:
                del self._d[s]
            while len(self._d) >= self.MAX:  # oldest first (insertion order)
                del self._d[next(iter(self._d))]
            self._d[state] = (nonce, verifier, now, provider)
        return state, nonce, _b64(hashlib.sha256(verifier.encode()).digest())

    def pop(self, state: str, now: float) -> tuple[str, str, tuple] | None:
        with self._lock:
            e = self._d.pop(state, None)
        if e is None or now - e[2] >= FLOW_SECONDS:
            return None
        return e[0], e[1], e[3]


# --- ID-Token -----------------------------------------------------------------

def validate_id_token(id_token: str, *, issuer: str, client_id: str, nonce: str, jwks: dict, algs: list[str],
                      now: float) -> dict:
    allowed = [a for a in algs if isinstance(a, str) and a in _ASYMMETRIC]
    claims = None
    unknown_kid = False
    try:
        header = jwt.get_unverified_header(id_token)
        alg, kid = header.get("alg"), header.get("kid")
        if alg in allowed:  # before the key lookup: "none" and HS* never get to the key
            keys = [k for k in jwt.PyJWKSet.from_dict(jwks).keys if k.public_key_use != "enc"]
            match = [k for k in keys if k.key_id == kid] if kid is not None else keys if len(keys) == 1 else []
            if match:
                claims = jwt.decode(id_token, match[0], algorithms=allowed, audience=client_id, issuer=issuer,
                                    leeway=_LEEWAY, options={"require": ["exp", "iat", "iss", "aud", "sub"]})
            else:
                unknown_kid = True
    except (jwt.PyJWTError, ValueError, TypeError, KeyError, AttributeError):
        claims = None
    if unknown_kid:  # outside of except: no __context__ with token content
        raise _UnknownKid("ID token invalid")
    if claims is None or not _claims_ok(claims, client_id, nonce, now):
        raise OidcError("ID token invalid")
    return claims


def _claims_ok(c: dict, client_id: str, nonce: str, now: float) -> bool:
    sub, got, aud = c.get("sub"), c.get("nonce"), c.get("aud")
    if not isinstance(sub, str) or not sub or len(sub) > 255 or not isinstance(got, str):
        return False
    if not hmac.compare_digest(got.encode("utf-8", "surrogatepass"), nonce.encode()):
        return False
    if (isinstance(aud, list) and len(aud) > 1 or "azp" in c) and c.get("azp") != client_id:
        return False
    # PyJWT checks against the clock; here additionally against the caller's `now`
    return int(c["exp"]) > now - _LEEWAY and int(c["iat"]) <= now + _LEEWAY


# --- routes --------------------------------------------------------------------

Url = Annotated[StrictStr, StringConstraints(max_length=1024)]
ProviderId = Annotated[str, Path(pattern=r"^[a-z0-9-]{1,32}$")]
_NOT_FOUND = "SSO provider not found"


class PublicUrlBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    public_url: Url

    @field_validator("public_url")
    @classmethod
    def _url(cls, v: str) -> str:
        return _check_public_url(v)


class ProviderBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    issuer: Url
    client_id: Annotated[StrictStr, StringConstraints(min_length=1, max_length=255)]
    client_secret: Annotated[StrictStr, StringConstraints(min_length=1, max_length=1024)] | None = None
    label: Annotated[StrictStr, StringConstraints(min_length=1, max_length=64)] | None = None

    @field_validator("issuer")
    @classmethod
    def _base(cls, v: str) -> str:
        return _check_base(v)

    @field_validator("client_id", "label")
    @classmethod
    def _printable(cls, v: str | None) -> str | None:
        if v is not None and (not v.isprintable() or not v.strip()):
            raise ValueError("Control characters are not allowed, text must not be empty")
        return v


def _provider_out(p: dict) -> dict:
    return {"id": p["id"], "issuer": p["issuer"], "client_id": p["client_id"], "label": p["label"],
            "client_secret_set": bool(p.get("client_secret_enc"))}


def _redirect_uri(public_url: str, pid: str) -> str:
    """Own redirect URI per provider: mix-up protection per RFC 9700 §4.4 (P3-R10)."""
    return f"{public_url}/api/v1/auth/oidc/callback/{pid}"


@router.get("")
def status(request: Request):
    with db.request_conn(request) as conn:
        cfg = _stored(conn)
    return {"providers": [{"id": p["id"], "label": p["label"]} for p in cfg["providers"]]}


@router.put("/public-url")
def put_public_url(request: Request, body: PublicUrlBody, principal: Principal = admin):
    with db.request_conn(request) as conn:
        url = set_public_url(conn, body.public_url)
        audit.record(conn, principal.actor, "oidc.config_changed", ip=client_ip(request), details={"public_url": True})
    return {"public_url": url}


@router.get("/providers")
def list_providers(request: Request, principal: Principal = admin):
    with db.request_conn(request) as conn:
        cfg = _stored(conn)
    return {"public_url": cfg["public_url"], "providers": [_provider_out(p) for p in cfg["providers"]]}


@router.put("/providers/{pid}")
def put_provider(request: Request, pid: ProviderId, body: ProviderBody, principal: Principal = admin):
    if body.issuer.rstrip("/").lower() == _MS_CONSUMERS_ALIAS:  # alias: tokens carry the GUID issuer
        raise ApiProblem(422, "oidc_consumer_issuer", _CONSUMER_HINT)
    try:
        _discover(body.issuer, time.time(), fresh=True)
    except _Hint as e:
        raise ApiProblem(422, "invalid_input", str(e)) from None
    except OidcError:
        raise ApiProblem(422, "provider_unreachable", _UNREACHABLE) from None
    with db.request_conn(request) as conn:
        try:
            save_provider(conn, request.app.state.box, pid, **body.model_dump())
        except ValueError as e:  # texts never name the secret
            raise ApiProblem(422, "invalid_input", str(e)) from None
        audit.record(conn, principal.actor, "oidc.config_changed", target=pid, ip=client_ip(request),
                     details={"provider": pid})
        return _provider_out(_find(_stored(conn), pid))


@router.delete("/providers/{pid}", status_code=204)
def remove_provider(request: Request, pid: ProviderId, principal: Principal = admin):
    with db.request_conn(request) as conn:
        if not delete_provider(conn, pid):
            raise ApiProblem(404, "provider_not_found", _NOT_FOUND)
        audit.record(conn, principal.actor, "oidc.config_changed", target=pid, ip=client_ip(request),
                     details={"provider": pid, "deleted": True})
    return Response(status_code=204)


@router.get("/start")
def start(request: Request, provider: str | None = None):
    now = int(time.time())
    with db.request_conn(request) as conn:
        cfg = _stored(conn)
    p = _find(cfg, provider)
    if p is None:
        raise ApiProblem(404, "provider_not_found", _NOT_FOUND)
    try:
        ep = _discover(p["issuer"], now)["authorization_endpoint"]
    except OidcError:
        log.warning("OIDC provider unreachable")
        return RedirectResponse(_FAIL_URL, 303)
    state, nonce, challenge = request.app.state.oidc_flows.add(now, (p["id"], p["issuer"], p["client_id"]))
    query = urllib.parse.urlencode({"response_type": "code", "client_id": p["client_id"],
                                    "redirect_uri": _redirect_uri(cfg["public_url"], p["id"]),
                                    "scope": "openid email profile", "state": state, "nonce": nonce,
                                    "code_challenge": challenge, "code_challenge_method": "S256"})
    response = RedirectResponse(ep + ("&" if "?" in ep else "?") + query, 302)
    response.set_cookie(FLOW_COOKIE, state, max_age=FLOW_SECONDS, **_FLOW_ATTRS)  # Lax: comes along on the return
    return response


def _verify(request: Request, pid: str, now: int) -> tuple[dict | None, str | None]:
    """Checks the return up to a valid ID token: (claims, None) or (None, error code)."""
    app, q = request.app, request.query_params
    if app.state.throttle.retry_after(throttle_key(request), now) is not None:
        return None, "throttled"
    state, cookie = q.get("state"), request.cookies.get(FLOW_COOKIE)
    if not state or not cookie or not hmac.compare_digest(state.encode("utf-8", "surrogatepass"),
                                                          cookie.encode("utf-8", "surrogatepass")):
        return None, "state"
    flow = app.state.oidc_flows.pop(state, now)
    if flow is None:
        return None, "state"
    nonce, verifier, (flow_pid, flow_issuer, flow_client_id) = flow
    if pid != flow_pid:  # return to the redirect URI of another provider: mix-up, no provider is asked
        return None, "state"
    if "error" in q:
        return None, "provider"
    with db.request_conn(request) as conn:
        try:
            cfg = load_provider(conn, app.state.box, flow_pid)
        except SecretError:
            cfg = None
    # deleted meanwhile, reconfigured or secret cannot be decrypted
    if cfg is None or (cfg["issuer"], cfg["client_id"]) != (flow_issuer, flow_client_id):
        return None, "config"
    code = q.get("code")
    try:
        d = _discover(cfg["issuer"], now)
    except OidcError:
        return None, "token"
    if d.get("authorization_response_iss_parameter_supported") is True:  # RFC 9207
        iss = q.get("iss")
        if not iss or not hmac.compare_digest(iss.encode("utf-8", "surrogatepass"), cfg["issuer"].encode()):
            return None, "state"
    try:
        if not code:
            raise OidcError("code missing")
        tokens = _http("POST", d["token_endpoint"],
                       data={"grant_type": "authorization_code", "code": code,
                             "redirect_uri": _redirect_uri(cfg["public_url"], flow_pid),
                             "code_verifier": verifier},
                       headers={"Authorization": _basic(cfg["client_id"], cfg["client_secret"])})
    except OidcError:
        return None, "token"
    id_token = tokens.get("id_token")
    if not isinstance(id_token, str):
        return None, "token"
    args = {"issuer": cfg["issuer"], "client_id": cfg["client_id"], "nonce": nonce,
            "algs": d.get("id_token_signing_alg_values_supported", ["RS256"]), "now": now}
    try:
        try:
            return validate_id_token(id_token, jwks=_fetch(d["jwks_uri"], now), **args), None
        except _UnknownKid:  # key rotation at the provider: load JWKS fresh once
            return validate_id_token(id_token, jwks=_fetch(d["jwks_uri"], now, fresh=True), **args), None
    except OidcError:
        return None, "id_token"


def _email_trusted(c: dict) -> bool:
    """D7 with P3-R8/P3-R9: email_verified, Microsoft's xms_edov or Microsoft's tenant for personal accounts."""
    if c.get("email_verified") is True or c.get("xms_edov") is True:
        return True
    return c.get("iss") == MS_CONSUMER_ISSUER and isinstance(c.get("email"), str) and bool(c["email"])


def _account(users: UserStore, claims: dict) -> tuple[User | None, str | None, bool]:
    """(user, None, newly linked) or (None, error code, False). Never automatic account creation (D7)."""
    user = users.by_oidc(claims["iss"], claims["sub"])
    bind = user is None
    if bind:
        if not _email_trusted(claims):
            return None, "email_unverified", False
        user = users.by_email(claims.get("email"))
        if user is None or user.oidc_bound:
            return None, "unknown_user", False
        if user.oidc_iss is not None and user.oidc_iss != claims["iss"]:  # N2: only the provider set at creation
            return None, "wrong_provider", False
    if user.kind != "oidc":
        return None, "unknown_user", False
    if user.disabled:
        return None, "disabled", False
    if bind:
        users.bind_oidc(user.id, claims["iss"], claims["sub"])
    return user, None, bind


@router.get("/callback/{pid}")
def callback(request: Request, pid: str):  # without pattern: a mismatched pid counts as a failed attempt (throttling, audit)
    now = int(time.time())
    ip = client_ip(request)
    claims, reason = _verify(request, pid, now)
    plain = None
    if reason == "throttled":  # no audit row: otherwise unlimited DB writes without sign-in (D4)
        return _fail_response()
    with db.request_conn(request) as conn:
        if claims is not None:
            users = UserStore(conn, request.app.state.box)
            try:
                with users._tx(immediate=True):  # lookup and linking atomically
                    user, reason, bound = _account(users, claims)
                    if user is not None:
                        _, plain = SessionStore(conn, request.app.state.settings).create(user.id, "full", now, ip)
                        users.register_success(user.id, now)
                        audit.record(conn, f"user:{user.email}", "oidc.login", target=user.email, ip=ip,
                                     details={"device": audit.device(request.headers.get("user-agent")),
                                              **({"bound": True} if bound else {})}, now=now)
            except Conflict:  # the same identity bound to another account at the same time
                reason = "unknown_user"
        if plain is None:
            request.app.state.throttle.fail(throttle_key(request), now)
            audit.record(conn, "anonymous", "oidc.failure", ip=ip, details={"reason": reason}, now=now)
    if not plain:
        return _fail_response()
    response = RedirectResponse("/", 303)
    _set_cookie(response, plain)
    response.delete_cookie(FLOW_COOKIE, **_FLOW_ATTRS)
    return response


def _fail_response() -> RedirectResponse:
    response = RedirectResponse(_FAIL_URL, 303)
    response.delete_cookie(FLOW_COOKIE, **_FLOW_ATTRS)
    return response
