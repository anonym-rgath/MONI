"""Service checks: validation, storage, values for the alert evaluation and the thread that runs them.

The manager runs every check itself (probes.py). The result stays on the row (alerting reads it every cycle);
up, response time and certificate expiry also go into the time series of the manager's own server, labeled with
the check ID, for the charts and the availability.
"""
import ipaddress
import json
import logging
import math
import re
import sqlite3
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from urllib.parse import urlsplit

from ..auth.users import Conflict
from ..config import Settings
from ..metrics_model import Sample
from . import db, probes, tsdb

log = logging.getLogger("moni.manager.checks")

KINDS = ("http", "tcp", "ping", "dns")
MAX_CHECKS = 200
_WORKERS = 16
_HOST = re.compile(r"(?=.{1,253}$)[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9])?)*\.?")
_STATUS = re.compile(r"[1-5][0-9]{2}(-[1-5][0-9]{2})?(,[1-5][0-9]{2}(-[1-5][0-9]{2})?)*")
METRICS = ("moni_check_up", "moni_check_response_seconds", "moni_check_cert_days_left")


@dataclass(frozen=True)
class Check:
    id: int
    name: str
    kind: str
    target: str
    config: dict
    interval_seconds: int
    timeout_seconds: int
    server_id: int | None
    enabled: bool
    created_at: int
    updated_at: int
    last_run: int | None
    last_ok: bool | None
    last_seconds: float | None
    last_error: str | None
    cert_not_after: int | None


def _check(r: sqlite3.Row) -> Check:
    return Check(r["id"], r["name"], r["kind"], r["target"], json.loads(r["config"]), r["interval_seconds"],
                 r["timeout_seconds"], r["server_id"], bool(r["enabled"]), r["created_at"], r["updated_at"],
                 r["last_run"], None if r["last_ok"] is None else bool(r["last_ok"]), r["last_seconds"],
                 r["last_error"], r["cert_not_after"])


