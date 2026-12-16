"""Alert workflow: server tags, dependencies, recurring maintenance windows and the suppression they cause.

A server's alerts are suppressed (still evaluated and kept in the history, but not notified) while it is muted by
hand, inside one of its maintenance windows, or while a server it depends on is down.
"""
import json
import re
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

from ..auth.users import Conflict

MAX_TAGS = 10
MAX_WINDOWS = 100
_TAG = re.compile(r"[a-z0-9][a-z0-9_.-]{0,31}")
_DOWN = ("unreachable", "error")


@lru_cache(maxsize=1)
def _zones() -> frozenset[str]:
    return frozenset(available_timezones()) | {"UTC"}


# --- tags -------------------------------------------------------------------------------------------------------------

def normalize_tag(tag) -> str:
    if not isinstance(tag, str) or not _TAG.fullmatch(tag.strip().lower()):
        raise ValueError("Tags: 1 to 32 characters, letters, digits, '.', '_' and '-'")
    return tag.strip().lower()


def normalize_tags(tags) -> list[str]:
    if not isinstance(tags, list):
        raise ValueError("Tags must be a list")
    out = sorted({normalize_tag(t) for t in tags})
    if len(out) > MAX_TAGS:
        raise ValueError(f"At most {MAX_TAGS} tags per server")
    return out


def server_tags(raw: str | None) -> list[str]:
    try:
        tags = json.loads(raw or "[]")
    except ValueError:
        return []
    return [t for t in tags if isinstance(t, str)] if isinstance(tags, list) else []


# --- dependencies -----------------------------------------------------------------------------------------------------

def check_parent(conn: sqlite3.Connection, server_id: int, parent_id: int | None) -> None:
    """A server cannot depend on itself or on a server that (indirectly) depends on it."""
    if parent_id is None:
        return
    if parent_id == server_id:
        raise ValueError("A server cannot depend on itself")
    seen, cur = set(), parent_id
    while cur is not None:
        if cur == server_id:
            raise ValueError("This dependency would create a loop")
        if cur in seen:
            break
        seen.add(cur)
        r = conn.execute("SELECT parent_id FROM servers WHERE id=?", (cur,)).fetchone()
        if r is None:
            if cur == parent_id:
                raise ValueError("Server does not exist")
            break
        cur = r[0]


def down_ancestor(servers: dict[int, sqlite3.Row], server_id: int) -> int | None:
    """The nearest server this one (indirectly) depends on that is down, or None."""
    seen = {server_id}
    cur = servers[server_id]["parent_id"] if server_id in servers else None
    while cur is not None and cur not in seen and cur in servers:
        if servers[cur]["status"] in _DOWN:
            return cur
        seen.add(cur)
        cur = servers[cur]["parent_id"]
    return None


# --- maintenance windows ----------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Window:
    id: int
    name: str
    server_id: int | None
    tag: str | None
    weekdays: list[int]  # 0 Monday ... 6 Sunday
    start: str  # HH:MM local time
    duration_minutes: int
    timezone: str
    enabled: bool
    created_at: int
    updated_at: int

    def applies(self, server_id: int, tags: list[str]) -> bool:
        if self.server_id is not None:
            return self.server_id == server_id
        if self.tag is not None:
            return self.tag in tags
        return True

    def active(self, now: int) -> bool:
        if not self.enabled:
            return False
        try:
            tz = ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError):
            tz = ZoneInfo("UTC")
        hh, mm = map(int, self.start.split(":"))
        today = datetime.fromtimestamp(now, tz).date()
        for back in (0, 1, 2):  # at most a day, but a daylight saving change can stretch it into a third date
            day: date = today - timedelta(days=back)
            if day.weekday() not in self.weekdays:
                continue
            begin = datetime.combine(day, time(hh, mm), tzinfo=tz).timestamp()
            if begin <= now < begin + self.duration_minutes * 60:
                return True
        return False


def _window(r: sqlite3.Row) -> Window:
    m = r["start_minute"]
    return Window(r["id"], r["name"], r["server_id"], r["tag"], [d for d in range(7) if r["weekdays"] >> d & 1],
                  f"{m // 60:02d}:{m % 60:02d}", r["duration_minutes"], r["timezone"], bool(r["enabled"]),
                  r["created_at"], r["updated_at"])


_START = re.compile(r"([01][0-9]|2[0-3]):([0-5][0-9])")


