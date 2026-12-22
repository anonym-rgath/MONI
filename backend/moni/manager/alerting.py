"""Alert evaluation per poller cycle: determine values, apply the state machine, write history and outbox.

run, drop_rule and prune open no transaction and never commit: the caller holds BEGIN IMMEDIATE.
No network; the notifier takes over delivery from alert_outbox.
"""
import json
import logging
import sqlite3
from contextlib import contextmanager
from dataclasses import replace

from ..metrics_model import Sample, flatten
from .alert_eval import Instance, Transition, evaluate, increase, instance_key, values_for
from . import checks, insights, workflow
from .alert_rules import CHECK_METRICS, DERIVED, Rule, RuleStore

log = logging.getLogger("moni.manager.alerting")
_RANK = {"warning": 0, "critical": 1}
_REMIND_DEFAULT = 240
_REMIND_MAX = 10080
_FLAP_DEFAULT = 3  # firings within FLAP_WINDOW that make an alert flapping; 0 turns the detection off
_FLAP_MAX = 20
FLAP_WINDOW = 3600
EVENTS_KEEP = 365 * 86400
OUTBOX_KEEP = 30 * 86400
DELIVERY_WINDOW = 86400


@contextmanager
def _tx(conn: sqlite3.Connection):
    """Commits only if the transaction was started here; otherwise the caller decides (P2-R1)."""
    if conn.in_transaction:
        yield
        return
    conn.execute("BEGIN IMMEDIATE")
    with conn:
        yield


def _int(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _flap_ok(v) -> bool:
    return _int(v) and (v == 0 or 2 <= v <= _FLAP_MAX)


def settings(conn: sqlite3.Connection) -> dict:
    r = conn.execute("SELECT value FROM meta WHERE key='alerting'").fetchone()
    try:
        stored = json.loads(r[0]) if r else {}
        m = stored.get("remind_minutes", _REMIND_DEFAULT)
        f = stored.get("flap_firings", _FLAP_DEFAULT)
        if not (_int(m) and 0 <= m <= _REMIND_MAX and _flap_ok(f)):
            raise ValueError
    except (ValueError, AttributeError):  # only reachable by hand in the DB: do not stop the evaluation
        log.warning("meta.alerting is invalid, defaults are used")
        m, f = _REMIND_DEFAULT, _FLAP_DEFAULT
    return {"remind_minutes": m, "flap_firings": f}


def save_settings(conn: sqlite3.Connection, remind_minutes, flap_firings=None) -> dict:
    """flap_firings None keeps the stored value (older clients send only remind_minutes)."""
    if not (_int(remind_minutes) and 0 <= remind_minutes <= _REMIND_MAX):
        raise ValueError("Reminder must be between 0 and 10080 minutes")
    if flap_firings is None:
        flap_firings = settings(conn)["flap_firings"]
    if not _flap_ok(flap_firings):
        raise ValueError("Flapping must be 0 (off) or 2 to 20 firings per hour")
    value = {"remind_minutes": remind_minutes, "flap_firings": flap_firings}
    with _tx(conn):
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('alerting', ?)", (json.dumps(value),))
    return value


def _event(conn, now: int, rule_id, rule_name, server_id, server_name, key, event, severity, value, threshold,
           reason, muted: bool) -> int:
    return conn.execute(
        "INSERT INTO alert_events (ts, rule_id, rule_name, server_id, server_name, key, event, severity, value, "
        "threshold, reason, muted) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (now, rule_id, rule_name, server_id, server_name, key, event, severity, value, threshold, reason,
         int(muted))).lastrowid


def _queue(conn, event_id: int, severity: str, channels, now: int, prior=frozenset()) -> None:
    for c in channels:  # D9, plus channels that already got this incident (P5-R18)
        if c["id"] in prior or _RANK[severity] >= _RANK[c["min_severity"]]:
            conn.execute("INSERT INTO alert_outbox (event_id, channel_id, status, attempts, next_try, created_at) "
                         "VALUES (?, ?, 'pending', 0, ?, ?)", (event_id, c["id"], now, now))


