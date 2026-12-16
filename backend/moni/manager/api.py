"""Manager API v1: server list, administration (admin) and history queries. Never output token or header values."""
import json
import logging
import math
import sqlite3
from contextlib import contextmanager
from typing import Annotated, Literal
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr, StringConstraints

from moni import __version__
from moni.agent.pairing_api import NewToken as NewAgentToken  # same validation as on the agent, extra=forbid
from moni.agent import prometheus
from moni.agent.api import SERVICE_NAME, read_logs
from moni.agent.logs import MAX_LINE, MAX_LINES, LogError
from moni.auth import audit
from moni.auth.deps import Principal, client_ip, require_scope
from moni.collect.host import read_hostname
from moni.errors import ApiProblem, problem
from moni.manager import agent_update, db, insights, pairing, reports, selfmetrics, tsdb
from moni.metrics_model import flatten
from moni.manager.pairing import PairingError
from moni.manager.poller import AgentClient, AgentError
from moni.manager.servers import Server, ServerStore
from moni.secretbox import SecretError
from moni.timeutil import iso, parse_iso, utcnow

log = logging.getLogger("moni.manager.api")
router = APIRouter(prefix="/api/v1")
ServerId = Annotated[int, Path(ge=1, le=2**63 - 1)]
AgentTokenId = Annotated[str, Path(pattern=r"^[0-9a-f]{8}$")]  # format of the IDs in the agent's TokenStore
read = Depends(require_scope("read"))
admin = Depends(require_scope("admin"))


class NewServer(BaseModel):
    """Token mode {name, url, token, headers?}, mTLS {name, pairing_code, url?}, or the agent connects to the manager
    {name, connection: "push"}."""
    model_config = ConfigDict(extra="forbid")
    name: str
    connection: Literal["pull", "push"] = "pull"
    url: str | None = None
    token: str | None = None
    headers: dict[str, str] | None = None
    pairing_code: Annotated[StrictStr, StringConstraints(max_length=512)] | None = None


class Patch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool = None  # type: ignore[assignment]  # missing = unchanged
    tags: list[StrictStr] = None  # type: ignore[assignment]
    parent_id: StrictInt | None = None


@contextmanager
def _store(request: Request):
    with db.request_conn(request) as conn:
        yield conn, ServerStore(conn, request.app.state.box)


def _json(s: str | None):
    try:
        return json.loads(s) if s else None
    except (ValueError, RecursionError):  # stored agent content must never cripple the list
        log.warning("Stored JSON text is not readable")
        return None


_INFO_STR = ("version", "role", "api_version", "hostname", "tls")


def _clean_info(info) -> dict | None:
    """Only known fields with simple JSON types (agent data is not trustworthy, NaN/inf are dropped)."""
    if not isinstance(info, dict):
        return None
    out = {k: info[k] for k in _INFO_STR if isinstance(info.get(k), str)}
    caps = info.get("capabilities")
    if isinstance(caps, list) and all(isinstance(c, str) for c in caps):
        out["capabilities"] = caps
    for k in ("paired", "push"):
        if isinstance(info.get(k), bool):
            out[k] = info[k]
    upd = info.get("auto_update")
    if isinstance(upd, dict) and isinstance(upd.get("enabled"), bool):
        last = upd.get("last_result")
        out["auto_update"] = {
            "enabled": upd["enabled"],
            "requested": upd["requested"][:32] if isinstance(upd.get("requested"), str) else None,
            "last_result": {"version": last["version"][:32] if isinstance(last.get("version"), str) else None,
                            "ok": last.get("ok") if isinstance(last.get("ok"), bool) else None,
                            "message": last["message"][:300] if isinstance(last.get("message"), str) else None,
                            "at": last["at"] if type(last.get("at")) is int else None}
            if isinstance(last, dict) else None}
    return out


def _round(v) -> float | None:
    return round(v, 1) if isinstance(v, (int, float)) else None


