"""Views derived from the stored time series: data coverage per hour and a disk forecast. Read-only, no new tables."""
import json
import math
import sqlite3
from datetime import datetime, timezone

from ..timeutil import iso

# A server counts as reachable in a minute if a snapshot for that minute was stored. These series exist on every
# agent without labels; the first one found is used. The agent buffers snapshots, so a short gap between manager
# and agent is filled in later and does not count as down time; a host that was off has no snapshots.
_PROBES = ("moni_host_cpu_usage_percent", "moni_host_uptime_seconds")
FORECAST_DAYS = 14
_MIN_POINTS = 24  # hourly averages: at least one day of data
_MIN_SPAN = 2 * 86400  # and two days between first and last point, so a single jump does not become a trend


def _iso(ts: int) -> str:
    return iso(datetime.fromtimestamp(ts, timezone.utc))


def _probe(conn: sqlite3.Connection, server_id: int) -> int | None:
    for name in _PROBES:
        r = conn.execute("SELECT id FROM series WHERE server_id=? AND name=? AND labels='[]'", (server_id, name)).fetchone()
        if r:
            return r[0]
    return None


def coverage(conn: sqlite3.Connection, server_id: int, start: int, end: int) -> list[list]:
    """Per UTC hour: number of minutes in [start, end) with at least one stored sample, as [[hour_iso, minutes], …].

    Uses the minute rollup plus raw samples that are not rolled up yet; hours without any data are left out.
    """
    sid = _probe(conn, server_id)
    if sid is None:
        return []
    rows = conn.execute(
        "SELECT m / 3600 * 3600 AS h, COUNT(*) FROM ("
        " SELECT ts AS m FROM samples_1m WHERE series_id=:s AND ts >= :a AND ts < :b"
        " UNION SELECT ts / 60 * 60 FROM samples_raw WHERE series_id=:s AND ts >= :a AND ts < :b"
        ") GROUP BY h ORDER BY h", {"s": sid, "a": start // 60 * 60, "b": end}).fetchall()
    return [[_iso(h), n] for h, n in rows]


def _latest(conn, series_id: int) -> float | None:
    r = conn.execute("SELECT value FROM samples_raw WHERE series_id=? ORDER BY ts DESC LIMIT 1", (series_id,)).fetchone()
    if r is None:
        r = conn.execute("SELECT avg FROM samples_1m WHERE series_id=? ORDER BY ts DESC LIMIT 1", (series_id,)).fetchone()
    if r is None:
        r = conn.execute("SELECT avg FROM samples_1h WHERE series_id=? ORDER BY ts DESC LIMIT 1", (series_id,)).fetchone()
    return r[0] if r and r[0] is not None and math.isfinite(r[0]) else None


def _slope_per_day(points: list[tuple[int, float]]) -> float | None:
    """Least squares slope in units per day; None without enough data."""
    if len(points) < _MIN_POINTS or points[-1][0] - points[0][0] < _MIN_SPAN:
        return None
    n = len(points)
    mx = sum(t for t, _ in points) / n
    my = sum(v for _, v in points) / n
    sxx = sum((t - mx) ** 2 for t, _ in points)
    if sxx == 0:
        return None
    return sum((t - mx) * (v - my) for t, v in points) / sxx * 86400


def forecast(conn: sqlite3.Connection, server_id: int, now: int, days: int = FORECAST_DAYS) -> list[dict]:
    """Per file system: size, used, growth per day over the last `days` days and the expected time until full.

    days_until_full is None when the file system does not grow or there is not enough data (enough_data says which).
    """
    out = []
    used_rows = conn.execute("SELECT id, labels FROM series WHERE server_id=? AND name='moni_filesystem_used_bytes' "
                             "ORDER BY labels", (server_id,)).fetchall()
    for r in used_rows:
        labels = dict(json.loads(r["labels"]))
        size_row = conn.execute("SELECT id FROM series WHERE server_id=? AND name='moni_filesystem_size_bytes' AND labels=?",
                                (server_id, r["labels"])).fetchone()
        used = _latest(conn, r["id"])
        size = _latest(conn, size_row[0]) if size_row else None
        if used is None or size is None or size <= 0:
            continue
        points = [(ts, v) for ts, v in conn.execute(
            "SELECT ts, avg FROM samples_1h WHERE series_id=? AND ts >= ? ORDER BY ts", (r["id"], now - days * 86400))
            if v is not None and math.isfinite(v)]
        growth = _slope_per_day(points)
        left = (size - used) / growth if growth is not None and growth > 0 else None
        out.append({
            "mountpoint": labels.get("mountpoint"),
            "labels": labels,
            "size_bytes": size,
            "used_bytes": used,
            "percent": round(used / size * 100, 1),
            "enough_data": growth is not None,
            "growth_bytes_per_day": None if growth is None else round(growth),
            "days_until_full": None if left is None else round(left, 1),
            "full_at": None if left is None or left > 36500 else _iso(int(now + left * 86400)),
        })
    return out
