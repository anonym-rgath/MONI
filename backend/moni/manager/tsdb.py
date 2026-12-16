"""Time series storage of the manager: writing, downsampling, retention, queries. Commit is up to the caller."""
import json
import logging
import math
import sqlite3
from datetime import datetime, timezone

from ..config import Settings
from ..metrics_model import flatten
from ..timeutil import iso, parse_iso


log = logging.getLogger(__name__)

_LOOKBACK = 600  # stragglers in the normal cycle; a larger backfill lowers the watermarks in write_snapshots
_TABLES = {"raw": "samples_raw", "1m": "samples_1m", "1h": "samples_1h"}


def _labels_json(labels) -> str:
    return json.dumps(list(labels), separators=(",", ":"))


def write_snapshots(conn: sqlite3.Connection, server_id: int, snapshots: list[dict]) -> int | None:
    # all ids of the server in one query; only new series are inserted. Not cached across calls: ids can be
    # reused after a prune or a deleted server, and this runs inside the caller's write transaction anyway.
    ids: dict[tuple, int] = {(r[0], r[1]): r[2] for r in conn.execute(
        "SELECT name, labels, id FROM series WHERE server_id=?", (server_id,))}
    rows: list[tuple[int, int, float]] = []
    newest = oldest = None
    for snap in snapshots:
        try:
            ts = int(parse_iso(snap["timestamp"]).timestamp())
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
            log.warning("Snapshot without a valid timestamp skipped (server %s)", server_id)
            continue
        for s in flatten(snap):
            try:
                value = float(s.value)
            except OverflowError:
                continue
            # > 2**63: no plausible measurement; sums in downsampling could otherwise overflow to ±inf/NaN
            if s.name == "moni_snapshot_timestamp_seconds" or not math.isfinite(value) or abs(value) > 2 ** 63:
                continue
            key = (s.name, _labels_json(s.labels))
            if key not in ids:
                conn.execute("INSERT OR IGNORE INTO series (server_id, name, labels) VALUES (?, ?, ?)", (server_id, *key))
                ids[key] = conn.execute("SELECT id FROM series WHERE server_id=? AND name=? AND labels=?",
                                        (server_id, *key)).fetchone()[0]
            rows.append((ids[key], ts, value))
        newest = ts if newest is None else max(newest, ts)
        oldest = ts if oldest is None else min(oldest, ts)
    # in order: with duplicate labels the first value wins, as before
    conn.executemany("INSERT OR IGNORE INTO samples_raw (series_id, ts, value) VALUES (?, ?, ?)", rows)
    if oldest is not None:  # backfill behind the watermark: downsample affected buckets again
        for key, size in (("rollup_1m_until", 60), ("rollup_1h_until", 3600)):
            conn.execute("UPDATE meta SET value = min(CAST(value AS INTEGER), ?) WHERE key=?", (oldest // size * size, key))
    return newest


def write_samples(conn: sqlite3.Connection, server_id: int, ts: int, samples) -> None:
    """Values the manager measures itself (service checks) at one point in time; non-finite values are dropped."""
    for s in samples:
        value = float(s.value)
        if not math.isfinite(value) or abs(value) > 2 ** 63:
            continue
        key = (s.name, _labels_json(s.labels))
        conn.execute("INSERT OR IGNORE INTO series (server_id, name, labels) VALUES (?, ?, ?)", (server_id, *key))
        sid = conn.execute("SELECT id FROM series WHERE server_id=? AND name=? AND labels=?", (server_id, *key)).fetchone()[0]
        conn.execute("INSERT OR IGNORE INTO samples_raw (series_id, ts, value) VALUES (?, ?, ?)", (sid, ts, value))


def _until(conn, key: str) -> int:
    r = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return int(r[0]) if r else 0


_ROLLUPS = (
    ("rollup_1m_until", 60, "samples_raw", "samples_1m", "MIN(r.value), AVG(r.value), MAX(r.value), COUNT(*)"),
    ("rollup_1h_until", 3600, "samples_1m", "samples_1h", "MIN(r.min), SUM(r.avg * r.count) / SUM(r.count), MAX(r.max), SUM(r.count)"),
)


def _rollup_sql(size: int, src: str, dst: str, agg: str) -> str:
    # drive via series: range access by primary key instead of a full scan (no index on ts alone)
    return (f"INSERT OR REPLACE INTO {dst} (series_id, ts, min, avg, max, count) "
            f"SELECT r.series_id, r.ts / {size} * {size}, {agg} FROM series s CROSS JOIN {src} r "
            f"ON r.series_id = s.id AND r.ts >= ? AND r.ts < ? GROUP BY r.series_id, r.ts / {size}")


def _prune_sql(table: str) -> str:
    return f"DELETE FROM {table} WHERE series_id IN (SELECT id FROM series) AND ts < ?"


def rollup(conn: sqlite3.Connection, now: int) -> None:
    for key, size, src, dst, agg in _ROLLUPS:
        limit = now // size * size  # only completed buckets
        since = max(_until(conn, key) - _LOOKBACK, 0) // size * size
        conn.execute(_rollup_sql(size, src, dst, agg), (since, limit))
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (key, str(limit)))


def prune(conn: sqlite3.Connection, now: int, settings: Settings) -> None:
    for table, keep in (("samples_raw", settings.retention_raw_hours * 3600),
                        ("samples_1m", settings.retention_minute_days * 86400),
                        ("samples_1h", settings.retention_hour_days * 86400)):
        conn.execute(_prune_sql(table), (now - keep,))
    conn.execute("DELETE FROM series WHERE " + " AND ".join(
        f"NOT EXISTS (SELECT 1 FROM {t} WHERE series_id = series.id)" for t in _TABLES.values()))


def list_series(conn: sqlite3.Connection, server_id: int) -> list[dict]:
    rows = conn.execute("SELECT name, labels FROM series WHERE server_id=? ORDER BY name, labels", (server_id,))
    return [{"metric": r["name"], "labels": dict(json.loads(r["labels"]))} for r in rows]


def pick_resolution(start: int, end: int) -> str:
    span = end - start
    return "raw" if span <= 6 * 3600 else "1m" if span <= 7 * 86400 else "1h"


def _finite(v):
    return v if v is None or math.isfinite(v) else None  # JSON knows no inf/NaN


_STEP = {"raw": 1, "1m": 60, "1h": 3600}


def _bucket(start: int, end: int, res: str, max_points: int | None) -> int | None:
    """Bucket width in seconds so that at most `max_points` remain, a multiple of the stored resolution; None: no thinning."""
    if not max_points:
        return None
    step = _STEP[res]
    if (end - start) // step < max_points:
        return None
    b = -(-(end - start + 1) // max_points)  # ceil
    return -(-b // step) * step


def _points_sql(res: str, bucket: int | None) -> str:
    table = _TABLES[res]
    where = f"FROM {table} WHERE series_id=? AND ts BETWEEN ? AND ?"
    if bucket is None:
        return f"SELECT ts, {'value' if res == 'raw' else 'min, avg, max'} {where} ORDER BY ts"
    # min of the minima, count-weighted mean, max of the maxima: peaks survive the thinning
    agg = "MIN(value), AVG(value), MAX(value)" if res == "raw" else "MIN(min), SUM(avg * count) / SUM(count), MAX(max)"
    return f"SELECT ts / {bucket} * {bucket} AS b, {agg} {where} GROUP BY b ORDER BY b"


def _query(conn, server_id, metric, start, end, res, labels, max_points=None) -> dict:
    bucket = _bucket(start, end, res, max_points)
    sql = _points_sql(res, bucket)
    out = []
    rows = conn.execute("SELECT id, labels FROM series WHERE server_id=? AND name=? ORDER BY labels",
                        (server_id, metric)).fetchall()
    for r in rows:
        lab = dict(json.loads(r["labels"]))
        if labels and any(lab.get(k) != v for k, v in labels.items()):
            continue
        pts = conn.execute(sql, (r["id"], start, end)).fetchall()
        out.append({"labels": lab, "points": [[iso(datetime.fromtimestamp(p[0], timezone.utc)), *map(_finite, p[1:])]
                                              for p in pts]})
    # step_seconds: width of a point when thinned (raw then also comes as [ts, min, avg, max]), otherwise null
    return {"resolution": res, "step_seconds": bucket, "series": out}


def query(conn: sqlite3.Connection, server_id: int, metric: str, start: int, end: int,
          resolution: str = "auto", labels: dict[str, str] | None = None, max_points: int | None = None) -> dict:
    """With `max_points` each series is thinned to at most that many points (min/avg/max per time window)."""
    if start > end:
        raise ValueError("Start is after the end of the time range")
    if resolution not in ("auto", *_TABLES):
        raise ValueError("Unknown resolution (allowed: auto, raw, 1m, 1h)")
    if resolution != "auto":
        return _query(conn, server_id, metric, start, end, resolution, labels, max_points)
    order = list(_TABLES)
    i = order.index(pick_resolution(start, end))
    first = None
    # empty -> coarser first (raw data may already be downsampled), then finer (shortly after installation not yet downsampled)
    for res in [order[i], *order[i + 1:], *reversed(order[:i])]:
        r = _query(conn, server_id, metric, start, end, res, labels, max_points)
        first = first or r
        if any(s["points"] for s in r["series"]):
            return r
    return first