def _muted(muted_until, now: int) -> bool:
    return muted_until is not None and muted_until > now


def _instance(r: sqlite3.Row) -> Instance:
    return Instance(r["key"], r["state"], r["severity"], r["value"], r["pending_since"], r["fired_at"],
                    r["last_notified"], bool(r["seen_ok"]))


_INSTANCES = ("SELECT i.*, r.name AS rule_name, s.name AS server_name, s.muted_until, s.enabled AS server_enabled "
              "FROM alert_instances i "
              "JOIN alert_rules r ON r.id = i.rule_id JOIN servers s ON s.id = i.server_id")


def _drop(conn, r: sqlite3.Row, reason: str, now: int) -> int:
    """Remove an instance without notification (D11); firing leaves a resolved in the history."""
    conn.execute("DELETE FROM alert_instances WHERE rule_id=? AND server_id=? AND key=?",
                 (r["rule_id"], r["server_id"], r["key"]))
    if r["state"] != "firing":
        return 0
    _event(conn, now, r["rule_id"], r["rule_name"], r["server_id"], r["server_name"], r["key"], "resolved",
           r["severity"], r["value"], None, reason, _muted(r["muted_until"], now))
    return 1


def drop_rule(conn: sqlite3.Connection, rule_id: int, now: int, reason: str = "rule deleted") -> int:
    """Call before RuleStore.delete or before a change relevant to evaluation (P5-R17) in the same transaction:
    otherwise the FK cascade deletes without history."""
    rows = conn.execute(_INSTANCES + " WHERE i.rule_id=?", (rule_id,)).fetchall()
    return sum(_drop(conn, r, reason, now) for r in rows)


def _increase(conn, rule: Rule, server_id: int, now: int) -> dict[str, float]:
    out: dict[str, float] = {}
    for sid, labels in conn.execute("SELECT id, labels FROM series WHERE server_id=? AND name=?",
                                    (server_id, rule.metric)).fetchall():
        lab = dict(json.loads(labels))
        if any(lab.get(k) != v for k, v in rule.label_filter.items()):
            continue
        pts = conn.execute("SELECT ts, value FROM samples_raw WHERE series_id=? AND ts BETWEEN ? AND ? ORDER BY ts",
                           (sid, now - rule.window_seconds, now)).fetchall()
        if pts:  # without points in the window the series drops out (D10)
            k = instance_key(lab, rule.key_labels)
            out[k] = out.get(k, 0.0) + increase([tuple(p) for p in pts])
    return out


def _failures(conn, now: int) -> list[Sample]:
    """Deliveries given up in the last day, per enabled channel (0 included, so a fixed channel resolves normally).
    Items failed only because the channel was disabled do not count."""
    return [Sample("moni_alert_delivery_failures", (("channel", r[0]),), r[1]) for r in conn.execute(
        "SELECT c.name, (SELECT COUNT(*) FROM alert_outbox o WHERE o.channel_id=c.id AND o.status='failed' "
        "AND o.created_at >= ? AND COALESCE(o.last_error, '') != 'Channel disabled') "
        "FROM alert_channels c WHERE c.enabled=1 ORDER BY c.id", (now - DELIVERY_WINDOW,))]


def _present(metric: str, snap: list[Sample]) -> bool:
    """Whether a vanished key of this metric means something is really gone. Containers: only if the Docker API
    answered (an empty list on a host whose last container was removed is a valid answer)."""
    if metric.startswith("moni_container_"):
        return any(s.name == "moni_docker_up" and s.value == 1 for s in snap)
    return any(s.name == metric for s in snap)


def _snapshot(srv: sqlite3.Row, cache: dict) -> list[Sample]:
    if srv["id"] not in cache:  # parse once per server, not per rule
        cache[srv["id"]] = flatten(json.loads(srv["last_snapshot"]))
    return cache[srv["id"]]


