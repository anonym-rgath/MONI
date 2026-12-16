"""Alert rules: validation and storage. Evaluation lives in alerting.py."""
import json
import math
import re
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass

from ..auth.users import Conflict
from ..metrics_model import HELP
from .workflow import normalize_tag

# Computed by the manager, not reported by agents (see alerting._derived).
CHECK_METRICS = frozenset({"moni_check_up", "moni_check_response_seconds", "moni_check_cert_days_left"})
DERIVED = frozenset({"moni_server_up", "moni_filesystem_days_until_full", "moni_cert_days_left",
                     "moni_alert_delivery_failures"}) | CHECK_METRICS
KNOWN_METRICS = frozenset(HELP) | DERIVED
_LABEL = re.compile(r"[a-z_]+")
_OPS = (">", ">=", "<", "<=")


@dataclass(frozen=True)
class Rule:
    id: int
    name: str
    metric: str
    func: str
    window_seconds: int | None
    op: str
    warning: float | None
    critical: float | None
    for_seconds: int
    key_labels: tuple[str, ...]
    label_filter: dict[str, str]
    require_prior_ok: bool
    notify_missing: bool
    server_id: int | None
    enabled: bool
    created_at: int
    updated_at: int
    server_tag: str | None = None  # applies only to servers with this tag


def _rule(r: sqlite3.Row) -> Rule:
    return Rule(r["id"], r["name"], r["metric"], r["func"], r["window_seconds"], r["op"], r["warning"], r["critical"],
                r["for_seconds"], tuple(json.loads(r["key_labels"])), json.loads(r["label_filter"]),
                bool(r["require_prior_ok"]), bool(r["notify_missing"]), r["server_id"], bool(r["enabled"]), r["created_at"], r["updated_at"],
                r["server_tag"])


def _int(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def validate(data: dict) -> dict:
    """Checks and normalizes a rule (without id and timestamps). Raises ValueError with a fixed text."""
    name = data.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 64 or any(not c.isprintable() for c in name):
        raise ValueError("Name must be 1 to 64 characters long")
    if data.get("metric") not in KNOWN_METRICS:
        raise ValueError("Unknown metric")
    op = data.get("op")
    if op not in _OPS:
        raise ValueError("Comparison must be >, >=, < or <=")
    func, window = data.get("func", "value"), data.get("window_seconds")
    if func not in ("value", "increase"):
        raise ValueError(f"Unknown function {func}" if isinstance(func, str) and len(func) <= 32 else "Unknown function")
    if func == "increase" and data["metric"] in DERIVED:
        raise ValueError("This metric only supports the current value")
    if (func == "increase") != (window is not None) \
            or (window is not None and not (_int(window) and 60 <= window <= 86400)):
        raise ValueError("Window only with increase (60 to 86400 seconds)")
    warn, crit = data.get("warning"), data.get("critical")
    if warn is None and crit is None:
        raise ValueError("Specify at least one threshold")
    if any(v is not None and not _num(v) for v in (warn, crit)):
        raise ValueError("Thresholds must be finite numbers")
    if warn is not None and crit is not None and not (warn < crit if op in (">", ">=") else warn > crit):
        raise ValueError("Warning threshold must come before the critical threshold")
    for_s = data.get("for_seconds", 0)
    if not _int(for_s) or not 0 <= for_s <= 86400:
        raise ValueError("Duration must be between 0 and 86400 seconds")
    keys, filt = data.get("key_labels", []), data.get("label_filter", {})
    if not isinstance(keys, (list, tuple)) or not isinstance(filt, dict):
        raise ValueError("Labels: at most 5, only [a-z_]+")
    keys = list(dict.fromkeys(keys))
    if len(filt) > 5 or any(isinstance(v, str) and len(v) > 128 for v in filt.values()):
        raise ValueError("Label filter: at most 5 entries, values up to 128 characters")
    if len(keys) > 5 or not all(isinstance(k, str) and _LABEL.fullmatch(k) for k in (*keys, *filt)) \
            or not all(isinstance(v, str) for v in filt.values()):
        raise ValueError("Labels: at most 5, only [a-z_]+")
    sid = data.get("server_id")
    if sid is not None and not _int(sid):
        raise ValueError("Server is invalid")
    tag = data.get("server_tag")
    if tag is not None:
        tag = normalize_tag(tag)
        if sid is not None:
            raise ValueError("Choose a server or a tag, not both")
    return {"name": name.strip(), "metric": data["metric"], "func": func, "window_seconds": window, "op": op,
            "warning": warn, "critical": crit, "for_seconds": for_s, "key_labels": keys, "label_filter": dict(filt),
            "require_prior_ok": bool(data.get("require_prior_ok", False)),
            "notify_missing": bool(data.get("notify_missing", False)), "server_id": sid,
            "server_tag": tag, "enabled": bool(data.get("enabled", True))}


class RuleStore:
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

    def list(self) -> list[Rule]:
        return [_rule(r) for r in self._conn.execute("SELECT * FROM alert_rules ORDER BY id")]

    def get(self, rule_id: int) -> Rule | None:
        r = self._conn.execute("SELECT * FROM alert_rules WHERE id=?", (rule_id,)).fetchone()
        return _rule(r) if r else None

    def _check_server(self, sid) -> None:
        if sid is not None and not self._conn.execute("SELECT 1 FROM servers WHERE id=?", (sid,)).fetchone():
            raise ValueError("Server does not exist")

    @staticmethod
    def _values(v: dict) -> tuple:
        return (v["name"], v["metric"], v["func"], v["window_seconds"], v["op"], v["warning"], v["critical"],
                v["for_seconds"], json.dumps(v["key_labels"]), json.dumps(v["label_filter"], sort_keys=True),
                int(v["require_prior_ok"]), int(v["notify_missing"]), v["server_id"], int(v["enabled"]), v["server_tag"])

    _COLS = ("name=?, metric=?, func=?, window_seconds=?, op=?, warning=?, critical=?, for_seconds=?, key_labels=?, "
             "label_filter=?, require_prior_ok=?, notify_missing=?, server_id=?, enabled=?, server_tag=?")

    def create(self, data: dict, now: int) -> Rule:
        v = validate(data)
        dup = False
        try:
            with self.transaction():
                self._check_server(v["server_id"])
                cur = self._conn.execute(
                    "INSERT INTO alert_rules (name, metric, func, window_seconds, op, warning, critical, for_seconds, "
                    "key_labels, label_filter, require_prior_ok, notify_missing, server_id, enabled, server_tag, created_at, "
                    "updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (*self._values(v), now, now))
        except sqlite3.IntegrityError as e:
            if "UNIQUE" not in str(e):
                raise
            dup = True
        if dup:
            raise Conflict("Rule name is already taken")
        return self.get(cur.lastrowid)

    def update(self, rule_id: int, data: dict, now: int) -> Rule | None:
        v = validate(data)
        dup = False
        try:
            with self.transaction():
                self._check_server(v["server_id"])
                cur = self._conn.execute(f"UPDATE alert_rules SET {self._COLS}, updated_at=? WHERE id=?",
                                         (*self._values(v), now, rule_id))
        except sqlite3.IntegrityError as e:
            if "UNIQUE" not in str(e):
                raise
            dup = True
        if dup:
            raise Conflict("Rule name is already taken")
        return self.get(rule_id) if cur.rowcount else None

    def delete(self, rule_id: int) -> bool:
        with self.transaction():
            return self._conn.execute("DELETE FROM alert_rules WHERE id=?", (rule_id,)).rowcount > 0
