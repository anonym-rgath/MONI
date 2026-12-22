"""Configuration as a file: export and import of rules, checks, maintenance windows, channels and server grouping.

The file names servers by their name, never by ID, so it can move between managers. Secrets of channels (webhook
URLs, tokens, passwords, HMAC keys) are never exported. An import only creates and changes, it never deletes; it runs
in one transaction and changes nothing if any entry is invalid.
"""
import json
import sqlite3

from moni import __version__
from moni.auth.users import Conflict
from moni.manager import alerting
from moni.manager.alert_channels import ChannelStore
from moni.manager.alert_rules import RuleStore
from moni.manager.alert_rules import validate as validate_rule
from moni.manager.checks import CheckStore
from moni.manager.checks import validate as validate_check
from moni.manager.servers import ServerStore
from moni.manager.workflow import WindowStore, normalize_tags, validate_window
from moni.secretbox import SecretBox
from moni.timeutil import iso, utcnow

FORMAT = "moni-config"
VERSION = 1
MAX_ENTRIES = 500  # per section
SECTIONS = ("servers", "rules", "checks", "maintenance_windows", "channels")

_RULE = ("name", "metric", "func", "window_seconds", "op", "warning", "critical", "for_seconds", "key_labels",
         "label_filter", "require_prior_ok", "notify_missing", "server_tag", "enabled")
_CHECK = ("name", "kind", "target", "config", "interval_seconds", "timeout_seconds", "enabled")
_WINDOW = ("name", "tag", "weekdays", "start", "duration_minutes", "timezone", "enabled")
_SECRETLESS = ("email",)  # channel kinds that work without a secret, so an import can create them


class ConfigFileError(ValueError):
    """The file as a whole is unusable (wrong format or version); the text is shown as is."""