def _derived(conn, rule: Rule, srv: sqlite3.Row, now: int, cache: dict, certs: dict[str, int]) -> list[Sample] | None:
    """Metrics the manager computes itself; None means frozen. Certificates and deliveries are evaluated whatever
    the server status: an expired certificate is exactly what makes a server unreachable."""
    if rule.metric == "moni_server_up":
        if srv["status"] == "unknown":
            return None
        return [Sample("moni_server_up", (), 1 if srv["status"] == "ok" else 0)]
    if rule.metric == "moni_cert_days_left":
        ends = dict(certs) if srv["is_local"] else {}
        if srv["cert_not_after"] is not None:
            ends["agent"] = srv["cert_not_after"]
        return [Sample(rule.metric, (("cert", k),), round((v - now) / 86400, 1)) for k, v in sorted(ends.items())]
    if rule.metric in CHECK_METRICS:  # the manager runs the checks, whatever the state of the server they belong to
        if "checks" not in cache:
            cache["checks"] = checks.samples(conn, now)
        return cache["checks"].get(srv["id"], [])
    if rule.metric == "moni_alert_delivery_failures":
        if not srv["is_local"]:  # manager-wide, shown on the manager's own server
            return []
        if "failures" not in cache:
            cache["failures"] = _failures(conn, now)
        return cache["failures"]
    # moni_filesystem_days_until_full: from the stored history, so only while the server delivers data
    if srv["status"] != "ok":
        return None
    if srv["last_snapshot"] is None:
        return None
    if ("forecast", srv["id"]) not in cache:
        cache[("forecast", srv["id"])] = [
            Sample(rule.metric, tuple((k, str(v)) for k, v in f["labels"].items()), f["days_until_full"])
            for f in insights.forecast(conn, srv["id"], now, snapshot=_snapshot(srv, cache))
            if f["days_until_full"] is not None]
    return cache[("forecast", srv["id"])]


def _values(conn, rule: Rule, srv: sqlite3.Row, now: int, cache: dict,
            certs: dict[str, int]) -> tuple[dict[str, float] | None, bool]:
    """D2; None means frozen. The flag says whether the metric is reported at all (for notify_missing)."""
    if rule.metric in DERIVED:
        samples = _derived(conn, rule, srv, now, cache, certs)
        return (None if samples is None else values_for(rule, samples)), True
    if srv["status"] != "ok" or srv["last_snapshot"] is None:
        return None, False
    if rule.func == "increase":
        values = _increase(conn, rule, srv["id"], now)
        return values, _present(rule.metric, _snapshot(srv, cache)) if rule.metric.startswith("moni_container_") \
            else bool(values)
    snap = _snapshot(srv, cache)
    return values_for(rule, snap), _present(rule.metric, snap)


def _flap_start(conn, rule: Rule, srv: sqlite3.Row, t: Transition, now: int, limit: int) -> bool:
    """True if this firing is the limit-th within FLAP_WINDOW: the alert flaps from now on."""
    if limit == 0:
        return False
    before = conn.execute("SELECT COUNT(*) FROM alert_events WHERE ts >= ? AND rule_id=? AND server_id=? AND key=? "
                          "AND event='firing'", (now - FLAP_WINDOW, rule.id, srv["id"], t.key)).fetchone()[0]
    return before + 1 >= limit