def _summary(snap) -> dict | None:
    """Figures for the overview (D10); an unusable snapshot yields null, never an error."""
    if not isinstance(snap, dict):
        return None
    try:
        samples = flatten(snap)
    except (AttributeError, TypeError, ValueError, KeyError, OverflowError):
        log.warning("Snapshot for the figures not readable")
        return None

    def vals(name):
        return [x for x in samples if x.name == name]
    one = lambda name: next((x.value for x in vals(name)), None)  # noqa: E731
    temps = [x.value for x in vals("moni_host_temperature_celsius")]
    fs = max(vals("moni_filesystem_usage_percent"), key=lambda x: x.value, default=None)
    up = vals("moni_container_up")
    try:  # rates are not metrics; a 2.1 agent does not deliver them
        nets = [x["rx_bytes_per_second"] + x["tx_bytes_per_second"] for x in snap["host"]["network"]
                if all(isinstance(x.get(k), (int, float)) and not isinstance(x.get(k), bool) and x[k] >= 0
                       for k in ("rx_bytes_per_second", "tx_bytes_per_second"))]
        total = sum(nets)  # shortcut: sums all interfaces, bond/VLAN/tunnel count twice; if needed only the main interface per server
        net = _round(total) if nets and math.isfinite(total) else None
    except (AttributeError, TypeError, KeyError, OverflowError):  # OverflowError: huge integers
        net = None
    return {"cpu_percent": _round(one("moni_host_cpu_usage_percent")),
            "memory_percent": _round(one("moni_host_memory_usage_percent")),
            "temperature_max_c": _round(max(temps)) if temps else None,
            "filesystem_max": {"mountpoint": dict(fs.labels).get("mountpoint"), "percent": _round(fs.value)} if fs else None,
            "containers_running": sum(x.value == 1 for x in up) if up else None,
            "containers_total": len(up) if up else None,
            "network_bytes_per_second": net}


def _out(conn, s: Server, detail: bool = False) -> dict:
    r = conn.execute("SELECT last_snapshot, agent_info FROM servers WHERE id=?", (s.id,)).fetchone()
    snap, info = _json(r["last_snapshot"]), _clean_info(_json(r["agent_info"]))
    os_info = (snap.get("host") or {}).get("os") if isinstance(snap, dict) and isinstance(snap.get("host"), dict) else None
    family = os_info.get("family") if isinstance(os_info, dict) and os_info.get("family") in ("linux", "windows") else None
    out = {"id": s.id, "name": s.name, "url": s.url, "is_local": s.is_local, "enabled": s.enabled, "status": s.status,
           "failures": s.failures, "last_error": s.last_error,
           "last_seen": iso(datetime.fromtimestamp(s.last_seen, timezone.utc)) if s.last_seen is not None else None,
           "header_names": s.header_names, "warnings": len(w) if isinstance(w := (snap.get("warnings") if isinstance(snap, dict) else None), list) else 0,
           "agent_version": (info or {}).get("version"), "security": s.security,
           "cert_not_after": iso(datetime.fromtimestamp(s.cert_not_after, timezone.utc)) if s.cert_not_after is not None else None,
           "muted_until": iso(datetime.fromtimestamp(s.muted_until, timezone.utc)) if s.muted_until is not None else None,
           "tags": s.tags, "parent_id": s.parent_id, "connection": s.connection,
           "os_family": family, "update_available": None if s.is_local else agent_update.outdated((info or {}).get("version")),
           "summary": _summary(snap)}
    if detail:
        out["agent_info"] = info
        out["update_command"] = agent_update.linux_command() if out["update_available"] and family == "linux" else None
    return out


def _get(store: ServerStore, server_id: int) -> Server:
    s = store.get(server_id)
    if s is None:
        raise ApiProblem(404, "server_not_found", "Server not found")
    return s


@router.get("/health")
def health():
    return {"status": "ok"}


@router.get("/ready")
def ready(request: Request):
    """Public, therefore without details: the database responds and the poller thread is alive (D7)."""
    try:
        conn = db.connect(request.app.state.settings.db_path)
        try:
            conn.execute("SELECT 1").fetchone()
        finally:
            conn.close()
        ok = request.app.state.poller.alive()
    except (sqlite3.Error, OSError):
        ok = False
    return {"status": "ready"} if ok else problem(503, "Not ready yet", code="not_ready")


