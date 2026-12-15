"""Audit log (D10). Details never contain secrets (caller's duty)."""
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
    "signin": ("login.%", "logout", "oidc.login", "oidc.failure", "recovery\\_code.used"),
    "users": ("user.%", "password.%", "totp.%", "recovery\\_codes.%", "setup.%"),
    "servers": ("server.%", "agent\\_token.%"),
    "alerting": ("rule.%", "channel.%", "alerting.%"),
    "tokens": ("token.%",),
    "system": ("oidc.config\\_changed", "secret.%"),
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


def prune(conn: sqlite3.Connection, cutoff_ts: int) -> int:
    own = not conn.in_transaction
    n = conn.execute("DELETE FROM audit_log WHERE ts < ?", (cutoff_ts,)).rowcount
    if own:
        conn.commit()
    return n