def _names(conn: sqlite3.Connection) -> dict[int, str]:
    return {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM servers")}


def export(conn: sqlite3.Connection, box: SecretBox) -> dict:
    names = _names(conn)
    by = lambda sid: names.get(sid) if sid is not None else None  # noqa: E731
    rules = [{**{k: getattr(r, k) for k in _RULE}, "key_labels": list(r.key_labels), "server": by(r.server_id)}
             for r in RuleStore(conn).list()]
    checks = [{**{k: getattr(c, k) for k in _CHECK}, "server": by(c.server_id)} for c in CheckStore(conn).list()]
    windows = [{**{k: getattr(w, k) for k in _WINDOW}, "server": by(w.server_id)} for w in WindowStore(conn).list()]
    channels = [{"name": c.name, "kind": c.kind, "min_severity": c.min_severity, "enabled": c.enabled, **c.config}
                for c in ChannelStore(conn, box).list()]
    servers = [{"name": r["name"], "tags": normalize_tags(_json(r["tags"])), "parent": by(r["parent_id"])}
               for r in conn.execute("SELECT name, tags, parent_id FROM servers ORDER BY name")]
    return {"format": FORMAT, "version": VERSION, "manager_version": __version__, "exported_at": iso(utcnow()),
            "settings": alerting.settings(conn), "servers": servers, "rules": rules, "checks": checks,
            "maintenance_windows": windows, "channels": channels}


def _json(raw):
    return json.loads(raw) if raw else []


class _Plan:
    def __init__(self):
        self.entries: list[dict] = []

    def add(self, section: str, name, action: str, reason: str | None = None) -> None:
        e = {"section": section, "name": name if isinstance(name, str) else None, "action": action}
        if reason:
            e["reason"] = reason
        self.entries.append(e)

    @property
    def errors(self) -> int:
        return sum(e["action"] == "error" for e in self.entries)

    def summary(self) -> dict:
        out = {a: 0 for a in ("create", "update", "unchanged", "skip", "error")}
        for e in self.entries:
            out[e["action"]] += 1
        return out


def _server_id(ids: dict[str, int], name) -> int | None:
    if name is None:
        return None
    if not isinstance(name, str) or name not in ids:
        raise ValueError("Server does not exist on this manager")
    return ids[name]


def _section(doc: dict, key: str) -> list:
    items = doc.get(key, [])
    if not isinstance(items, list) or len(items) > MAX_ENTRIES or not all(isinstance(i, dict) for i in items):
        raise ConfigFileError(f"{key} must be a list of at most {MAX_ENTRIES} objects")
    return items


def import_config(conn: sqlite3.Connection, box: SecretBox, doc, now: int, apply: bool) -> dict:
    """Plans (apply False) or applies the import. Returns {"applied", "summary", "entries"}."""
    if not isinstance(doc, dict) or doc.get("format") != FORMAT:
        raise ConfigFileError("Not a moni configuration file (format must be moni-config)")
    if doc.get("version") != VERSION:
        raise ConfigFileError(f"Configuration version {doc.get('version')!r} is not supported (expected {VERSION})")
    sections = {k: _section(doc, k) for k in SECTIONS}
    settings = doc.get("settings")
    if settings is not None and not isinstance(settings, dict):
        raise ConfigFileError("settings must be an object")
    plan = _Plan()
    conn.execute("BEGIN IMMEDIATE")
    try:
        ids = {n: i for i, n in _names(conn).items()}
        _servers(conn, ids, sections["servers"], plan)
        _rules(conn, ids, sections["rules"], now, plan)
        _checks(conn, ids, sections["checks"], now, plan)
        _windows(conn, ids, sections["maintenance_windows"], now, plan)
        _channels(conn, box, sections["channels"], now, plan)
        if settings is not None:
            _settings(conn, settings, plan)
        applied = apply and plan.errors == 0
        if applied:
            conn.commit()
        else:
            conn.rollback()
    except BaseException:
        conn.rollback()
        raise
    return {"applied": applied, "summary": plan.summary(), "entries": plan.entries}


def _guard(plan: _Plan, section: str, name, fn) -> None:
    """Runs one entry; a ValueError or Conflict becomes an error line instead of stopping the import."""
    try:
        action = fn()
    except (ValueError, Conflict) as e:
        plan.add(section, name, "error", str(e))
    else:
        if isinstance(action, tuple):
            plan.add(section, name, *action)
        else:
            plan.add(section, name, action)


def _servers(conn, ids, items, plan) -> None:
    store = ServerStore(conn, None)  # grouping only: no credentials are read
    # Dependencies are checked against the final graph: first lift the old parents of every server in the file that
    # gets a different one, then set the new ones (a -> b and b -> none must not fail on the old b -> a).
    for item in items:
        name = item.get("name")
        if name in ids and isinstance(item.get("parent"), (str, type(None))):
            new = ids.get(item.get("parent")) if item.get("parent") is not None else None
            conn.execute("UPDATE servers SET parent_id=NULL WHERE id=? AND parent_id IS NOT ?", (ids[name], new))
    for item in items:
        name = item.get("name")

        def one(item=item, name=name):
            if name not in ids:
                return "skip", "Server not on this manager; add its agent first"
            tags = normalize_tags(item.get("tags", []))
            parent = _server_id(ids, item.get("parent"))
            row = conn.execute("SELECT tags, parent_id FROM servers WHERE id=?", (ids[name],)).fetchone()
            if normalize_tags(_json(row["tags"])) == tags and row["parent_id"] == parent:
                return "unchanged"
            store.set_grouping(ids[name], tags, parent, set_tags=True, set_parent=True)
            return "update"
        _guard(plan, "servers", name, one)


def _upsert(plan, section, items, existing: dict, validate, current, create, update, prepare) -> None:
    """existing: name -> object; prepare(item) -> data for the store (server name resolved)."""
    seen = set()
    for item in items:
        name = item.get("name")

        def one(item=item, name=name):
            if name in seen:
                raise ValueError("Name appears twice in the file")
            seen.add(name)
            data = prepare(item)
            v = validate(data)
            old = existing.get(v["name"])
            if old is None:
                create(data)
                return "create"
            if current(old) == {k: v[k] for k in current(old)}:
                return "unchanged"
            update(old, data)
            return "update"
        _guard(plan, section, name, one)


def _rules(conn, ids, items, now, plan) -> None:
    store = RuleStore(conn)
    existing = {r.name: r for r in store.list()}

    def prepare(item):
        data = {k: item[k] for k in _RULE if k in item}
        data["server_id"] = _server_id(ids, item.get("server"))
        return data

    def current(r):
        return {**{k: getattr(r, k) for k in _RULE}, "key_labels": list(r.key_labels), "server_id": r.server_id}
    _upsert(plan, "rules", items, existing, validate_rule, current,
            lambda d: store.create(d, now), lambda old, d: store.update(old.id, d, now), prepare)


def _checks(conn, ids, items, now, plan) -> None:
    store = CheckStore(conn)
    existing = {c.name: c for c in store.list()}

    def prepare(item):
        data = {k: item[k] for k in _CHECK if k in item}
        data["server_id"] = _server_id(ids, item.get("server"))
        return data

    def current(c):
        return {**{k: getattr(c, k) for k in _CHECK}, "server_id": c.server_id}
    _upsert(plan, "checks", items, existing, validate_check, current,
            lambda d: store.create(d, now), lambda old, d: store.update(old.id, d, now), prepare)


def _windows(conn, ids, items, now, plan) -> None:
    store = WindowStore(conn)
    existing = {w.name: w for w in store.list()}

    def prepare(item):
        data = {k: item[k] for k in _WINDOW if k in item}
        data["server_id"] = _server_id(ids, item.get("server"))
        return data

    def current(w):
        return {**{k: getattr(w, k) for k in _WINDOW}, "server_id": w.server_id}
    _upsert(plan, "maintenance_windows", items, existing, validate_window, current,
            lambda d: store.create(d, now), lambda old, d: store.update(old.id, d, now), prepare)


_CHANNEL_SECRETS = ("url", "hmac_secret", "password", "token", "topic", "user_key")


def _channels(conn, box, items, now, plan) -> None:
    store = ChannelStore(conn, box)
    existing = {c.name: c for c in store.list()}
    seen = set()
    for item in items:
        name = item.get("name")

        def one(item=item, name=name):
            if name in seen:
                raise ValueError("Name appears twice in the file")
            seen.add(name)
            if any(k in item for k in _CHANNEL_SECRETS):
                raise ValueError("Secrets do not belong in the file; enter them in the interface")
            old = existing.get(name)
            if old is None:
                if item.get("kind") not in _SECRETLESS:
                    return "skip", "Needs its secret (URL, token or topic); add the channel in the interface"
                store.create(dict(item), now)
                return "create"
            if item.get("kind", old.kind) != old.kind:
                raise ValueError("Channel kind cannot be changed")
            cur = {"name": old.name, "kind": old.kind, "min_severity": old.min_severity, "enabled": old.enabled,
                   **old.config}
            if all(cur.get(k) == v for k, v in item.items()):
                return "unchanged"
            store.update(old.id, dict(item))
            return "update"
        _guard(plan, "channels", name, one)


def _settings(conn, settings: dict, plan) -> None:
    def one():
        cur = alerting.settings(conn)
        want = {k: settings[k] for k in ("remind_minutes", "flap_firings") if k in settings}
        if all(cur[k] == v for k, v in want.items()):
            return "unchanged"
        alerting.save_settings(conn, want.get("remind_minutes", cur["remind_minutes"]), want.get("flap_firings"))
        return "update"
    _guard(plan, "settings", "alerting", one)
