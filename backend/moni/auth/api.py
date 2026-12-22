"""Sign-in API of the manager: initial setup, login with optional 2FA, TOTP, logout, own account.

Never passwords, codes, secrets, cookies or CSRF values in logs, audit details or error messages.
"""
import hashlib
import hmac
import re
import sqlite3
import time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, StrictStr, StringConstraints

from ..errors import ApiProblem
from ..manager import db, status_page
from . import audit, passwords, policy
from .deps import Principal, client_ip, require_scope, require_stage
from .sessions import COOKIE, Session, SessionStore
from .throttle import throttle_key
from .users import Conflict, User, UserStore, normalize_email

router = APIRouter(prefix="/api/v1")
Str = Annotated[StrictStr, StringConstraints(max_length=1024)]  # limit protects Argon2 from huge bodies
_FAILED = "Sign-in failed"
_TOTP_CODE = re.compile(r"[0-9]{6}")
_COOKIE_ATTRS = {"path": "/", "secure": True, "httponly": True, "samesite": "strict"}


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SetupBody(_Body):
    setup_token: Str
    email: Str
    name: Str
    password: Str


class LoginBody(_Body):
    email: Str
    password: Str


class CodeBody(_Body):
    code: Str


class TotpSetupBody(_Body):
    current_code: Str | None = None  # signed in with 2FA: change the authenticator
    current_password: Str | None = None  # signed in without 2FA: set it up later


class AppearanceBody(_Body):
    appearance: Literal["auto", "light", "dark"]


class PasswordBody(_Body):
    current_password: Str
    new_password: Str


def _throttle(request: Request, now: int) -> None:
    wait = request.app.state.throttle.retry_after(throttle_key(request), now)
    if wait is not None:
        raise ApiProblem(429, "rate_limited", "Too many failed attempts, please try again later", headers={"Retry-After": str(wait)})


def _set_cookie(response: Response, plain: str) -> None:
    response.set_cookie(COOKIE, plain, **_COOKIE_ATTRS)


def _actor(user: User) -> str:
    return f"user:{user.email}"


def _is_totp(code: str | None) -> bool:
    """Only a TOTP code, so a recovery code is not used up here."""
    return code is not None and _TOTP_CODE.fullmatch("".join(code.split())) is not None


def _factor_failed(request: Request, conn: sqlite3.Connection, user: User, session: Session, now: int, action: str,
                   already_locked: bool = False):
    """Failed attempt with second factor or password in an existing session: counts toward the lock (D8), on lock the session is gone."""
    ip = client_ip(request)
    request.app.state.throttle.fail(throttle_key(request), now)
    locked = not already_locked and UserStore(conn, request.app.state.box).register_failure(user.id, now)
    audit.record(conn, _actor(user), action, target=user.email, ip=ip, now=now)
    if locked:
        audit.record(conn, _actor(user), "login.locked", target=user.email, ip=ip, now=now)
    if locked or already_locked:
        SessionStore(conn, request.app.state.settings).delete(session.id_hash)
    raise ApiProblem(401, "sign_in_failed", _FAILED)


def _check_factor(request, conn, user, session, now, action, ok) -> None:
    """Locked accounts no longer check any factor; otherwise guessing would continue during the lock."""
    if UserStore.is_locked(user, now):
        _factor_failed(request, conn, user, session, now, action, already_locked=True)
    if not ok():
        _factor_failed(request, conn, user, session, now, action)


def _email_or_none(raw: str) -> str | None:
    """Only a valid email goes into the audit; otherwise a password typed into the wrong field could end up there."""
    try:
        return normalize_email(raw)
    except ValueError:
        return None


def _no_reenrol(session: Session, user: User) -> None:
    """P3-R3: an old enroll session must neither replace nor skip an active TOTP without a second factor."""
    if session.stage == "enroll" and user.totp_enabled:
        raise ApiProblem(401, "sign_in_failed", _FAILED)


def _browser(principal: Principal) -> None:
    if principal.session is None:
        raise ApiProblem(400, "browser_session_only", "Only possible when signed in through the browser")


