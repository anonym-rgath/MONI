import re
import sys
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response

from moni import __version__
from moni.agent import prometheus
from moni.agent.autoupdate import HEADER
from moni.agent.logs import MAX_LINES, LogError, container_logs, service_logs
from moni.collect.docker import DockerClient
from moni.collect.host import unit_name
from moni.auth.deps import require_scope
from moni.collect.host import read_hostname
from moni.errors import ApiProblem, problem
from moni.timeutil import parse_iso

router = APIRouter(prefix="/api/v1")
SERVICE_NAME = re.compile(r"[A-Za-z0-9@._:+-]{1,128}")  # container and unit names, like MONI_WATCH_SERVICES
metrics_router = APIRouter()  # deliberately without the /api/v1 prefix
read = Depends(require_scope("read"))


@router.get("/health")
def health():
    return {"status": "ok"}


@router.get("/ready")
def ready(request: Request):
    if request.app.state.collector.latest() is None:
        return problem(503, "Not ready yet", code="not_ready")
    return {"status": "ready"}


def agent_info(settings, tls, updater=None) -> dict:
    """Also sent to the manager by an agent that connects to it (agent/push.py)."""
    return {"version": __version__, "role": "agent", "api_version": "v1", "hostname": read_hostname(settings.host_etc),
            "capabilities": ["snapshot", "history", "metrics"], "paired": tls is not None and tls.paired,
            "tls": settings.tls, "push": bool(settings.push_url),
            "auto_update": updater.info() if updater is not None else None}


def _note_manager(request: Request) -> None:
    """Only in routes behind `read`: the header counts only from a caller that passed the token or certificate check."""
    updater = getattr(request.app.state, "updater", None)
    if updater is not None:
        updater.note(request.headers.get(HEADER))


@router.get("/info", dependencies=[read])
def info(request: Request):
    _note_manager(request)
    return agent_info(request.app.state.settings, request.app.state.tls, getattr(request.app.state, "updater", None))


def read_logs(settings, kind: str, name: str, lines: int) -> dict:
    """Shared by the agent route and the manager for its own host. Raises LogError."""
    if not settings.logs:
        raise LogError(409, "logs_disabled", "Logs are switched off on this host (MONI_LOGS=1 switches them on)")
    if kind == "container":
        if settings.docker_api_base == "off":
            raise LogError(501, "logs_not_supported", "This host has no Docker")
        got = container_logs(DockerClient(settings.docker_api_base), name, lines, settings.docker_inspect_timeout * 5)
    elif sys.platform == "win32":
        raise LogError(501, "logs_not_supported", "Service logs are only available for Linux hosts")
    else:
        got = service_logs(settings.host_root, unit_name(name), lines)
    return {"kind": kind, "name": name, "lines": got}


@router.get("/logs", dependencies=[read])
def logs(request: Request, kind: Literal["container", "service"], name: Annotated[str, Query(min_length=1, max_length=128)],
         lines: Annotated[int, Query(ge=1, le=MAX_LINES)] = 100):
    """Last lines of a container or a systemd service, only with MONI_LOGS=1. Nothing is stored."""
    if not SERVICE_NAME.fullmatch(name):
        raise ApiProblem(404, "log_source_not_found", "Unknown container or service")
    try:
        return read_logs(request.app.state.settings, kind, name, lines)
    except LogError as e:
        raise ApiProblem(e.status, e.code, e.text) from None


@router.get("/snapshot", dependencies=[read])
def snapshot(request: Request):
    _note_manager(request)
    snap = request.app.state.collector.latest()
    if snap is None:
        raise ApiProblem(503, "no_measurement", "No measurement available yet")
    return snap


@router.get("/history", dependencies=[read])
def history(request: Request, since: str = Query(...)):
    try:
        t = parse_iso(since)
    except ValueError:
        raise ApiProblem(422, "invalid_time", "Parameter since must be an ISO 8601 timestamp with time zone") from None
    points, oldest = request.app.state.collector.history(t)
    return {"points": points, "oldest": oldest}


@metrics_router.get("/metrics", dependencies=[read])
def metrics(request: Request):
    snap = request.app.state.collector.latest()
    if snap is None:
        raise ApiProblem(503, "no_measurement", "No measurement available yet")
    return Response(prometheus.render(snap, "agent", __version__), media_type=prometheus.CONTENT_TYPE)