def validate_window(data: dict) -> dict:
    name = data.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 64 or any(not c.isprintable() for c in name):
        raise ValueError("Name must be 1 to 64 characters long")
    sid, tag = data.get("server_id"), data.get("tag")
    if sid is not None and (not isinstance(sid, int) or isinstance(sid, bool)):
        raise ValueError("Server is invalid")
    if tag is not None:
        tag = normalize_tag(tag)
    if sid is not None and tag is not None:
        raise ValueError("Choose a server or a tag, not both")
    days = data.get("weekdays")
    if not isinstance(days, list) or not days or not all(isinstance(d, int) and not isinstance(d, bool) and 0 <= d <= 6
                                                         for d in days):
        raise ValueError("Choose at least one weekday (0 Monday to 6 Sunday)")
    start = data.get("start")
    if not isinstance(start, str) or not _START.fullmatch(start):
        raise ValueError("Start must be a time HH:MM")
    dur = data.get("duration_minutes")
    if not isinstance(dur, int) or isinstance(dur, bool) or not 1 <= dur <= 1440:
        raise ValueError("Duration must be between 1 and 1440 minutes")
    tz = data.get("timezone", "UTC")
    if not isinstance(tz, str) or tz not in _zones():
        raise ValueError("Unknown time zone")
    return {"name": name.strip(), "server_id": sid, "tag": tag, "weekdays": sorted(set(days)), "start": start,
            "duration_minutes": dur, "timezone": tz, "enabled": bool(data.get("enabled", True))}


class WindowStore:
    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn

    @contextmanager
    def transaction(self):
        if self._conn.in_transaction:
            yield
            return
        self._conn.execute("BEGIN IMMEDIATE")
        with self._conn:
            yield

    def list(self) -> list[Window]:
        return [_window(r) for r in self._conn.execute("SELECT * FROM maintenance_windows ORDER BY name, id")]

    def get(self, window_id: int) -> Window | None:
        r = self._conn.execute("SELECT * FROM maintenance_windows WHERE id=?", (window_id,)).fetchone()
        return _window(r) if r else None

    @staticmethod
    def _values(v: dict) -> tuple:
        hh, mm = map(int, v["start"].split(":"))
        return (v["name"], v["server_id"], v["tag"], sum(1 << d for d in v["weekdays"]), hh * 60 + mm,
                v["duration_minutes"], v["timezone"], int(v["enabled"]))

    def _check(self, v: dict) -> None:
        if v["server_id"] is not None and not self._conn.execute("SELECT 1 FROM servers WHERE id=?",
                                                                 (v["server_id"],)).fetchone():
            raise ValueError("Server does not exist")

    def create(self, data: dict, now: int) -> Window:
        v = validate_window(data)
        try:
            with self.transaction():
                self._check(v)
                if self._conn.execute("SELECT COUNT(*) FROM maintenance_windows").fetchone()[0] >= MAX_WINDOWS:
                    raise ValueError(f"At most {MAX_WINDOWS} maintenance windows")
                cur = self._conn.execute(
                    "INSERT INTO maintenance_windows (name, server_id, tag, weekdays, start_minute, duration_minutes, "
                    "timezone, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", (*self._values(v), now, now))
        except sqlite3.IntegrityError:
            raise Conflict("Name is already taken") from None
        return self.get(cur.lastrowid)

    def update(self, window_id: int, data: dict, now: int) -> Window:
        v = validate_window(data)
        try:
            with self.transaction():
                self._check(v)
                self._conn.execute(
                    "UPDATE maintenance_windows SET name=?, server_id=?, tag=?, weekdays=?, start_minute=?, "
                    "duration_minutes=?, timezone=?, enabled=?, updated_at=? WHERE id=?",
                    (*self._values(v), now, window_id))
        except sqlite3.IntegrityError:
            raise Conflict("Name is already taken") from None
        return self.get(window_id)

    def delete(self, window_id: int) -> bool:
        with self.transaction():
            return self._conn.execute("DELETE FROM maintenance_windows WHERE id=?", (window_id,)).rowcount > 0


# --- suppression ------------------------------------------------------------------------------------------------------

def suppression(conn: sqlite3.Connection, now: int) -> dict[int, str]:
    """Server ID -> why its alerts are not notified right now: "muted", "maintenance" or "dependency"."""
    servers = {r["id"]: r for r in conn.execute("SELECT id, status, muted_until, parent_id, tags FROM servers")}
    windows = [w for w in WindowStore(conn).list() if w.active(now)]
    out: dict[int, str] = {}
    for sid, r in servers.items():
        if r["muted_until"] is not None and r["muted_until"] > now:
            out[sid] = "muted"
        elif any(w.applies(sid, server_tags(r["tags"])) for w in windows):
            out[sid] = "maintenance"
        elif down_ancestor(servers, sid) is not None:
            out[sid] = "dependency"
    return out