def _local(user: User) -> None:
    if user.kind != "local":
        raise ApiProblem(400, "local_account_only", "Only possible for local accounts")


@router.get("/setup")
def setup_status(request: Request):
    if request.app.state.setup_hash is None:
        return {"required": False}
    with db.request_conn(request) as conn:
        return {"required": UserStore(conn, request.app.state.box).count() == 0}


@router.post("/setup", status_code=201)
def setup(request: Request, response: Response, body: SetupBody):
    now = int(time.time())
    expected = request.app.state.setup_hash
    if expected is None:
        raise ApiProblem(409, "setup_complete", "Initial setup is already complete")
    _throttle(request, now)
    if not hmac.compare_digest(hashlib.sha256(body.setup_token.encode("utf-8", "surrogatepass")).digest(), expected):
        request.app.state.throttle.fail(throttle_key(request), now)
        raise ApiProblem(403, "setup_token_invalid", "Setup token is invalid")
    ip = client_ip(request)
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        try:
            with users._tx(immediate=True):  # count and create atomically: concurrent setups yield exactly one admin
                if users.count():
                    raise ApiProblem(409, "setup_complete", "Initial setup is already complete")
                user = users.create(body.email, body.name, "admin", "local", body.password, now)
                _, plain = SessionStore(conn, request.app.state.settings).create(user.id, "enroll", now, ip)
                audit.record(conn, "setup", "setup.admin_created", target=user.email, ip=ip, now=now)
        except (ValueError, Conflict) as e:  # texts never name the password
            raise ApiProblem(422, "invalid_input", str(e)) from None
    request.app.state.setup_hash = None
    _set_cookie(response, plain)
    return {"stage": "enroll"}


@router.post("/auth/login")
def login(request: Request, response: Response, body: LoginBody):
    now = int(time.time())
    _throttle(request, now)
    ip = client_ip(request)
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        user = users.by_email(body.email)
        # M2: accounts with 2FA count wrong passwords per account and IP, never for the whole account: whoever only knows
        # the email would otherwise lock out the real user. The second factor and accounts without 2FA keep the account lock.
        pair = f"{throttle_key(request)}|{user.id}" if user is not None and user.totp_enabled else None
        pair_blocked = pair is not None and request.app.state.pair_throttle.retry_after(pair, now) is not None
        if user is None or user.kind != "local" or user.disabled or users.is_locked(user, now) or pair_blocked:
            passwords.dummy_verify(body.password)  # same response time as a real check (D8)
            ok = locked = False
        else:
            ok = users.check_password(user.id, body.password)
            locked = False
            if not ok and pair is not None:
                request.app.state.pair_throttle.fail(pair, now)
            elif not ok:
                locked = users.register_failure(user.id, now)
        if not ok:
            request.app.state.throttle.fail(throttle_key(request), now)
            actor = _actor(user) if user else "anonymous"
            target = user.email if user else _email_or_none(body.email)
            audit.record(conn, actor, "login.failure", target=target, ip=ip, now=now)
            if locked:
                audit.record(conn, actor, "login.locked", target=target, ip=ip, now=now)
            raise ApiProblem(401, "sign_in_failed", _FAILED)
        if users.enroll_expired(user, now):  # N8: same response as a wrong password, reason only in the audit
            request.app.state.throttle.fail(throttle_key(request), now)
            audit.record(conn, _actor(user), "login.enroll_expired", target=user.email, ip=ip, now=now)
            raise ApiProblem(401, "sign_in_failed", _FAILED)
        stage = "mfa" if user.totp_enabled else "enroll"  # reset counters only after the second factor
        _, plain = SessionStore(conn, request.app.state.settings).create(user.id, stage, now, ip)
    _set_cookie(response, plain)
    return {"stage": stage}