def _int(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _visible(v: str) -> bool:
    return all(0x21 <= ord(c) <= 0x7E for c in v)


def _host(v) -> bool:
    if not isinstance(v, str):
        return False
    try:
        ipaddress.ip_address(v)
        return True
    except ValueError:
        return bool(_HOST.fullmatch(v))


def _url(v) -> None:
    if not isinstance(v, str) or not 1 <= len(v) <= 2048 or not _visible(v):
        raise ValueError("URL is invalid (only visible ASCII without spaces, at most 2048 characters)")
    try:
        u = urlsplit(v)
        host, _ = u.hostname, u.port
    except ValueError:
        raise ValueError("URL is invalid") from None
    if u.scheme not in ("http", "https") or not host:
        raise ValueError("URL must start with http:// or https:// and contain a host")
    if "@" in u.netloc:
        raise ValueError("URL must not contain credentials")


def _bool(cfg: dict, key: str, default: bool) -> bool:
    v = cfg.get(key, default)
    if not isinstance(v, bool):
        raise ValueError(f"{key} must be true or false")
    return v


def _config(kind: str, target, cfg) -> tuple[str, dict]:
    """Checks target and options of a kind; unknown options are rejected."""
    if not isinstance(cfg, dict):
        raise ValueError("Options must be an object")
    allowed = {"http": {"expected_status", "keyword", "verify_tls", "follow_redirects"},
               "tcp": {"tls", "verify_tls"}, "ping": set(), "dns": {"record_type", "server", "expected"}}[kind]
    if extra := sorted(set(cfg) - allowed):
        raise ValueError(f"Unknown option {extra[0][:32]} for this kind")
    if kind == "http":
        _url(target)
        status = cfg.get("expected_status", "200-399")
        if not isinstance(status, str) or len(status) > 64 or not _STATUS.fullmatch(status.replace(" ", "")):
            raise ValueError("Expected status must look like 200-299 or 200,204 (codes 100 to 599)")
        status = status.replace(" ", "")
        keyword = cfg.get("keyword")
        if keyword is not None and (not isinstance(keyword, str) or not 1 <= len(keyword) <= 128
                                    or not keyword.isprintable()):
            raise ValueError("Keyword must be 1 to 128 printable characters")
        out = {"expected_status": status, "keyword": keyword, "verify_tls": _bool(cfg, "verify_tls", True),
               "follow_redirects": _bool(cfg, "follow_redirects", True)}
        return target, out
    if kind == "tcp":
        try:
            host, _ = probes.split_host_port(target) if isinstance(target, str) else (None, None)
        except ValueError:
            host = None
        if not _host(host) or len(target) > 300:
            raise ValueError("Target must be host:port (IPv6 as [address]:port)")
        return target, {"tls": _bool(cfg, "tls", False), "verify_tls": _bool(cfg, "verify_tls", True)}
    if not _host(target):
        raise ValueError("Target must be a host name or an IP address")
    if kind == "ping":
        return target, {}
    rtype = cfg.get("record_type", "A")
    if rtype not in probes.RECORD_TYPES:
        raise ValueError("Record type must be one of " + ", ".join(probes.RECORD_TYPES))
    server = cfg.get("server")
    if server is not None:
        try:
            ipaddress.ip_address(server)
        except (ValueError, TypeError):
            raise ValueError("DNS server must be an IP address") from None
    expected = cfg.get("expected")
    if expected is not None and (not isinstance(expected, str) or not 1 <= len(expected) <= 256
                                 or not expected.isprintable()):
        raise ValueError("Expected value must be 1 to 256 printable characters")
    return target, {"record_type": rtype, "server": server, "expected": expected}


def validate(data: dict) -> dict:
    """Checks and normalizes a check (without id, timestamps and results). Raises ValueError with a fixed text."""
    name = data.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 64 or any(not c.isprintable() for c in name):
        raise ValueError("Name must be 1 to 64 characters long")
    kind = data.get("kind")
    if kind not in KINDS:
        raise ValueError("Kind must be http, tcp, ping or dns")
    target = data.get("target")
    if isinstance(target, str):
        target = target.strip()
    target, cfg = _config(kind, target, data.get("config") or {})
    interval, timeout = data.get("interval_seconds", 60), data.get("timeout_seconds", 10)
    if not _int(interval) or not 30 <= interval <= 3600:
        raise ValueError("Interval must be between 30 and 3600 seconds")
    if not _int(timeout) or not 1 <= timeout <= 60 or timeout >= interval:
        raise ValueError("Timeout must be between 1 and 60 seconds and shorter than the interval")
    sid = data.get("server_id")
    if sid is not None and not _int(sid):
        raise ValueError("Server is invalid")
    return {"name": name.strip(), "kind": kind, "target": target, "config": cfg, "interval_seconds": interval,
            "timeout_seconds": timeout, "server_id": sid, "enabled": bool(data.get("enabled", True))}


# Changing one of these makes the previous result meaningless: it is cleared and the check runs right away.
_PROBE_FIELDS = ("kind", "target", "config", "timeout_seconds")


class CheckStore:
    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn

    @contextmanager
    def transaction(self):
        """Commits only if the transaction was started here; otherwise the caller decides."""
        if self._conn.in_transaction:
            yield
            return
        self._conn.execute("BEGIN IMMEDIATE")
        with self._conn:
            yield

    def list(self) -> list[Check]:
        return [_check(r) for r in self._conn.execute("SELECT * FROM checks ORDER BY name COLLATE NOCASE, id")]

    def get(self, check_id: int) -> Check | None:
        r = self._conn.execute("SELECT * FROM checks WHERE id=?", (check_id,)).fetchone()
        return _check(r) if r else None

    def _check_server(self, sid) -> None:
        if sid is not None and not self._conn.execute("SELECT 1 FROM servers WHERE id=?", (sid,)).fetchone():
            raise ValueError("Server does not exist")

    def create(self, data: dict, now: int) -> Check:
        v = validate(data)
        try:
            with self.transaction():
                self._check_server(v["server_id"])
                if self._conn.execute("SELECT COUNT(*) FROM checks").fetchone()[0] >= MAX_CHECKS:
                    raise ValueError(f"At most {MAX_CHECKS} checks")
                cur = self._conn.execute(
                    "INSERT INTO checks (name, kind, target, config, interval_seconds, timeout_seconds, server_id, "
                    "enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (v["name"], v["kind"], v["target"], json.dumps(v["config"], sort_keys=True), v["interval_seconds"],
                     v["timeout_seconds"], v["server_id"], int(v["enabled"]), now, now))
        except sqlite3.IntegrityError as e:
            if "UNIQUE" not in str(e):
                raise
            raise Conflict("Check name is already taken") from None
        return self.get(cur.lastrowid)

    def update(self, check_id: int, data: dict, now: int) -> Check | None:
        v = validate(data)
        try:
            with self.transaction():
                old = self.get(check_id)
                if old is None:
                    return None
                self._check_server(v["server_id"])
                reset = any(getattr(old, k) != v[k] for k in _PROBE_FIELDS) or (v["enabled"] and not old.enabled)
                self._conn.execute(
                    "UPDATE checks SET name=?, kind=?, target=?, config=?, interval_seconds=?, timeout_seconds=?, "
                    "server_id=?, enabled=?, updated_at=?, revision=revision+1 WHERE id=?",
                    (v["name"], v["kind"], v["target"], json.dumps(v["config"], sort_keys=True), v["interval_seconds"],
                     v["timeout_seconds"], v["server_id"], int(v["enabled"]), now, check_id))
                if reset:
                    self._conn.execute("UPDATE checks SET last_run=NULL, last_ok=NULL, last_seconds=NULL, "
                                       "last_error=NULL, cert_not_after=NULL WHERE id=?", (check_id,))
        except sqlite3.IntegrityError as e:
            if "UNIQUE" not in str(e):
                raise
            raise Conflict("Check name is already taken") from None
        return self.get(check_id)

    def delete(self, check_id: int) -> bool:
        from moni.manager import status_page  # status_page imports this module
        with self.transaction():
            if self._conn.execute("DELETE FROM checks WHERE id=?", (check_id,)).rowcount == 0:
                return False
            status_page.forget(self._conn, "checks", check_id)  # a reused ID must not inherit the public opt-in
            return True