@router.get("/metrics", dependencies=[read])
def metrics(request: Request):
    with _store(request) as (_, store):
        servers = store.list()
    text = selfmetrics.render(request.app.state.poll_stats.snapshot(), servers,
                              request.app.state.settings.db_path, __version__)
    return Response(text, media_type=prometheus.CONTENT_TYPE)


@router.get("/info", dependencies=[read])
def info(request: Request):
    cfg = request.app.state.settings
    with _store(request) as (conn, _):
        n = conn.execute("SELECT COUNT(*) FROM servers").fetchone()[0]
    return {"version": __version__, "role": "manager", "api_version": "v1", "hostname": read_hostname(cfg.host_etc),
            "tls": cfg.tls, "server_count": n}


@router.get("/ca.crt")
def ca_crt(request: Request):
    """Without sign-in (D11): external systems use it to verify agent certificates. No secret."""
    return Response(request.app.state.pki.ca_pem, media_type="application/x-pem-file")


@router.get("/servers", dependencies=[read])
def list_servers(request: Request):
    with _store(request) as (conn, store):
        return [_out(conn, s) for s in store.list()]


@router.post("/servers", status_code=201)
def create_server(request: Request, body: NewServer, p: Principal = admin):
    if body.connection == "push":
        if any(v is not None for v in (body.url, body.token, body.headers, body.pairing_code)):
            raise ApiProblem(422, "push_only_name", "An agent that connects to the manager needs only a name")
        with _store(request) as (conn, store):
            try:
                s, token = store.add_push(body.name)
            except ValueError as e:
                raise ApiProblem(422, "invalid_input", str(e)) from None
            audit.record(conn, p.actor, "server.added", target=s.name, ip=client_ip(request),
                         details={"connection": "push"})
            return {**_out(conn, s), "push_token": token}
    if (body.token is None) == (body.pairing_code is None) or (body.pairing_code is not None and body.headers is not None):
        raise ApiProblem(422, "token_or_pairing_code", "Specify either token or pairing_code")
    with _store(request) as (conn, store):  # no open transaction during pairing
        try:
            if body.token is None:
                s = pairing.add_server(store, request.app.state.pki, body.name, body.pairing_code, body.url, utcnow(),
                                       request.app.state.settings.poll_timeout_seconds)
            elif not body.url:
                raise ValueError("URL missing")
            else:
                s = store.add(body.name, body.url, body.token, body.headers)
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None
        except PairingError as e:
            # 401 = the agent rejected the pairing token: same code as the agent itself, so the UI keeps the session
            code = "pairing_token_invalid" if e.status == 401 else "pairing_failed"
            raise ApiProblem(e.status, code, e.message) from None
        audit.record(conn, p.actor, "server.added", target=s.name, ip=client_ip(request),
                     details={"url": s.url, "security": s.security, "header_names": s.header_names})
        return _out(conn, s)


@router.get("/servers/{server_id}", dependencies=[read])
def get_server(request: Request, server_id: ServerId):
    with _store(request) as (conn, store):
        return _out(conn, _get(store, server_id), detail=True)


@router.patch("/servers/{server_id}")
def patch_server(request: Request, server_id: ServerId, body: Patch, p: Principal = admin):
    given = body.model_dump(exclude_unset=True)
    if not given or given.get("enabled", True) is None:
        raise ApiProblem(422, "no_fields", "Specify at least one field")
    with _store(request) as (conn, store):
        before = _get(store, server_id)
        try:
            store.set_grouping(server_id, given.get("tags"), given.get("parent_id"),
                               set_tags="tags" in given, set_parent="parent_id" in given)
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None
        if "enabled" in given:
            store.set_enabled(server_id, given["enabled"])
        s = _get(store, server_id)
        old = {"enabled": before.enabled, "tags": before.tags, "parent_id": before.parent_id}
        new = {"enabled": s.enabled, "tags": s.tags, "parent_id": s.parent_id}
        fields = sorted(k for k in given if old[k] != new[k])
        if fields:
            audit.record(conn, p.actor, "server.updated", target=s.name, ip=client_ip(request),
                         details=audit.changes(old, new, fields))
        return _out(conn, s)


