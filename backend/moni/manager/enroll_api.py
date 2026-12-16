"""Agent download with self-registration (enroll.py): admin routes and the agent's claim without sign-in."""
import logging
import time
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Path, Request, Response
from pydantic import BaseModel, ConfigDict, StrictStr, StringConstraints

from moni.auth import audit
from moni.auth.deps import Principal, client_ip, require_scope
from moni.auth.throttle import throttle_key
from moni.errors import ApiProblem
from moni.manager import db, enroll
from moni.manager.enroll import EnrollError, Enrollment
from moni.manager.pairing import PairingError
from moni.manager.servers import ServerStore
from moni.timeutil import iso, utcnow

log = logging.getLogger("moni.manager.enroll")
router = APIRouter(prefix="/api/v1")
admin = Depends(require_scope("admin"))
EnrollmentId = Annotated[int, Path(ge=1, le=2**63 - 1)]
Url = Annotated[StrictStr, StringConstraints(max_length=512)]


class NewEnrollment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[StrictStr, StringConstraints(max_length=64)]
    url: Url
    os: Literal["linux", "windows"]
    manager_url: Url


class Claim(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pairing_code: Annotated[StrictStr, StringConstraints(max_length=512)]


def _ts(ts: int) -> str:
    return iso(datetime.fromtimestamp(ts, timezone.utc))


def _out(e: Enrollment) -> dict:
    return {"id": e.id, "name": e.name, "url": e.url, "os": e.os, "created_by": e.created_by,
            "created_at": _ts(e.created_at), "expires_at": _ts(e.expires_at)}


@router.get("/agent-enrollments", dependencies=[admin])
def list_enrollments(request: Request):
    with db.request_conn(request) as conn:
        return [_out(e) for e in enroll.list_open(conn, int(time.time()))]


@router.post("/agent-enrollments", status_code=201)
def create_enrollment(request: Request, body: NewEnrollment, p: Principal = admin):
    """The token is only inside `script`; it is not stored and cannot be fetched again."""
    with db.request_conn(request) as conn:
        try:
            manager_url = enroll.check_manager_url(body.manager_url)
            e, token = enroll.create(conn, ServerStore(conn, request.app.state.box), body.name, body.url, body.os,
                                     p.actor, int(time.time()))
        except ValueError as err:
            raise ApiProblem(422, "invalid_input", str(err)) from None
        filename, content = enroll.script(e, token, manager_url, request.app.state.pki.ca_pem)
        audit.record(conn, p.actor, "agent_enrollment.created", target=e.name, ip=client_ip(request),
                     details={"url": e.url, "os": e.os, "manager_url": manager_url})
        return {**_out(e), "filename": filename, "script": content}


@router.delete("/agent-enrollments/{enrollment_id}", status_code=204)
def delete_enrollment(request: Request, enrollment_id: EnrollmentId, p: Principal = admin):
    with db.request_conn(request) as conn:
        e = enroll.delete(conn, enrollment_id)
        if e is None:
            raise ApiProblem(404, "enrollment_not_found", "Agent installation not found")
        audit.record(conn, p.actor, "agent_enrollment.revoked", target=e.name, ip=client_ip(request))
    return Response(status_code=204)


@router.post("/agent-enrollments/claim", status_code=201)
def claim_enrollment(request: Request, body: Claim,
                     token: Annotated[str | None, Header(alias="X-Moni-Enroll-Token", max_length=128)] = None):
    """Without sign-in: the new agent presents its one-time token and its pairing code; the manager pairs it."""
    now, key = int(time.time()), throttle_key(request)
    throttle = request.app.state.enroll_throttle
    wait = throttle.retry_after(key, now)
    if wait is not None:
        raise ApiProblem(429, "rate_limited", "Too many failed attempts, please try again later",
                         headers={"Retry-After": str(wait)})
    with db.request_conn(request) as conn:
        try:
            e, s = enroll.claim(conn, ServerStore(conn, request.app.state.box), request.app.state.pki, token,
                                body.pairing_code, utcnow(), request.app.state.settings.poll_timeout_seconds)
        except EnrollError as err:
            if err.status == 401:
                throttle.fail(key, now)
            raise ApiProblem(err.status, err.code, err.message) from None
        except ValueError as err:  # name taken in the meantime, URL no longer valid
            raise ApiProblem(422, "invalid_input", str(err)) from None
        except PairingError as err:
            # the agent does not know the manager's view; 401 here means the agent's own pairing token did not fit
            raise ApiProblem(err.status, "pairing_failed", err.message) from None
        audit.record(conn, "enrollment", "server.added", target=s.name, ip=client_ip(request),
                     details={"url": s.url, "security": s.security, "header_names": [], "enrolled_by": e.created_by})
        log.info("Agent %s registered itself and is paired", s.name)
        return {"name": s.name}