def local_server_id(conn: sqlite3.Connection) -> int | None:
    r = conn.execute("SELECT id FROM servers WHERE is_local=1").fetchone()
    return r[0] if r else None


def samples(conn: sqlite3.Connection, now: int) -> dict[int, list[Sample]]:
    """Values for the alert evaluation per server (a check without a server belongs to the manager's own one).

    Only enabled checks that have run since their last change; a disabled or deleted check drops out."""
    local = local_server_id(conn)
    out: dict[int, list[Sample]] = {}
    for r in conn.execute("SELECT * FROM checks WHERE enabled=1 AND last_run IS NOT NULL ORDER BY id"):
        sid = r["server_id"] if r["server_id"] is not None else local
        if sid is None:
            continue
        lab = (("check", r["name"]), ("kind", r["kind"]))
        s = out.setdefault(sid, [])
        s.append(Sample("moni_check_up", lab, int(r["last_ok"])))
        if r["last_ok"] and r["last_seconds"] is not None:
            s.append(Sample("moni_check_response_seconds", lab, r["last_seconds"]))
        if r["cert_not_after"] is not None:
            s.append(Sample("moni_check_cert_days_left", lab, round((r["cert_not_after"] - now) / 86400, 1)))
    return out


def series_labels(check_id: int) -> dict[str, str]:
    return {"check_id": str(check_id)}


