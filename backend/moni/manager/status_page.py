"""Status page: current state and 30-day availability of servers, service checks and groups of them.

Signed-in users see every enabled server and check. An admin can also publish a public page without sign-in; it shows
only the servers, checks and groups picked for it, by name, with no addresses, errors or IDs. A group sums up
servers and checks to one state: "all" needs every member up (a website = proxy + app + database), "any" needs one
(redundant servers). An admin can switch the whole feature off; the other settings stay stored. Read-only on the data;
the settings live in meta under the key status_page.
"""
import json
import re
import sqlite3
from datetime import datetime, timezone

from moni.manager import checks, insights, workflow
from moni.timeutil import iso

DAYS = 30
TITLE_MAX = 80
MAX_ENTRIES = 500
MAX_GROUPS = 50
MODES = ("all", "any")
_DEFAULT = {"enabled": True, "public": False, "title": "Status", "servers": [], "checks": [], "groups": []}
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def _stored(conn: sqlite3.Connection) -> dict:
    r = conn.execute("SELECT value FROM meta WHERE key='status_page'").fetchone()
    try:
        return _validate(json.loads(r[0])) if r else json.loads(json.dumps(_DEFAULT))
    except (ValueError, TypeError, AttributeError):  # only reachable by hand in the DB: the page stays private
        return json.loads(json.dumps(_DEFAULT))


def settings(conn: sqlite3.Connection) -> dict:
    """The stored settings, with picks of servers and checks that no longer exist left out."""
    value = _stored(conn)
    for table in ("servers", "checks"):
        known = {r[0] for r in conn.execute(f"SELECT id FROM {table}")}  # noqa: S608 (fixed table names)
        value[table] = [i for i in value[table] if i in known]
        for g in value["groups"]:
            g[table] = [i for i in g[table] if i in known]
    value["groups"] = [g for g in value["groups"] if g["servers"] or g["checks"]]  # all members gone
    return value


def enabled(conn: sqlite3.Connection) -> bool:
    return _stored(conn)["enabled"]


def forget(conn: sqlite3.Connection, table: str, entry_id: int) -> None:
    """Drops a deleted server or check from the public picks, in the caller's transaction."""
    value = _stored(conn)
    if entry_id in value[table] or any(entry_id in g[table] for g in value["groups"]):
        value[table] = [i for i in value[table] if i != entry_id]
        for g in value["groups"]:
            g[table] = [i for i in g[table] if i != entry_id]
        # a group without members would make the stored settings invalid (and the page private): drop it
        value["groups"] = [g for g in value["groups"] if g["servers"] or g["checks"]]
        conn.execute("UPDATE meta SET value=? WHERE key='status_page'", (json.dumps(value),))


def _ids(v, what: str) -> list[int]:
    if not isinstance(v, list) or len(v) > MAX_ENTRIES:
        raise ValueError(f"{what} must be a list of at most {MAX_ENTRIES} IDs")
    if not all(isinstance(i, int) and not isinstance(i, bool) and i > 0 for i in v):
        raise ValueError(f"{what} must contain positive whole numbers")
    return sorted(set(v))


def _name(v, what: str) -> str:
    if not isinstance(v, str) or not v.strip() or len(v) > TITLE_MAX or _CONTROL.search(v):
        raise ValueError(f"{what} must be 1 to {TITLE_MAX} characters without control characters")
    return v.strip()


def _groups(v) -> list[dict]:
    if not isinstance(v, list) or len(v) > MAX_GROUPS:
        raise ValueError(f"Groups must be a list of at most {MAX_GROUPS}")
    out, seen = [], set()
    for g in v:
        if not isinstance(g, dict):
            raise ValueError("A group must be an object")
        name = _name(g.get("name"), "Group name")
        if name.casefold() in seen:
            raise ValueError("Group names must be unique")
        seen.add(name.casefold())
        mode, public = g.get("mode", "all"), g.get("public", False)
        if mode not in MODES:
            raise ValueError("Group mode must be all or any")
        if not isinstance(public, bool):
            raise ValueError("public must be true or false")
        members = {"servers": _ids(g.get("servers", []), "Servers"), "checks": _ids(g.get("checks", []), "Checks")}
        if not members["servers"] and not members["checks"]:
            raise ValueError("A group needs at least one server or check")
        out.append({"name": name, "mode": mode, **members, "public": public})
    return out