@router.post("/auth/login/mfa")
def login_mfa(request: Request, response: Response, body: CodeBody, auth=Depends(require_stage("mfa"))):
    session, user = auth
    now = int(time.time())
    _throttle(request, now)
    ip = client_ip(request)
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        method = None

        def ok():
            nonlocal method
            method = users.verify_second_factor(user.id, body.code, now)
            return method is not None
        _check_factor(request, conn, user, session, now, "mfa.failure", ok)
        _, plain = SessionStore(conn, request.app.state.settings).rotate(session, "full", now, ip)
        users.register_success(user.id, now)
        audit.record(conn, _actor(user), "login.success", target=user.email, ip=ip,
                     details={"method": method, "device": audit.device(request.headers.get("user-agent"))}, now=now)
        if method == "recovery":
            audit.record(conn, _actor(user), "recovery_code.used", target=user.email, ip=ip, now=now)
    _set_cookie(response, plain)
    return {"stage": "full"}


@router.post("/auth/totp/setup")
def totp_setup(request: Request, body: TotpSetupBody, auth=Depends(require_stage("enroll", "full"))):
    session, user = auth
    _local(user)
    _no_reenrol(session, user)
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        if session.stage == "full":
            now = int(time.time())
            _throttle(request, now)
            if user.totp_enabled:
                _check_factor(request, conn, user, session, now, "mfa.failure",
                              lambda: _is_totp(body.current_code)
                              and users.verify_second_factor(user.id, body.current_code, now) == "totp")
            else:  # otherwise a foreign session could lock the owner out with its own authenticator
                _check_factor(request, conn, user, session, now, "password.failure",
                              lambda: body.current_password is not None
                              and users.check_password(user.id, body.current_password))
        secret, uri = users.begin_totp(user.id)
    return {"secret": secret, "otpauth_uri": uri}


@router.post("/auth/totp/confirm")
def totp_confirm(request: Request, response: Response, body: CodeBody, auth=Depends(require_stage("enroll", "full"))):
    session, user = auth
    _no_reenrol(session, user)  # user comes fresh from the DB (deps), so this also holds after activation by another session
    now = int(time.time())
    _throttle(request, now)
    ip = client_ip(request)
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        codes = users.confirm_totp(user.id, body.code, now)
        if codes is None:  # a typo during setup does not count toward the account lock, only toward IP throttling
            request.app.state.throttle.fail(throttle_key(request), now)
            raise ApiProblem(401, "sign_in_failed", _FAILED)
        audit.record(conn, _actor(user), "totp.enabled", target=user.email, ip=ip, now=now)
        sessions = SessionStore(conn, request.app.state.settings)
        if session.stage == "full" and not user.totp_enabled:  # the others were opened with the password alone
            sessions.delete_for_user(user.id, keep=session.id_hash)
        if session.stage == "enroll":
            new, plain = sessions.rotate(session, "full", now, ip)
            sessions.delete_for_user(user.id, keep=new.id_hash)  # all others had no second factor (P3-R3)
            users.register_success(user.id, now)
            audit.record(conn, _actor(user), "login.success", target=user.email, ip=ip,
                         details={"method": "enroll", "device": audit.device(request.headers.get("user-agent"))}, now=now)
            _set_cookie(response, plain)
    return {"recovery_codes": codes}


@router.post("/auth/totp/skip")
def totp_skip(request: Request, response: Response, auth=Depends(require_stage("enroll"))):
    """Completes the sign-in without a second factor; the next sign-in offers the setup again."""
    session, user = auth
    now = int(time.time())
    ip = client_ip(request)
    with db.request_conn(request) as conn:
        users = UserStore(conn, request.app.state.box)
        with users._tx(immediate=True):  # policy and 2FA state must not change between check and full session
            if policy.two_factor_required(conn):
                raise ApiProblem(403, "two_factor_mandatory", "Two-factor authentication is required")
            fresh = users.get(user.id)
            if fresh is None or fresh.disabled:
                raise ApiProblem(401, "not_signed_in", "Not signed in")
            _no_reenrol(session, fresh)
            if users.is_locked(fresh, now):  # locked since the password step: neither sign in nor lift the lock
                raise ApiProblem(401, "sign_in_failed", _FAILED)
            _, plain = SessionStore(conn, request.app.state.settings).rotate(session, "full", now, ip)
            users.end_enrollment(user.id)
            users.register_success(user.id, now)
            audit.record(conn, _actor(user), "login.success", target=user.email, ip=ip,
                         details={"method": "password", "device": audit.device(request.headers.get("user-agent"))}, now=now)
    _set_cookie(response, plain)
    return {"stage": "full"}


