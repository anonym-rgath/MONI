"""Agent-initiated connection: agents with MONI_PUSH_URL send their measurements here instead of being polled.

The route only checks the push token and the shape of the points and puts them into an in-memory inbox. The poller
takes them in its next cycle and stores them like polled data (same checks, same "no new data" handling), so the
database has a single writer for measurements. A restart loses the inbox, never data: the agent keeps its buffer and
sends again from the time the manager confirms.
"""
import json
import logging
import threading
import time
from datetime import datetime, timezone

from fastapi import APIRouter, Request

from moni import __version__
from moni.auth.throttle import throttle_key
from moni.errors import ApiProblem
from moni.manager import db
from moni.manager.servers import ServerStore
from moni.timeutil import iso, parse_iso

log = logging.getLogger("moni.manager.ingest")
router = APIRouter(prefix="/api/v1")

MAX_POINTS = 500  # per request; the agent sends a longer backlog in several requests
MAX_BODY = 1024 * 1024  # nginx in front allows 1 MiB (client_max_body_size)
_KEEP = 2000  # points per server in the inbox; more only if the poller is stuck, then the oldest go


def point_ts(snap) -> int | None:
    try:
        return int(parse_iso(snap["timestamp"]).timestamp())
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        return None


class Inbox:
    """Points and the newest agent info per server, between the route (event loop threads) and the poller thread."""

    def __init__(self):
        self._lock = threading.Lock()
        self._points: dict[int, dict[int, dict]] = {}
        self._info: dict[int, dict] = {}

    def put(self, server_id: int, points: list[dict], info: dict | None) -> None:
        with self._lock:
            box = self._points.setdefault(server_id, {})
            for p in points:
                box[point_ts(p)] = p  # the same point sent twice counts once
            for ts in sorted(box)[:-_KEEP]:
                del box[ts]
            if info is not None:
                self._info[server_id] = info

    def newest(self, server_id: int) -> int | None:
        with self._lock:
            box = self._points.get(server_id)
            return max(box) if box else None

    def take(self, server_id: int) -> tuple[list[dict], dict | None]:
        """Everything received since the last call, oldest first."""
        with self._lock:
            box = self._points.pop(server_id, {})
            return [box[t] for t in sorted(box)], self._info.pop(server_id, None)

    def drop(self, keep: set[int]) -> None:
        """Forget servers that no longer exist or no longer push."""
        with self._lock:
            for d in (self._points, self._info):
                for sid in [s for s in d if s not in keep]:
                    del d[sid]


def _token(request: Request) -> str | None:
    parts = request.headers.get("authorization", "").split()
    return parts[1] if len(parts) == 2 and parts[0].lower() == "bearer" else None


def _points(body) -> tuple[list[dict], dict | None]:
    if not isinstance(body, dict) or not isinstance(body.get("points"), list):
        raise ApiProblem(422, "invalid_input", "Expected {\"points\": [...], \"info\": {...}}")
    points, info = body["points"], body.get("info")
    if len(points) > MAX_POINTS:
        raise ApiProblem(422, "too_many_points", f"At most {MAX_POINTS} points per request")
    if info is not None and not isinstance(info, dict):
        raise ApiProblem(422, "invalid_input", "info must be an object")
    for p in points:
        if not isinstance(p, dict):
            raise ApiProblem(422, "invalid_input", "Every point must be an object")
        v = p.get("schema_version")
        if not (type(v) is int and v == 1):
            raise ApiProblem(422, "schema_unsupported",
                             f"Snapshot schema {v if type(v) is int else '?'} is not supported")
        if point_ts(p) is None:
            raise ApiProblem(422, "invalid_input", "Every point needs an ISO 8601 timestamp")
    return points, info


@router.post("/ingest")
async def ingest(request: Request):
    """Without sign-in: the agent authenticates with its push token (Authorization: Bearer moni_push_...)."""
    now, key = int(time.time()), throttle_key(request)
    throttle = request.app.state.push_throttle
    wait = throttle.retry_after(key, now)
    if wait is not None:
        raise ApiProblem(429, "rate_limited", "Too many failed attempts, please try again later",
                         headers={"Retry-After": str(wait)})
    token = _token(request)
    with db.request_conn(request) as conn:
        server = ServerStore(conn, request.app.state.box).by_push_token(token) if token else None
    if server is None:
        throttle.fail(key, now)
        raise ApiProblem(401, "push_token_invalid", "Push token missing or invalid",
                         headers={"WWW-Authenticate": "Bearer"})
    if not server.enabled:
        raise ApiProblem(403, "server_disabled", "The server is disabled in the manager")
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise ApiProblem(413, "body_too_large", "Request body too large")
    try:
        body = json.loads(raw)
    except ValueError:
        raise ApiProblem(422, "invalid_input", "Body is not valid JSON") from None
    points, info = _points(body)
    inbox: Inbox = request.app.state.inbox
    inbox.put(server.id, points, info)
    # last_ts is stored (durable); received_ts is only in memory until the next poll cycle commits it. After a restart
    # or a rolled back cycle received_ts falls back, and the agent sends those points again from its buffer.
    return {"last_ts": _iso(server.last_ts), "received_ts": _iso(inbox.newest(server.id)), "manager_version": __version__}


def _iso(ts: int | None) -> str | None:
    return iso(datetime.fromtimestamp(ts, timezone.utc)) if ts is not None else None
