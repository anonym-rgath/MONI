"""Monthly report: availability and alerts per server, success share per service check. Read-only, no new tables."""
import re
import sqlite3
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from moni.manager import checks, insights
from moni.timeutil import iso

MONTH = re.compile(r"(\d{4})-(0[1-9]|1[0-2])")


def month_bounds(month: str, tz_name: str) -> tuple[int, int, ZoneInfo]:
    """[start, end) of a calendar month in a time zone, as Unix seconds. Raises ValueError with a fixed text."""
    m = MONTH.fullmatch(month)
    if not m:
        raise ValueError("Month must look like 2026-11")
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("Unknown time zone") from None
    y, mo = int(m[1]), int(m[2])
    start = datetime(y, mo, 1, tzinfo=tz)
    end = datetime(y + mo // 12, mo % 12 + 1, 1, tzinfo=tz)
    return int(start.timestamp()), int(end.timestamp()), tz


def _ts(t: int) -> str:
    return iso(datetime.fromtimestamp(t, timezone.utc))


def monthly(conn: sqlite3.Connection, month: str, tz_name: str, now: int, minute_days: int) -> dict:
    start, end, _ = month_bounds(month, tz_name)
    if start >= now:
        raise ValueError("The month has not started yet")
    stop = min(end, now)
    # minutes exist only within the minute retention: before that, availability cannot be told
    kept_from = now - minute_days * 86400
    counted_from = max(start, kept_from)
    alerts = {}
    for sid, sev, n in conn.execute(
            "SELECT server_id, severity, COUNT(*) FROM alert_events WHERE event='firing' AND ts>=? AND ts<? "
            "GROUP BY server_id, severity", (start, stop)):
        alerts.setdefault(sid, {"critical": 0, "warning": 0})
        if sev in ("critical", "warning"):
            alerts[sid][sev] = n
    servers = []
    for r in conn.execute("SELECT id, name, enabled, created_at FROM servers ORDER BY name COLLATE NOCASE"):
        since = max(counted_from, r["created_at"] or counted_from)
        expected = max(0, (stop - since) // 60)
        if expected:
            got = sum(n for _, n in insights.coverage(conn, r["id"], since, stop))
            share = round(100 * min(got, expected) / expected, 2)
        else:
            got, share = 0, None
        servers.append({"id": r["id"], "name": r["name"], "enabled": bool(r["enabled"]),
                        "availability_percent": share, "minutes_counted": expected, "minutes_with_data": min(got, expected),
                        "alerts": alerts.get(r["id"], {"critical": 0, "warning": 0})})
    names = {s["id"]: s["name"] for s in servers}
    local = checks.local_server_id(conn)
    check_rows = [{"id": c.id, "name": c.name, "kind": c.kind, "server": names.get(c.server_id if c.server_id else local),
                   "enabled": c.enabled, "success_percent": checks.uptime(conn, c.id, start, local, stop)}
                  for c in checks.CheckStore(conn).list()]
    return {"month": month, "timezone": tz_name, "from": _ts(start), "to": _ts(stop),
            "availability_from": _ts(min(max(counted_from, start), stop)), "servers": servers, "checks": check_rows}
