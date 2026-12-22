"""Admin API of the manager (admin only): users, API tokens, audit log.

Never passwords, hashes, token plaintext (except once at creation) in responses or audit details.
"""
import time
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, StringConstraints

from ..errors import ApiProblem
from ..manager import db
from ..timeutil import iso, utcnow
from . import audit, oidc, policy
from .deps import Principal, client_ip, require_scope
from .sessions import SessionStore
from .tokens import NewToken as BaseNewToken
from .users import Conflict, User, UserStore

router = APIRouter(prefix="/api/v1")
admin = Depends(require_scope("admin"))
Str = Annotated[StrictStr, StringConstraints(max_length=1024)]
UserId = Annotated[int, Path(ge=1, le=2**63 - 1)]
Role = Literal["admin", "viewer"]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NewUser(_Body):
    email: Str
    name: Str = ""
    role: Role
    kind: Literal["local", "oidc"] = "local"
    password: Str | None = None
    oidc_provider: Str | None = None  # N2: ID of the SSO provider through which the OIDC account may sign in first


class UserPatch(_Body):
    name: Str = None  # type: ignore[assignment]  # missing = unchanged; an explicit null yields 422
    role: Role = None  # type: ignore[assignment]
    disabled: StrictBool = None  # type: ignore[assignment]


class PasswordBody(_Body):
    password: Str


class TwoFactorPolicy(_Body):
    required: StrictBool


class NewToken(BaseNewToken):
    scope: Literal["read", "admin"] = "read"
    # N7: if omitted, the token expires after 90 days; only an explicit null means "never"
    expires_days: StrictInt | None = Field(90, ge=1, le=3650)


def _user_out(u: User, now: int) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "role": u.role, "kind": u.kind, "totp_enabled": u.totp_enabled,
            "disabled": u.disabled, "locked": UserStore.is_locked(u, now), "oidc_bound": u.oidc_bound,
            "created_at": _ts(u.created_at), "last_login": None if u.last_login is None else _ts(u.last_login),
            "oidc_issuer": u.oidc_iss,
            "enroll_until": None if u.totp_enabled or u.enroll_until is None else _ts(u.enroll_until),
            "enroll_expired": UserStore.enroll_expired(u, now)}


def _ts(t: int) -> str:
    return iso(datetime.fromtimestamp(t, timezone.utc))


def _need(users: UserStore, user_id: int) -> User:
    u = users.get(user_id)
    if u is None:
        raise ApiProblem(404, "user_not_found", "User not found")
    return u


def _local(u: User) -> None:
    if u.kind != "local":
        raise ApiProblem(422, "local_account_only", "Only possible for local accounts")


@router.get("/users", dependencies=[admin])
def list_users(request: Request):
    now = int(time.time())
    with db.request_conn(request) as conn:
        return [_user_out(u, now) for u in UserStore(conn, request.app.state.box).list()]


@router.post("/users", status_code=201)
def create_user(request: Request, body: NewUser, p: Principal = Depends(require_scope("admin"))):
    now = int(time.time())
    with db.request_conn(request) as conn:
        try:
            iss = None
            if body.oidc_provider is not None:
                p_cfg = oidc.provider(conn, body.oidc_provider)
                if p_cfg is None:
                    raise ValueError("SSO provider not found")
                iss = p_cfg["issuer"]
            users = UserStore(conn, request.app.state.box)
            with users._tx(immediate=True):
                u = users.create(body.email, body.name, body.role, body.kind, body.password, now, oidc_iss=iss)
                if u.kind == "local":
                    users.start_enrollment(u.id, now)
                    u = users.get(u.id)
        except Conflict as e:
            raise ApiProblem(409, "conflict", str(e)) from None
        except ValueError as e:  # rule texts never name the password
            raise ApiProblem(422, "invalid_input", str(e)) from None
        audit.record(conn, p.actor, "user.created", target=u.email, ip=client_ip(request),
                     details={"role": u.role, "kind": u.kind, **({"provider": body.oidc_provider} if iss else {})}, now=now)
        return _user_out(u, now)