def _validate(v: dict) -> dict:
    if not isinstance(v, dict):
        raise ValueError("Settings must be an object")
    on, public, title = v.get("enabled", True), v.get("public", False), v.get("title", _DEFAULT["title"])
    if not isinstance(on, bool):
        raise ValueError("enabled must be true or false")
    if not isinstance(public, bool):
        raise ValueError("public must be true or false")
    if not isinstance(title, str) or not title.strip() or len(title) > TITLE_MAX or _CONTROL.search(title):
        raise ValueError(f"Title must be 1 to {TITLE_MAX} characters without control characters")
    return {"enabled": on, "public": public, "title": title.strip(), "servers": _ids(v.get("servers", []), "Servers"),
            "checks": _ids(v.get("checks", []), "Checks"), "groups": _groups(v.get("groups", []))}


def save_settings(conn: sqlite3.Connection, data: dict) -> dict:
    """Validates and stores; IDs must name existing servers and checks. Raises ValueError with a fixed text.
    Without "groups" or "enabled" the stored value stays (older clients)."""
    stored = _stored(conn)
    data = {**data, **{k: stored[k] for k in ("enabled", "groups") if data.get(k) is None}}
    value = _validate(data)
    for table, key, what in (("servers", "servers", "Server"), ("checks", "checks", "Check")):
        known = {r[0] for r in conn.execute(f"SELECT id FROM {table}")}  # noqa: S608 (fixed table names)
        picked = value[key] + [i for g in value["groups"] for i in g[key]]
        if missing := [i for i in picked if i not in known]:
            raise ValueError(f"{what} {missing[0]} does not exist")
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('status_page', ?)", (json.dumps(value),))
    return value


def _day_starts(now: int) -> list[int]:
    today = now // 86400 * 86400
    return [today - (DAYS - 1 - i) * 86400 for i in range(DAYS)]


