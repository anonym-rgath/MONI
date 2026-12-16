"""Service check API: list (with state and availability), manage (admin), response time history."""
import dataclasses
import time
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr

from moni.auth import audit
from moni.auth.deps import Principal, client_ip, require_scope
from moni.auth.users import Conflict
from moni.errors import ApiProblem
from moni.manager import checks, db, tsdb
from moni.timeutil import iso, parse_iso, utcnow

router = APIRouter(prefix="/api/v1")
read = Depends(require_scope("read"))
admin = Depends(require_scope("admin"))
Id = Annotated[int, Path(ge=1, le=2**63 - 1)]


class CheckPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: StrictStr = None  # type: ignore[assignment]  # missing = unchanged (PATCH) or default (POST)
    kind: StrictStr = None  # type: ignore[assignment]
    target: StrictStr = None  # type: ignore[assignment]
    config: dict = None  # type: ignore[assignment]  # checked per kind in checks.validate
    interval_seconds: StrictInt = None  # type: ignore[assignment]
    timeout_seconds: StrictInt = None  # type: ignore[assignment]
    server_id: StrictInt | None = None
    enabled: StrictBool = None  # type: ignore[assignment]


class NewCheck(CheckPatch):
    name: StrictStr
    kind: StrictStr
    target: StrictStr


def _ts(t: int | None) -> str | None:
    return None if t is None else iso(datetime.fromtimestamp(t, timezone.utc))


def _status(c: checks.Check) -> str:
    if not c.enabled:
        return "disabled"
    if c.last_ok is None:
        return "pending"
    return "up" if c.last_ok else "down"


def _out(conn, c: checks.Check, local: int | None, now: int) -> dict:
    d = dataclasses.asdict(c)
    for k in ("created_at", "updated_at", "last_run", "cert_not_after"):
        d[k] = _ts(d[k])
    d["status"] = _status(c)
    d["cert_days_left"] = None if c.cert_not_after is None else round((c.cert_not_after - now) / 86400, 1)
    d["uptime_24h"] = checks.uptime(conn, c.id, now - 86400, local)
    d["uptime_30d"] = checks.uptime(conn, c.id, now - 30 * 86400, local)
    return d


def _shown(c: checks.Check) -> dict:
    return {k: v for k, v in dataclasses.asdict(c).items()
            if k in ("name", "kind", "target", "config", "interval_seconds", "timeout_seconds", "server_id", "enabled")}


def _fail(e: Exception):
    if isinstance(e, Conflict):
        raise ApiProblem(409, "conflict", str(e)) from None
    raise ApiProblem(422, "invalid_input", str(e)) from None


def _get(store: checks.CheckStore, check_id: int) -> checks.Check:
    c = store.get(check_id)
    if c is None:
        raise ApiProblem(404, "check_not_found", "Check not found")
    return c


@router.get("/checks", dependencies=[read])
def list_checks(request: Request):
    now = int(time.time())
    with db.request_conn(request) as conn:
        local = checks.local_server_id(conn)
        return [_out(conn, c, local, now) for c in checks.CheckStore(conn).list()]


@router.get("/checks/{check_id}", dependencies=[read])
def get_check(request: Request, check_id: Id):
    with db.request_conn(request) as conn:
        return _out(conn, _get(checks.CheckStore(conn), check_id), checks.local_server_id(conn), int(time.time()))


@router.post("/checks", status_code=201)
def create_check(request: Request, body: NewCheck, p: Principal = admin):
    now = int(time.time())
    with db.request_conn(request) as conn:
        store = checks.CheckStore(conn)
        try:
            c = store.create(body.model_dump(exclude_unset=True), now)
        except (ValueError, Conflict) as e:
            _fail(e)
        audit.record(conn, p.actor, "check.created", target=c.name, ip=client_ip(request),
                     details={"kind": c.kind})  # no target: a URL can carry a token in its query
        return JSONResponse(_out(conn, c, checks.local_server_id(conn), now), status_code=201)


@router.patch("/checks/{check_id}")
def update_check(request: Request, check_id: Id, body: CheckPatch, p: Principal = admin):
    patch = body.model_dump(exclude_unset=True)
    if not patch:
        raise ApiProblem(422, "no_fields", "Specify at least one field")
    now = int(time.time())
    with db.request_conn(request) as conn:
        store = checks.CheckStore(conn)
        with store.transaction():  # read, change and audit together or not at all
            old = _get(store, check_id)
            cur = _shown(old)
            merged = {**cur, **patch}
            if "kind" in patch and patch["kind"] != old.kind and "config" not in patch:
                merged["config"] = {}  # the options of the old kind do not fit the new one
            try:
                v = checks.validate(merged)
            except ValueError as e:
                _fail(e)
            if v == cur:
                return _out(conn, old, checks.local_server_id(conn), now)
            try:
                c = store.update(check_id, merged, now)
            except (ValueError, Conflict) as e:
                _fail(e)
            new = _shown(c)
            audit.record(conn, p.actor, "check.updated", target=c.name, ip=client_ip(request),
                         details=audit.changes(cur, new, sorted(k for k in new if new[k] != cur[k]), hidden=["target"]))
        return _out(conn, c, checks.local_server_id(conn), now)


@router.delete("/checks/{check_id}", status_code=204)
def delete_check(request: Request, check_id: Id, p: Principal = admin):
    with db.request_conn(request) as conn:
        store = checks.CheckStore(conn)
        with store.transaction():
            old = _get(store, check_id)
            store.delete(check_id)
            audit.record(conn, p.actor, "check.deleted", target=old.name, ip=client_ip(request))
    return Response(status_code=204)


_HISTORY = {"up": "moni_check_up", "response_seconds": "moni_check_response_seconds",
            "cert_days_left": "moni_check_cert_days_left"}


@router.get("/checks/{check_id}/history", dependencies=[read])
def check_history(request: Request, check_id: Id,
                  metric: Literal["up", "response_seconds", "cert_days_left"] = "response_seconds",
                  from_: str | None = Query(None, alias="from"), to: str | None = None,
                  max_points: Annotated[int | None, Query(ge=10, le=10000)] = None):
    try:
        end = parse_iso(to) if to else utcnow()
        start = parse_iso(from_) if from_ else end - timedelta(hours=24)
    except (ValueError, OverflowError):
        raise ApiProblem(422, "invalid_time", "Parameters from/to must be ISO 8601 timestamps with time zone") from None
    with db.request_conn(request) as conn:
        _get(checks.CheckStore(conn), check_id)
        local = checks.local_server_id(conn)
        try:
            r = tsdb.query(conn, local or 0, _HISTORY[metric], int(start.timestamp()), int(end.timestamp()),
                           labels=checks.series_labels(check_id), max_points=max_points)
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None
    points = r["series"][0]["points"] if r["series"] else []
    return {"resolution": r["resolution"], "step_seconds": r["step_seconds"], "points": points}