def _apply(conn, rule: Rule, srv: sqlite3.Row, old: Instance | None, t: Transition, now: int, muted: bool,
           channels, acked: bool = False, flapping: dict | None = None, flap_limit: int = 0) -> int:
    """flapping: the open flapping alerts by (rule, server, key), updated in place when one starts."""
    inst, event = t.instance, t.event
    ref = (rule.id, srv["id"], t.key)
    flapping = {} if flapping is None else flapping
    if (muted or acked) and event == "reminder":  # P5-R2: discarded while muted; acknowledged: no more reminders
        event = None
    if not muted and not acked and ref not in flapping and event in (None, "changed") and inst is not None \
            and inst.state == "firing" and inst.last_notified is None:
        event = "firing"  # D5: catch up after the mute (also instead of a changed that would never be reported)
    started = event == "firing" and ref not in flapping and _flap_start(conn, rule, srv, t, now, flap_limit)
    quiet = ref in flapping or started  # changes while flapping go to the history only
    n = 0
    if event is not None:
        eid = _event(conn, now, rule.id, rule.name, srv["id"], srv["name"], t.key, event, t.severity, t.value,
                     t.threshold, t.reason or ("flapping" if quiet and event != "reminder" else None), muted)
        n = 1
        if started:
            conn.execute("INSERT INTO alert_flapping (rule_id, server_id, key, since, severity) VALUES (?,?,?,?,?)",
                         (*ref, now, t.severity))
            flapping[ref] = t.severity
            fid = _event(conn, now, rule.id, rule.name, srv["id"], srv["name"], t.key, "flapping", t.severity,
                         t.value, t.threshold, "started", muted)
            n += 1
            if not muted:
                _queue(conn, fid, t.severity, channels, now)
        if quiet and event != "reminder":
            pass  # a firing stays "not notified" (last_notified None): D5 reports it once the flapping ends
        elif not muted and (event in ("firing", "reminder", "missing")
                          or (old is not None and old.last_notified is not None)):
            prior = frozenset()
            if event in ("changed", "resolved", "missing") and old.fired_at is not None:
                prior = frozenset(x[0] for x in conn.execute(
                    "SELECT DISTINCT o.channel_id FROM alert_outbox o JOIN alert_events e ON e.id=o.event_id "
                    "WHERE e.rule_id=? AND e.server_id=? AND e.key=? AND e.id >= "
                    "(SELECT MAX(id) FROM alert_events WHERE rule_id=? AND server_id=? AND key=? AND event='firing' "
                    "AND id<?)",  # the anchor is the event ID: robust against clocks jumping backwards
                    (rule.id, srv["id"], t.key, rule.id, srv["id"], t.key, eid)))
            _queue(conn, eid, t.severity, channels, now, prior)
            if inst is not None and inst.state == "firing":
                inst = replace(inst, last_notified=now)
    if inst is None:
        if old is not None:
            conn.execute("DELETE FROM alert_instances WHERE rule_id=? AND server_id=? AND key=?",
                         (rule.id, srv["id"], t.key))
    elif inst != old:  # an upsert, so the acknowledgement columns survive
        conn.execute("INSERT INTO alert_instances (rule_id, server_id, key, state, severity, value, pending_since, "
                     "fired_at, last_notified, seen_ok) VALUES (?,?,?,?,?,?,?,?,?,?) "
                     "ON CONFLICT (rule_id, server_id, key) DO UPDATE SET state=excluded.state, "
                     "severity=excluded.severity, value=excluded.value, pending_since=excluded.pending_since, "
                     "fired_at=excluded.fired_at, last_notified=excluded.last_notified, seen_ok=excluded.seen_ok",
                     (rule.id, srv["id"], t.key, inst.state, inst.severity, inst.value, inst.pending_since,
                      inst.fired_at, inst.last_notified, int(inst.seen_ok)))
    if acked and inst is not None and (inst.state != "firing" or (
            old is not None and old.severity == "warning" and inst.severity == "critical")):
        # an acknowledgement covers one incident at one severity: it ends when the alert clears or gets worse
        conn.execute("UPDATE alert_instances SET acked_by=NULL, acked_at=NULL, ack_comment=NULL "
                     "WHERE rule_id=? AND server_id=? AND key=?", (rule.id, srv["id"], t.key))
    return n