@router.get("/auth/session")
def session_info(request: Request, auth=Depends(require_stage("mfa", "enroll", "full"))):
    session, user = auth
    with db.request_conn(request) as conn:
        required = policy.two_factor_required(conn)
        status_page_on = status_page.enabled(conn)  # the interface hides the menu entry while it is off
    return {"stage": session.stage, "csrf_token": session.csrf, "two_factor_required": required,
            "status_page": status_page_on,
            "user": {"id": user.id, "email": user.email, "name": user.name, "role": user.role, "kind": user.kind,
                     "totp_enabled": user.totp_enabled, "appearance": user.appearance}}


@router.post("/auth/logout", status_code=204)
def logout(request: Request, auth=Depends(require_stage("mfa", "enroll", "full"))):
    session, user = auth
    with db.request_conn(request) as conn:
        SessionStore(conn, request.app.state.settings).delete(session.id_hash)
        audit.record(conn, _actor(user), "logout", target=user.email, ip=client_ip(request))
    response = Response(status_code=204)
    response.delete_cookie(COOKIE, **_COOKIE_ATTRS)
    return response


def _account(request: Request, principal: Principal, conn: sqlite3.Connection) -> User:
    user = UserStore(conn, request.app.state.box).get(principal.user_id)
    if user is None:
        raise ApiProblem(401, "not_signed_in", "Not signed in")
    _local(user)
    return user


@router.post("/account/password", status_code=204)
def change_password(request: Request, body: PasswordBody, principal: Principal = Depends(require_scope("read"))):
    _browser(principal)
    now = int(time.time())
    _throttle(request, now)
    with db.request_conn(request) as conn:
        user = _account(request, principal, conn)
        users = UserStore(conn, request.app.state.box)
        _check_factor(request, conn, user, principal.session, now, "password.failure",
                      lambda: users.check_password(user.id, body.current_password))
        try:
            pw_hash = users.prepare_password(user.id, body.new_password)  # before the write lock
        except ValueError as e:  # rule texts never name the password
            raise ApiProblem(422, "invalid_input", str(e)) from None
        with users._tx(immediate=True):  # password, sessions and audit together or not at all
            users.store_password(user.id, pw_hash)
            SessionStore(conn, request.app.state.settings).delete_for_user(user.id, keep=principal.session.id_hash)
            audit.record(conn, _actor(user), "password.changed", target=user.email, ip=client_ip(request), now=now)
    return Response(status_code=204)


@router.put("/account/appearance", status_code=204)
def set_appearance(request: Request, body: AppearanceBody, principal: Principal = Depends(require_scope("read"))):
    _browser(principal)  # convenience value, also for OIDC accounts; no audit entry
    with db.request_conn(request) as conn:
        UserStore(conn, request.app.state.box).set_appearance(principal.user_id, body.appearance)
    return Response(status_code=204)


@router.post("/account/recovery-codes")
def regenerate_recovery_codes(request: Request, body: CodeBody, principal: Principal = Depends(require_scope("read"))):
    _browser(principal)
    now = int(time.time())
    _throttle(request, now)
    with db.request_conn(request) as conn:
        user = _account(request, principal, conn)
        users = UserStore(conn, request.app.state.box)
        _check_factor(request, conn, user, principal.session, now, "mfa.failure",
                      lambda: _is_totp(body.code) and users.verify_second_factor(user.id, body.code, now) == "totp")
        codes = users.regenerate_recovery_codes(user.id)
        audit.record(conn, _actor(user), "recovery_codes.regenerated", target=user.email, ip=client_ip(request), now=now)
    return {"recovery_codes": codes}