@router.patch("/users/{user_id}")
def update_user(request: Request, user_id: UserId, body: UserPatch, p: Principal = Depends(require_scope("admin"))):
    changes = {k: getattr(body, k) for k in body.model_fields_set}
    if not changes:
        raise ApiProblem(422, "no_fields", "Specify at least one field")
    now = int(time.time())
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        with users._tx(immediate=True):  # change, sessions and audit together or not at all
            before = users.get(user_id)
            try:
                u = users.update(user_id, **changes)
            except Conflict as e:
                raise ApiProblem(409, "conflict", str(e)) from None
            except ValueError as e:
                raise ApiProblem(422, "invalid_input", str(e)) from None
            if u is None:
                raise ApiProblem(404, "user_not_found", "User not found")
            if changes.get("disabled"):
                SessionStore(conn, request.app.state.settings).delete_for_user(user_id)
            assert before is not None  # u exists, so it existed a moment ago in the same transaction
            audit.record(conn, p.actor, "user.updated", target=u.email, ip=client_ip(request), now=now,
                         details=audit.changes({k: getattr(before, k) for k in changes}, {k: getattr(u, k) for k in changes}, changes))
        return _user_out(u, now)


@router.delete("/users/{user_id}", status_code=204)
def delete_user(request: Request, user_id: UserId, p: Principal = Depends(require_scope("admin"))):
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        u = _need(users, user_id)
        try:
            users.delete(user_id)
        except Conflict as e:
            raise ApiProblem(409, "conflict", str(e)) from None
        audit.record(conn, p.actor, "user.deleted", target=u.email, ip=client_ip(request))
    return Response(status_code=204)


@router.post("/users/{user_id}/password", status_code=204)
def reset_password(request: Request, user_id: UserId, body: PasswordBody, p: Principal = Depends(require_scope("admin"))):
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        u = _need(users, user_id)
        _local(u)
        try:
            pw_hash = users.prepare_password(user_id, body.password)  # before the write lock
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None
        with users._tx(immediate=True):  # password, sessions and audit together or not at all
            users.store_password(user_id, pw_hash)
            users.start_enrollment(user_id, int(time.time()))  # only takes effect while the account has no 2FA
            SessionStore(conn, request.app.state.settings).delete_for_user(user_id)
            audit.record(conn, p.actor, "password.reset", target=u.email, ip=client_ip(request))
    return Response(status_code=204)


@router.post("/users/{user_id}/reset-2fa", status_code=204)
def reset_2fa(request: Request, user_id: UserId, p: Principal = Depends(require_scope("admin"))):
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        u = _need(users, user_id)
        _local(u)
        with users._tx(immediate=True):  # otherwise a leftover session without a code could set up a new factor
            users.reset_totp(user_id)
            users.start_enrollment(user_id, int(time.time()))
            SessionStore(conn, request.app.state.settings).delete_for_user(user_id)
            audit.record(conn, p.actor, "totp.reset", target=u.email, ip=client_ip(request))
    return Response(status_code=204)


@router.post("/users/{user_id}/unlock", status_code=204)
def unlock_user(request: Request, user_id: UserId, p: Principal = Depends(require_scope("admin"))):
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        u = _need(users, user_id)
        users.unlock(user_id)
        audit.record(conn, p.actor, "user.unlocked", target=u.email, ip=client_ip(request))
    return Response(status_code=204)


@router.get("/two-factor-policy", dependencies=[admin])
def get_two_factor_policy(request: Request):
    with db.request_conn(request) as conn:
        return {"required": policy.two_factor_required(conn)}