def _flap_end(conn, now: int, channels, quiet: dict) -> int:
    """Ends flapping without a firing or resolve for FLAP_WINDOW. If the alert is open then, the next cycle reports it
    (D5, it was never notified); otherwise a message says the flapping stopped."""
    n = 0
    for r in conn.execute(
            "SELECT f.*, r.name AS rule_name, s.name AS server_name, i.state, i.value, "
            "(SELECT MAX(ts) FROM alert_events e WHERE e.ts >= f.since AND e.rule_id=f.rule_id AND "
            "e.server_id=f.server_id AND e.key=f.key AND e.event IN ('firing','resolved','missing')) AS last "
            "FROM alert_flapping f JOIN alert_rules r ON r.id=f.rule_id JOIN servers s ON s.id=f.server_id "
            "LEFT JOIN alert_instances i ON i.rule_id=f.rule_id AND i.server_id=f.server_id AND i.key=f.key").fetchall():
        if now - max(r["since"], r["last"] or 0) < FLAP_WINDOW:
            continue
        conn.execute("DELETE FROM alert_flapping WHERE rule_id=? AND server_id=? AND key=?",
                     (r["rule_id"], r["server_id"], r["key"]))
        if r["state"] == "firing":
            continue
        muted = r["server_id"] in quiet
        eid = _event(conn, now, r["rule_id"], r["rule_name"], r["server_id"], r["server_name"], r["key"], "flapping",
                     r["severity"], r["value"], None, "stopped", muted)
        n += 1
        if not muted:
            _queue(conn, eid, r["severity"], channels, now)
    return n


def run(conn: sqlite3.Connection, now: int, certs: dict[str, int] | None = None) -> int:
    """Evaluates all active rules; returns the number of new events.

    certs: expiry (Unix seconds) of the manager's own certificates by name, shown on the local server."""
    conf = settings(conn)
    remind = conf["remind_minutes"] * 60
    rules = RuleStore(conn).list()
    by_id = {r.id: r for r in rules}
    srvs = conn.execute("SELECT id, name, status, last_snapshot, muted_until, is_local, cert_not_after, tags "
                        "FROM servers WHERE enabled=1 ORDER BY id").fetchall()
    tags = {s["id"]: workflow.server_tags(s["tags"]) for s in srvs}
    quiet = workflow.suppression(conn, now)
    channels = conn.execute("SELECT id, min_severity FROM alert_channels WHERE enabled=1 ORDER BY id").fetchall()
    if conf["flap_firings"] == 0:  # switched off: nothing stays held back; an open alert is caught up (D5)
        conn.execute("DELETE FROM alert_flapping")
    flapping = {(r[0], r[1], r[2]): r[3] for r in
                conn.execute("SELECT rule_id, server_id, key, severity FROM alert_flapping")}
    n, snaps = 0, {}
    current: dict[tuple[int, int], dict[str, Instance]] = {}
    acked: set[tuple[int, int, str]] = set()
    for r in conn.execute(_INSTANCES).fetchall():  # D11
        rule = by_id[r["rule_id"]]
        enabled = rule.enabled and r["server_enabled"]
        changed = rule.server_id not in (None, r["server_id"])  # rule changes are resolved by the PATCH (P5-R17)
        untagged = enabled and rule.server_tag is not None and rule.server_tag not in tags.get(r["server_id"], [])
        if not enabled or changed or untagged:
            n += _drop(conn, r, "disabled" if not enabled else "tag removed" if untagged else "rule changed", now)
            continue
        current.setdefault((r["rule_id"], r["server_id"]), {})[r["key"]] = _instance(r)
        if r["acked_at"] is not None:
            acked.add((r["rule_id"], r["server_id"], r["key"]))
    for rule in rules:
        if not rule.enabled:
            continue
        for srv in srvs:
            if rule.server_id not in (None, srv["id"]):
                continue
            if rule.server_tag is not None and rule.server_tag not in tags[srv["id"]]:
                continue
            cur = current.get((rule.id, srv["id"]), {})
            muted = srv["id"] in quiet
            values, present = _values(conn, rule, srv, now, snaps, certs or {})
            for t in evaluate(rule, values, cur, now, remind, present):
                n += _apply(conn, rule, srv, cur.get(t.key), t, now, muted, channels,
                            (rule.id, srv["id"], t.key) in acked, flapping, conf["flap_firings"])
    return n + _flap_end(conn, now, channels, quiet)


def prune(conn: sqlite3.Connection, now: int) -> None:
    conn.execute("DELETE FROM alert_events WHERE ts < ?", (now - EVENTS_KEEP,))
    conn.execute("DELETE FROM alert_outbox WHERE created_at < ?", (now - OUTBOX_KEEP,))
