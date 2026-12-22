"""Status page: the internal view (read), its settings (admin) and the public view without sign-in, when switched on."""
import threading
import time
from typing import Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr

from moni.auth import audit
from moni.auth.deps import Principal, client_ip, require_scope
from moni.errors import ApiProblem
from moni.manager import db, status_page

router = APIRouter(prefix="/api/v1")
read = Depends(require_scope("read"))
admin = Depends(require_scope("admin"))

PUBLIC_CACHE_SECONDS = 30
_lock = threading.Lock()


class StatusGroup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: StrictStr
    mode: Literal["all", "any"] = "all"
    servers: list[StrictInt] = []
    checks: list[StrictInt] = []
    public: StrictBool = False


class StatusPageSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    public: StrictBool
    title: StrictStr
    servers: list[StrictInt]
    checks: list[StrictInt]
    groups: list[StatusGroup] | None = None  # missing keeps the stored groups
    enabled: StrictBool | None = None  # missing keeps the stored value


def _build(request: Request, public: bool) -> dict:
    with db.request_conn(request) as conn:
        return status_page.build(conn, int(time.time()), request.app.state.settings.retention_minute_days, public)


@router.get("/status", dependencies=[read])
def internal_status(request: Request):
    """Every enabled server and check and every group with state and 30-day availability; `public` marks what the
    public page shows. 404 while the status page is switched off."""
    with db.request_conn(request) as conn:
        if not status_page.enabled(conn):
            raise ApiProblem(404, "status_page_off", "The status page is switched off")
    return _build(request, public=False)


@router.get("/status/public")
def public_status(request: Request):
    """The public page without sign-in: only the picked entries, by name. 404 while the page is not public or
    switched off.

    The answer is kept for 30 seconds, so frequent calls do not load the database."""
    with db.request_conn(request) as conn:
        cfg = status_page.settings(conn)
    on = cfg["enabled"] and cfg["public"]
    if not on:
        raise ApiProblem(404, "status_page_not_public", "The status page is not public")
    now = time.monotonic()
    with _lock:
        cached = getattr(request.app.state, "status_page_cache", None)
        if cached is None or now - cached[0] >= PUBLIC_CACHE_SECONDS:
            cached = (now, _build(request, public=True))
            request.app.state.status_page_cache = cached
    return JSONResponse(cached[1], headers={"Cache-Control": f"public, max-age={PUBLIC_CACHE_SECONDS}"})


@router.get("/status-page", dependencies=[admin])
def get_settings(request: Request):
    with db.request_conn(request) as conn:
        return status_page.settings(conn)


@router.put("/status-page")
def put_settings(request: Request, body: StatusPageSettings, p: Principal = admin):
    """The whole status page on or off, public on or off, title, the IDs of the servers and checks the public
    page shows, and the groups."""
    with db.request_conn(request) as conn:
        conn.execute("BEGIN IMMEDIATE")
        with conn:
            before = status_page.settings(conn)
            try:
                out = status_page.save_settings(conn, body.model_dump())
            except ValueError as e:
                raise ApiProblem(422, "invalid_input", str(e)) from None
            fields = sorted(k for k in out if out[k] != before[k])
            if fields:
                audit.record(conn, p.actor, "status_page.changed", target="status page", ip=client_ip(request),
                             details=audit.changes(before, out, fields))
    with _lock:
        request.app.state.status_page_cache = None
    return out