def uptime(conn: sqlite3.Connection, check_id: int, start: int, local: int | None, end: int | None = None) -> float | None:
    """Share of successful runs in [start, end) in percent (end None: until now), from the stored moni_check_up series;
    None without data.

    Each tier counts where the next finer one is already rolled up, weighted by the number of runs."""
    if local is None:
        return None
    r = conn.execute("SELECT id FROM series WHERE server_id=? AND name='moni_check_up' AND labels=?",
                     (local, tsdb._labels_json(tuple(series_labels(check_id).items())))).fetchone()
    if r is None:
        return None
    until_1m, until_1h = (int((conn.execute("SELECT value FROM meta WHERE key=?", (k,)).fetchone() or [0])[0])
                          for k in ("rollup_1m_until", "rollup_1h_until"))
    stop = end if end is not None else 2**62
    # Hourly values only for hours that lie wholly in [start, stop): with a time zone offset of e.g. 5:45 a month
    # starts inside an hour, and that hour's runs belong partly to the month before. The rest comes from minutes.
    h0 = -(-start // 3600) * 3600
    h1 = max(h0, min(until_1h, stop) // 3600 * 3600)
    total = n = 0.0
    for sql, args in (
            ("SELECT SUM(avg * count), SUM(count) FROM samples_1h WHERE series_id=? AND ts>=? AND ts<?",
             (r[0], h0, h1)),
            ("SELECT SUM(avg * count), SUM(count) FROM samples_1m WHERE series_id=? AND ts>=? AND ts<? "
             "AND NOT (ts>=? AND ts<?)", (r[0], start, min(until_1m, stop), h0, h1)),
            ("SELECT SUM(value), COUNT(*) FROM samples_raw WHERE series_id=? AND ts>=? AND ts<?",
             (r[0], max(start, until_1m), stop))):
        s, c = conn.execute(sql, args).fetchone()
        if c:
            total, n = total + s, n + c
    return round(100 * total / n, 2) if n and math.isfinite(total) else None


# --- running ------------------------------------------------------------------------------------------------------

class Checker:
    """Own thread: starts due checks in a pool and stores each result as soon as it is there.

    Never a network call while a DB transaction is open; a check is never started twice at the same time."""

    def __init__(self, settings: Settings, probe=probes.run, tick: float = 1.0):
        self._settings, self._probe, self._tick = settings, probe, tick
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._running: dict[int, tuple[Future, int, int]] = {}  # check ID -> (future, start, revision)
        self._pool: ThreadPoolExecutor | None = None

    def alive(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def _due(self, conn, now: int) -> list[sqlite3.Row]:
        return conn.execute("SELECT id, kind, target, config, timeout_seconds, revision FROM checks WHERE enabled=1 "
                            "AND (last_run IS NULL OR last_run + interval_seconds <= ?) ORDER BY id", (now,)).fetchall()

    def _store(self, conn, done: list[tuple[int, int, int, probes.Result]]) -> None:
        local = local_server_id(conn)
        conn.execute("BEGIN IMMEDIATE")
        try:
            for cid, start, revision, res in done:
                # changed or deleted meanwhile: the result belongs to the old settings
                if not conn.execute("UPDATE checks SET last_run=?, last_ok=?, last_seconds=?, last_error=?, "
                                    "cert_not_after=? WHERE id=? AND revision=?",
                                    (start, int(res.ok), res.seconds, res.error, res.cert_not_after, cid,
                                     revision)).rowcount or local is None:
                    continue
                lab = tuple(series_labels(cid).items())
                rows = [Sample("moni_check_up", lab, int(res.ok))]
                if res.ok and res.seconds is not None:
                    rows.append(Sample("moni_check_response_seconds", lab, res.seconds))
                if res.cert_not_after is not None:
                    rows.append(Sample("moni_check_cert_days_left", lab, round((res.cert_not_after - start) / 86400, 1)))
                tsdb.write_samples(conn, local, start, rows)
            conn.commit()
        except BaseException:
            conn.rollback()
            raise

    def run_once(self, now: int) -> None:
        if self._pool is None:
            self._pool = ThreadPoolExecutor(max_workers=_WORKERS, thread_name_prefix="moni-check")
        conn = db.connect(self._settings.db_path)
        try:
            due = self._due(conn, now)
            if conn.in_transaction:
                conn.commit()
            for r in due:
                if r["id"] in self._running:
                    continue
                fut = self._pool.submit(self._probe, r["kind"], r["target"], json.loads(r["config"]),
                                        r["timeout_seconds"])
                self._running[r["id"]] = (fut, now, r["revision"])
            done = [(cid, start, upd, f.result()) for cid, (f, start, upd) in list(self._running.items()) if f.done()]
            for cid, *_ in done:
                del self._running[cid]
            if done:
                self._store(conn, done)
        finally:
            conn.close()

    def wait_idle(self, timeout: float = 10) -> None:
        """For tests: waits until all started probes are finished (results are stored by the next run_once)."""
        end = time.monotonic() + timeout
        while any(not f.done() for f, *_ in self._running.values()) and time.monotonic() < end:
            time.sleep(0.01)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.run_once(int(time.time()))
            except Exception as e:  # the thread must never die; the text could contain values
                log.error("Check run failed (%s)", type(e).__name__)
            self._stop.wait(self._tick)

    def start(self) -> None:
        if self.alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="moni-checker", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)
        if self._pool is not None:
            self._pool.shutdown(wait=False, cancel_futures=True)
            self._pool = None