def _server_days(conn, server_id: int, since: int, now: int, starts: list[int]) -> tuple[list, float | None]:
    """Per UTC day the share of minutes with data, from `since` (added, or start of the minute retention) to now."""
    per_day: dict[int, int] = {}
    for bucket, n in insights.coverage(conn, server_id, max(since, starts[0]), now):
        ts = int(datetime.fromisoformat(bucket).timestamp())
        per_day[ts // 86400 * 86400] = per_day.get(ts // 86400 * 86400, 0) + n
    days, got_all, expected_all = [], 0, 0
    for d in starts:
        expected = max(0, (min(d + 86400, now) - max(d, since)) // 60)
        got = min(per_day.get(d, 0), expected)
        days.append(round(100 * got / expected, 2) if expected else None)
        got_all, expected_all = got_all + got, expected_all + expected
    return days, (round(100 * got_all / expected_all, 2) if expected_all else None)


def _check_days(conn, check_id: int, local: int | None, now: int, starts: list[int]) -> tuple[list, float | None]:
    days = [checks.uptime(conn, check_id, d, local, min(d + 86400, now)) for d in starts]
    return days, checks.uptime(conn, check_id, starts[0], local, now)


def _server_state(r, suppressed: str | None) -> str:
    if suppressed == "maintenance":
        return "maintenance"
    return {"ok": "up", "unreachable": "down", "error": "down"}.get(r["status"], "unknown")


def _group_state(mode: str, states: list[str]) -> str:
    if not states:
        return "unknown"
    if mode == "any":
        order = ("up", "maintenance", "unknown", "down")  # the best member counts
    else:
        order = ("down", "unknown", "maintenance", "up")  # the worst member counts
    return next(s for s in order if s in states)


def _group(g: dict, members: list[dict], days: int) -> dict:
    """Day values and the 30-day share: the weakest member's ("all") or the strongest member's ("any"). Outages of
    different members at different times are not added up, so "all" can look slightly better than it was."""
    pick = max if g["mode"] == "any" else min

    def combine(values):
        known = [v for v in values if v is not None]
        return pick(known) if known else None

    return {"name": g["name"], "mode": g["mode"], "state": _group_state(g["mode"], [m["state"] for m in members]),
            "uptime_percent": combine(m["uptime_percent"] for m in members),
            "days": [combine(m["days"][i] for m in members) for i in range(days)],
            "members": [{"kind": m["kind"], "id": m["id"], "name": m["name"], "state": m["state"]} for m in members],
            "public": g["public"]}


def build(conn: sqlite3.Connection, now: int, minute_days: int, public: bool) -> dict:
    """The page. public=True keeps only the picked entries and leaves out IDs and group members; the caller checks
    that it is on."""
    cfg = settings(conn)
    starts = _day_starts(now)
    kept_from = now - minute_days * 86400  # minutes before that no longer exist
    suppressed = workflow.suppression(conn, now)
    wanted_servers = set(cfg["servers"]) | {i for g in cfg["groups"] for i in g["servers"]}
    wanted_checks = set(cfg["checks"]) | {i for g in cfg["groups"] for i in g["checks"]}
    servers = []
    for r in conn.execute("SELECT id, name, status, created_at FROM servers WHERE enabled=1 ORDER BY name COLLATE NOCASE"):
        if public and r["id"] not in wanted_servers:
            continue
        days, uptime = _server_days(conn, r["id"], max(kept_from, r["created_at"] or kept_from), now, starts)
        servers.append({"id": r["id"], "name": r["name"], "state": _server_state(r, suppressed.get(r["id"])),
                        "uptime_percent": uptime, "days": days, "public": r["id"] in cfg["servers"]})
    local = checks.local_server_id(conn)
    check_rows = []
    for c in sorted(checks.CheckStore(conn).list(), key=lambda c: c.name.casefold()):
        if not c.enabled or (public and c.id not in wanted_checks):
            continue
        days, uptime = _check_days(conn, c.id, local, now, starts)
        state = "unknown" if c.last_ok is None else "up" if c.last_ok else "down"
        check_rows.append({"id": c.id, "name": c.name, "state": state, "uptime_percent": uptime, "days": days,
                           "public": c.id in cfg["checks"]})
    by_ref = {("server", x["id"]): x for x in servers} | {("check", x["id"]): x for x in check_rows}
    groups = []
    for g in cfg["groups"]:
        if public and not g["public"]:
            continue
        refs = [("server", i) for i in g["servers"]] + [("check", i) for i in g["checks"]]
        members = [{**by_ref[r], "kind": r[0]} for r in refs if r in by_ref]  # disabled members do not count
        groups.append(_group(g, members, len(starts)))
    if public:  # members only feed their groups
        servers = [x for x in servers if x["public"]]
        check_rows = [x for x in check_rows if x["public"]]
    states = [x["state"] for x in servers + check_rows + groups]
    down = states.count("down")
    overall = ("unknown" if not states else "outage" if down and down == len(states) else "degraded" if down
               else "maintenance" if "maintenance" in states else "operational" if "up" in states else "unknown")
    out = {"title": cfg["title"], "updated_at": iso(datetime.fromtimestamp(now, timezone.utc)), "overall": overall,
           "days": [iso(datetime.fromtimestamp(d, timezone.utc)) for d in starts], "groups": groups,
           "servers": servers, "checks": check_rows}
    if public:
        for x in servers + check_rows:
            del x["id"], x["public"]
        for x in groups:
            del x["members"], x["public"]
    else:
        out["public"] = cfg["public"]
    return out