@router.post("/servers/{server_id}/push-token")
def renew_push_token(request: Request, server_id: ServerId, p: Principal = admin):
    """New push token for an agent that connects to the manager; the old one stops working at once. Shown once."""
    with _store(request) as (conn, store):
        s = _get(store, server_id)
        try:
            token = store.renew_push_token(server_id)
        except ValueError as e:
            raise ApiProblem(422, "not_push", str(e)) from None
        audit.record(conn, p.actor, "server.push_token_renewed", target=s.name, ip=client_ip(request))
        return {"push_token": token}


@router.delete("/servers/{server_id}", status_code=204)
def delete_server(request: Request, server_id: ServerId, p: Principal = admin):
    with _store(request) as (conn, store):
        old = store.get(server_id)
        try:
            found = store.delete(server_id)
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None
        if found:
            audit.record(conn, p.actor, "server.removed", target=old.name, ip=client_ip(request))
    if not found:
        raise ApiProblem(404, "server_not_found", "Server not found")
    return Response(status_code=204)


@router.get("/servers/{server_id}/snapshot", dependencies=[read])
def snapshot(request: Request, server_id: ServerId):
    with _store(request) as (conn, store):
        _get(store, server_id)
        snap = conn.execute("SELECT last_snapshot FROM servers WHERE id=?", (server_id,)).fetchone()[0]
    if snap is None:
        raise ApiProblem(404, "no_snapshot", "No snapshot yet")
    return Response(snap, media_type="application/json")


@router.get("/servers/{server_id}/series", dependencies=[read])
def series(request: Request, server_id: ServerId):
    with _store(request) as (conn, store):
        _get(store, server_id)
        return tsdb.list_series(conn, server_id)


@router.get("/servers/{server_id}/history", dependencies=[read])
def history(request: Request, server_id: ServerId, metric: str, from_: str | None = Query(None, alias="from"),
            to: str | None = None, resolution: str = "auto", label: list[str] = Query(default=[]),
            max_points: Annotated[int | None, Query(ge=10, le=10000)] = None):
    try:
        end = parse_iso(to) if to else utcnow()
        start = parse_iso(from_) if from_ else end - timedelta(hours=1)
    except (ValueError, OverflowError):
        raise ApiProblem(422, "invalid_time", "Parameters from/to must be ISO 8601 timestamps with time zone") from None
    labels = {}
    for item in label:
        k, sep, v = item.partition(":")
        if not sep:
            raise ApiProblem(422, "invalid_label", "Parameter label must have the form key:value")
        labels[k] = v
    with _store(request) as (conn, store):
        _get(store, server_id)
        try:
            return tsdb.query(conn, server_id, metric, int(start.timestamp()), int(end.timestamp()), resolution, labels or None,
                              max_points)
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None


@router.get("/servers/{server_id}/availability", dependencies=[read])
def availability(request: Request, server_id: ServerId, days: Annotated[int, Query(ge=1, le=90)] = 30):
    """Minutes with stored data per 15-minute bucket; `since` is the later of window start and the time the server was added.

    The window is capped at the minute retention, since older minutes no longer exist.
    """
    end = int(utcnow().timestamp())
    days = min(days, request.app.state.settings.retention_minute_days)
    start = end - days * 86400
    with _store(request) as (conn, store):
        s = _get(store, server_id)
        hours = insights.coverage(conn, server_id, start, end)
    since = max(start, s.created_at or start)
    return {"from": iso(datetime.fromtimestamp(start, timezone.utc)), "to": iso(datetime.fromtimestamp(end, timezone.utc)),
            "since": iso(datetime.fromtimestamp(since, timezone.utc)), "bucket_seconds": insights.BUCKET, "minutes_per_bucket": hours}


