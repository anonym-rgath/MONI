"""Audit log (D10). Details never contain secrets (caller's duty)."""
import csv
import io
import json
import sqlite3
import time
from datetime import datetime, timezone
from typing import Literal, get_args

from .. import timeutil

RETENTION_DAYS = 365
_MAX = 256


def _cut(v: str | None) -> str | None:
    return None if v is None else v[:_MAX]


def record(conn: sqlite3.Connection, actor: str, action: str, *, target: str | None = None, ip: str | None = None,
           details: dict | None = None, now: int | None = None) -> None:
    """Writes an entry; commits only if the caller has no transaction open."""
    d = None if details is None else json.dumps(details, allow_nan=False)
    own = not conn.in_transaction
    conn.execute("INSERT INTO audit_log (ts, actor, action, target, ip, details) VALUES (?,?,?,?,?,?)",
                 (int(time.time()) if now is None else now, _cut(actor), _cut(action), _cut(target), _cut(ip), d))
    if own:
        conn.commit()


Category = Literal["signin", "users", "servers", "alerting", "tokens", "system"]
# Filter groups of the audit page; patterns are LIKE patterns with "\\" as escape character.
CATEGORIES: dict[Category, tuple[str, ...]] = {
    "signin": ("login.%", "logout", "oidc.login", "oidc.failure", "recovery\\_code.used", "access.%", "mfa.%"),
    "users": ("user.%", "password.%", "totp.%", "recovery\\_codes.%", "setup.%"),
    "servers": ("server.%", "agent\\_token.%", "agent\\_cert.%", "agent\\_enrollment.%", "check.%"),
    "alerting": ("rule.%", "channel.%", "alerting.%", "alert.%", "maintenance.%"),
    "tokens": ("token.%",),
    "system": ("oidc.config\\_changed", "secret.%", "system.%", "audit.%", "config.%", "status\\_page.%"),
}
assert set(CATEGORIES) == set(get_args(Category))


def _like(text: str) -> str:
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def entries(conn: sqlite3.Connection, limit: int = 100, before: int | None = None, *, category: Category | None = None,
            q: str | None = None) -> list[dict]:
    """Newest first; category (key of CATEGORIES) and q (substring in actor, action, target, IP or details) narrow."""
    where, args = ["(? IS NULL OR id < ?)"], [before, before]
    if category is not None:
        patterns = CATEGORIES[category]
        where.append("(" + " OR ".join("action LIKE ? ESCAPE '\\'" for _ in patterns) + ")")
        args += patterns
    if q:
        where.append("(" + " OR ".join(f"{c} LIKE ? ESCAPE '\\'" for c in ("actor", "action", "target", "ip", "details")) + ")")
        args += [_like(q)] * 5
    rows = conn.execute(f"SELECT * FROM audit_log WHERE {' AND '.join(where)} ORDER BY id DESC LIMIT ?",
                        (*args, limit)).fetchall()
    return [{"id": r["id"], "ts": timeutil.iso(datetime.fromtimestamp(r["ts"], timezone.utc)), "actor": r["actor"],
             "action": r["action"], "target": r["target"], "ip": r["ip"],
             "details": None if r["details"] is None else json.loads(r["details"])} for r in rows]


_BROWSERS = (("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"), ("Safari/", "Safari"))
_SYSTEMS = (("Android", "Android"), ("iPhone", "iOS"), ("iPad", "iPadOS"), ("Windows", "Windows"), ("Mac OS X", "macOS"),
            ("CrOS", "ChromeOS"), ("Linux", "Linux"))


def device(user_agent: str | None) -> str | None:
    """Coarse browser and system from the User-Agent ("Firefox · macOS"); the raw header is never stored."""
    ua = (user_agent or "").strip()
    if not ua:
        return None
    browser = next((name for mark, name in _BROWSERS if mark in ua), None)
    system = next((name for mark, name in _SYSTEMS if mark in ua), None)
    if browser is None and system is None:  # tools such as curl/8.5: only the product name
        return _cut(ua.split("/", 1)[0].split(" ", 1)[0][:40]) or None
    return " · ".join(x for x in (browser, system) if x)


def changes(old: dict, new: dict, fields, hidden=()) -> dict:
    """Before/after of changed fields for the details: {"changes": {field: {"from": a, "to": b}}}.

    hidden fields (secrets, URLs, recipients) appear only as {"hidden": True}, never with values (D10).
    """
    out: dict = {}
    for k in fields:
        if k in hidden:
            out[k] = {"hidden": True}
        elif old.get(k) != new.get(k):
            out[k] = {"from": old.get(k), "to": new.get(k)}
    return {"changes": out}


def started(conn: sqlite3.Connection, version: str, now: int | None = None) -> None:
    """Manager start with its version; names the previous version when it changed (update or downgrade)."""
    row = conn.execute("SELECT details FROM audit_log WHERE action='system.started' ORDER BY id DESC LIMIT 1").fetchone()
    try:
        before = json.loads(row["details"]).get("version") if row and row["details"] else None
    except (ValueError, AttributeError):
        before = None
    details = {"version": version}
    if isinstance(before, str) and before != version:
        details["previous"] = before
    record(conn, "system", "system.started", details=details, now=now)


def _cell(v) -> str:
    """Text for a CSV cell; a leading =, +, -, @, tab or CR gets a ' so spreadsheets do not run it as a formula."""
    text = "" if v is None else v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def to_csv(rows: list[dict]) -> str:
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\r\n")
    w.writerow(["time", "actor", "action", "target", "ip", "details"])
    for r in rows:
        w.writerow([_cell(r[k]) for k in ("ts", "actor", "action", "target", "ip", "details")])
    return "\ufeff" + out.getvalue()  # BOM: Excel reads UTF-8 correctly


def prune(conn: sqlite3.Connection, cutoff_ts: int) -> int:
    own = not conn.in_transaction
    n = conn.execute("DELETE FROM audit_log WHERE ts < ?", (cutoff_ts,)).rowcount
    if own:
        conn.commit()
    return n