@router.put("/two-factor-policy")
def put_two_factor_policy(request: Request, body: TwoFactorPolicy, p: Principal = Depends(require_scope("admin"))):
    """Applies from the next sign-in; running sessions stay."""
    with db.request_conn(request) as conn:
        conn.execute("BEGIN IMMEDIATE")
        with conn:
            before = policy.two_factor_required(conn)
            if before != body.required:
                policy.set_two_factor_required(conn, body.required)
                audit.record(conn, p.actor, "totp.policy_changed", ip=client_ip(request),
                             details=audit.changes({"required": before}, {"required": body.required}, ["required"]))
    return {"required": body.required}


def _token_out(t, emails: dict[int, str]) -> dict:  # deliberately without hash
    return {"id": t.id, "name": t.name, "scope": t.scope, "created_at": t.created_at, "expires_at": t.expires_at,
            "created_by": emails.get(t.created_by), "last_used_at": t.last_used_at}


def _emails(request: Request) -> dict[int, str]:
    with db.request_conn(request) as conn:
        return {u.id: u.email for u in UserStore(conn, request.app.state.box).list()}


@router.get("/tokens", dependencies=[admin])
def list_tokens(request: Request):
    emails = _emails(request)
    return [_token_out(t, emails) for t in request.app.state.tokens.list()]


@router.post("/tokens", status_code=201)
def create_token(request: Request, body: NewToken, p: Principal = Depends(require_scope("admin"))):
    exp = utcnow() + timedelta(days=body.expires_days) if body.expires_days else None
    store = request.app.state.tokens
    creator = p.user_id  # a token that creates a token inherits its owner: disabling locks the whole chain
    if creator is None and p.actor.startswith("token:"):
        creator = next((t.created_by for t in store.list() if t.id == p.actor.removeprefix("token:")), None)
    tok, plain = store.create(body.name, body.scope, expires_at=exp, created_by=creator)
    with db.request_conn(request) as conn:
        audit.record(conn, p.actor, "token.created", target=tok.id, ip=client_ip(request), details={"scope": tok.scope})
    return {**_token_out(tok, _emails(request)), "token": plain}


@router.delete("/tokens/{token_id}", status_code=204)
def revoke_token(request: Request, token_id: Annotated[str, Path(max_length=64)], p: Principal = Depends(require_scope("admin"))):
    if not request.app.state.tokens.revoke(token_id):
        raise ApiProblem(404, "token_not_found", "Token not found")
    with db.request_conn(request) as conn:
        audit.record(conn, p.actor, "token.revoked", target=token_id, ip=client_ip(request))
    return Response(status_code=204)


@router.get("/audit", dependencies=[admin])
def get_audit(request: Request, limit: Annotated[int, Query(ge=1, le=1000)] = 100,
              before: Annotated[int | None, Query(ge=1, le=2**63 - 1)] = None,
              category: audit.Category | None = None,
              q: Annotated[str | None, Query(max_length=100)] = None):
    with db.request_conn(request) as conn:
        rows = audit.entries(conn, limit + 1, before, category=category, q=(q or "").strip() or None)  # one extra row shows whether there is more
    more = len(rows) > limit
    rows = rows[:limit]
    return {"entries": rows, "next_before": rows[-1]["id"] if more else None}


_EXPORT_MAX = 100_000  # more than a year of a busy manager; a cap keeps memory bounded


@router.get("/audit/export", response_class=Response, responses={200: {"content": {"text/csv": {}}}})
def export_audit(request: Request, category: audit.Category | None = None,
                 q: Annotated[str | None, Query(max_length=100)] = None, p: Principal = admin):
    """The (filtered) audit log as CSV; the export itself is audited."""
    q = (q or "").strip() or None
    with db.request_conn(request) as conn:
        rows = audit.entries(conn, _EXPORT_MAX, category=category, q=q)
        audit.record(conn, p.actor, "audit.exported", ip=client_ip(request),
                     details={"rows": len(rows), **({"category": category} if category else {}), **({"q": q} if q else {})})
    stamp = utcnow().strftime("%Y%m%d-%H%M%S")
    return Response(audit.to_csv(rows), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="moni-audit-{stamp}.csv"', "Cache-Control": "no-store"})