@router.get("/reports/monthly", dependencies=[read])
def monthly_report(request: Request, month: Annotated[str, Query(max_length=7)],
                   tz: Annotated[str, Query(max_length=64)] = "UTC"):
    """Availability and alerts per server, success share per check, for one calendar month in a time zone."""
    with db.request_conn(request) as conn:
        try:
            return reports.monthly(conn, month, tz, int(utcnow().timestamp()),
                                   request.app.state.settings.retention_minute_days)
        except ValueError as e:
            raise ApiProblem(422, "invalid_input", str(e)) from None


@router.get("/servers/{server_id}/forecast", dependencies=[read])
def forecast(request: Request, server_id: ServerId):
    """Per file system: current use, linear growth over the last 14 days and expected days until full."""
    now = int(utcnow().timestamp())
    with _store(request) as (conn, store):
        _get(store, server_id)
        return {"days": insights.FORECAST_DAYS, "filesystems": insights.forecast(conn, server_id, now)}


# --- Agent tokens via the manager (D9): only for mTLS servers, never tokens in the log or audit ----------------------

_AGENT_TOKEN_FIELDS = ("id", "name", "scope", "created_at", "expires_at")
_UNREACHABLE = "Agent unreachable"


def _agent(request: Request, server_id: int) -> tuple[Server, AgentClient]:
    with _store(request) as (_, store):  # close the connection again before the network call
        s = _get(store, server_id)
    if s.security != "mtls":
        raise ApiProblem(422, "paired_only", "Only for paired servers")
    try:
        ctx = request.app.state.pki.client_context()
    except (SecretError, OSError, ValueError):
        ctx = None
    if ctx is None:
        raise ApiProblem(500, "manager_certificates_unreadable", "Manager certificates not readable")
    return s, AgentClient(s.url, "", {}, request.app.state.settings.poll_timeout_seconds, ssl_context=ctx)


def _agent_token(t, extra: tuple[str, ...] = ()) -> dict:
    """The agent's response is not trustworthy: only known fields with text or null."""
    keys = _AGENT_TOKEN_FIELDS + extra
    if not isinstance(t, dict) or not isinstance(t.get("id"), str) or \
            not all(t.get(k) is None or isinstance(t.get(k), str) for k in keys):
        raise ApiProblem(502, "agent_unreachable", _UNREACHABLE)
    return {k: t.get(k) for k in keys}


def _call(fn):
    try:
        return fn()
    except AgentError:  # the agent's text stays internal: it can contain response details
        raise ApiProblem(502, "agent_unreachable", _UNREACHABLE) from None


_LOG_ERRORS = {404: "log_source_not_found", 409: "logs_disabled", 501: "logs_not_supported", 503: "logs_unavailable"}
_LOG_TEXT = {404: "Unknown container or service, or nothing logged yet", 409: "Logs are switched off on this host "
             "(MONI_LOGS=1 switches them on)", 501: "Not available on this host", 503: "The logs cannot be read on the host"}


@router.get("/servers/{server_id}/logs")
def server_logs(request: Request, server_id: ServerId, kind: Literal["container", "service"],
                name: Annotated[str, Query(min_length=1, max_length=128)],
                lines: Annotated[int, Query(ge=1, le=MAX_LINES)] = 100, p: Principal = admin):
    """Admins only: last lines from the host, fetched now and not stored. Each fetch is recorded in the audit log."""
    if not SERVICE_NAME.fullmatch(name):
        raise ApiProblem(404, "log_source_not_found", _LOG_TEXT[404])
    with _store(request) as (conn, store):
        s = _get(store, server_id)
        audit.record(conn, p.actor, "server.logs_viewed", target=s.name, ip=client_ip(request),
                     details={"kind": kind, "name": name, "lines": lines})
    if s.is_local:
        try:
            got = read_logs(request.app.state.settings, kind, name, lines)
        except LogError as e:
            raise ApiProblem(e.status, e.code, e.text) from None
    elif s.connection == "push":
        raise ApiProblem(422, "not_for_push", "The manager cannot reach an agent that connects to it")
    else:
        client = _client(request, s)
        try:
            got = client.get("/api/v1/logs", {"kind": kind, "name": name, "lines": lines})
        except AgentError as e:
            if e.status in _LOG_ERRORS:
                raise ApiProblem(e.status, _LOG_ERRORS[e.status], _LOG_TEXT[e.status]) from None
            raise ApiProblem(502, "agent_unreachable", _UNREACHABLE) from None
    return {"kind": kind, "name": name, "lines": _clean_lines(got.get("lines") if isinstance(got, dict) else None)}


def _clean_lines(lines) -> list[dict]:
    """The agent's answer is not trustworthy: known fields only, bounded."""
    if not isinstance(lines, list):
        raise ApiProblem(502, "agent_unreachable", _UNREACHABLE)
    out = []
    for ln in lines[:MAX_LINES]:
        if not isinstance(ln, dict) or not isinstance(ln.get("text"), str):
            continue
        out.append({"time": ln["time"][:40] if isinstance(ln.get("time"), str) else None,
                    "stream": ln["stream"] if ln.get("stream") in ("stdout", "stderr") else None,
                    "priority": ln["priority"] if type(ln.get("priority")) is int and 0 <= ln["priority"] <= 7 else None,
                    "text": ln["text"][:MAX_LINE + 2]})
    return out


def _client(request: Request, s: Server) -> AgentClient:
    """Client for a polled agent, mTLS or token, like the poller."""
    timeout = request.app.state.settings.poll_timeout_seconds
    if s.security == "mtls":
        try:
            ctx = request.app.state.pki.client_context()
        except (SecretError, OSError, ValueError):
            raise ApiProblem(500, "manager_certificates_unreadable", "Manager certificates not readable") from None
        return AgentClient(s.url, "", {}, timeout, ssl_context=ctx)
    with _store(request) as (_, store):
        try:
            token, headers = store.credentials(s.id)
        except (SecretError, ValueError):
            raise ApiProblem(500, "credentials_unreadable", "Credentials cannot be decrypted") from None
    return AgentClient(s.url, token, headers, timeout)


@router.get("/servers/{server_id}/agent-tokens")
def list_agent_tokens(request: Request, server_id: ServerId, p: Principal = admin):
    _, client = _agent(request, server_id)
    return [_agent_token(t) for t in _call(lambda: client.get("/api/v1/tokens", expect=list))]


@router.post("/servers/{server_id}/agent-tokens", status_code=201)
def create_agent_token(request: Request, server_id: ServerId, body: NewAgentToken, p: Principal = admin):
    s, client = _agent(request, server_id)
    out = _agent_token(_call(lambda: client.post("/api/v1/tokens", body.model_dump(exclude_none=True))), ("token",))
    if not isinstance(out["token"], str):
        raise ApiProblem(502, "agent_unreachable", _UNREACHABLE)
    with _store(request) as (conn, _):
        audit.record(conn, p.actor, "agent_token.created", target=s.name, ip=client_ip(request),
                     details={"token_id": out["id"]})
    return out  # plaintext only in this response


@router.delete("/servers/{server_id}/agent-tokens/{token_id}", status_code=204)
def revoke_agent_token(request: Request, server_id: ServerId, token_id: AgentTokenId, p: Principal = admin):
    s, client = _agent(request, server_id)
    failed = None
    try:
        client.delete(f"/api/v1/tokens/{token_id}")
    except AgentError as e:  # the agent's text stays internal
        failed = e
    if failed and failed.status == 404:
        raise ApiProblem(404, "agent_token_not_found", "Agent token not found")
    if failed:
        raise ApiProblem(502, "agent_unreachable", _UNREACHABLE)
    with _store(request) as (conn, _):
        audit.record(conn, p.actor, "agent_token.revoked", target=s.name, ip=client_ip(request),
                     details={"token_id": token_id})
    return Response(status_code=204)
