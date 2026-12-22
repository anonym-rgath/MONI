import json
from datetime import datetime, timezone

import pytest

from moni.manager import alerting, db
from moni.manager.alert_rules import RuleStore
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

T = 4_000_000_000


@pytest.fixture
def db_(tmp_path):
    p = tmp_path / "moni.db"
    db.migrate(p)
    c = db.connect(p)
    yield c
    c.close()


@pytest.fixture
def servers(db_):
    return ServerStore(db_, SecretBox(generate_key()))


@pytest.fixture
def server(servers):
    return servers.add("web1", "https://web1.example.org", "tok").id


def add_channel(conn, name="hook", min_severity="warning", enabled=True) -> int:
    return conn.execute("INSERT INTO alert_channels (name, kind, config, min_severity, enabled, created_at) "
                        "VALUES (?, 'webhook', '{}', ?, ?, 0)", (name, min_severity, int(enabled))).lastrowid


@pytest.fixture
def channel(db_):
    return add_channel(db_)


def set_snapshot(conn, servers, sid, cpu=10.0, filesystems=(), ts=T):
    snap = {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)),
            "host": {"cpu": {"usage_percent": cpu},
                     "filesystems": [{"mountpoint": m, "device": "sda", "fstype": "ext4", "usage_percent": u}
                                     for m, u in filesystems]},
            "containers": [], "docker": {"reachable": True}}
    servers.record_success(sid, ts, ts, json.dumps(snap), None)


def events(conn):
    return [dict(r) for r in conn.execute("SELECT * FROM alert_events ORDER BY id")]


def outbox(conn):
    return [dict(r) for r in conn.execute("SELECT * FROM alert_outbox ORDER BY id")]


def instances(conn):
    return [dict(r) for r in conn.execute("SELECT * FROM alert_instances ORDER BY rule_id, key")]


def rule_id(conn, name):
    return conn.execute("SELECT id FROM alert_rules WHERE name=?", (name,)).fetchone()[0]


def test_cpu_alert_fires_after_duration_and_creates_outbox(db_, servers, server, channel):
    set_snapshot(db_, servers, server, cpu=90)
    assert alerting.run(db_, T) == 0 and alerting.run(db_, T + 299) == 0
    assert outbox(db_) == []
    assert alerting.run(db_, T + 300) == 1
    ev = events(db_)[-1]
    assert (ev["event"], ev["severity"], ev["rule_name"]) == ("firing", "critical", "CPU usage")
    assert (ev["server_name"], ev["server_id"], ev["value"], ev["threshold"], ev["muted"], ev["ts"], ev["key"]) == \
        ("web1", server, 90, 85, 0, T + 300, "{}")
    ob = outbox(db_)
    assert [o["channel_id"] for o in ob] == [channel]
    assert (ob[0]["event_id"], ob[0]["status"], ob[0]["attempts"], ob[0]["next_try"], ob[0]["created_at"]) == \
        (ev["id"], "pending", 0, T + 300, T + 300)
    inst = instances(db_)[0]
    assert (inst["state"], inst["fired_at"], inst["last_notified"]) == ("firing", T + 300, T + 300)
    assert alerting.run(db_, T + 315) == 0 and len(outbox(db_)) == 1


def test_unreachable_server_fires_server_rule_and_freezes_others(db_, servers, server, channel):
    assert alerting.run(db_, T) == 0  # status unknown: moni_server_up frozen too
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    servers.record_failure(server, T + 10, "Agent rejects the token", fatal=True)
    alerting.run(db_, T + 300)
    ev = events(db_)
    assert [(e["rule_name"], e["event"], e["severity"], e["value"]) for e in ev] == \
        [("Server unreachable", "firing", "critical", 0)]
    cpu = [i for i in instances(db_) if i["rule_id"] == rule_id(db_, "CPU usage")]
    assert cpu[0]["state"] == "pending" and cpu[0]["pending_since"] == T
    set_snapshot(db_, servers, server, cpu=90, ts=T + 400)
    alerting.run(db_, T + 400)
    assert [(e["rule_name"], e["event"]) for e in events(db_)[1:]] == \
        [("Server unreachable", "resolved"), ("CPU usage", "firing")]
    assert len(outbox(db_)) == 3


def test_disk_per_mountpoint_instances(db_, servers, server, channel):
    set_snapshot(db_, servers, server, filesystems=[("/", 90), ("/data", 80), ("/boot", 10)])
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    fired = {e["key"]: e["severity"] for e in events(db_) if e["event"] == "firing"}
    assert fired == {'{"mountpoint":"/"}': "critical", '{"mountpoint":"/data"}': "warning"}
    set_snapshot(db_, servers, server, filesystems=[("/", 90), ("/boot", 10)], ts=T + 315)  # /data unmounted
    alerting.run(db_, T + 315)
    ev = events(db_)[-1]
    # the seed rule reports a vanished file system once as missing (instead of a silent "entfallen")
    assert (ev["event"], ev["key"], ev["reason"], ev["severity"]) == ("missing", '{"mountpoint":"/data"}', None,
                                                                      "warning")
    assert outbox(db_)[-1]["event_id"] == ev["id"]
    assert [i["key"] for i in instances(db_) if i["rule_id"] == 4] == ['{"mountpoint":"/"}', '{"mountpoint":"/boot"}']


def _series(conn, sid, name, points, metric="moni_container_restarts"):
    sid_ = conn.execute("INSERT INTO series (server_id, name, labels) VALUES (?, ?, ?)",
                        (sid, metric, json.dumps([["name", name]], separators=(",", ":")))).lastrowid
    conn.executemany("INSERT INTO samples_raw VALUES (?, ?, ?)", [(sid_, ts, v) for ts, v in points])


def test_restart_loop_from_raw_points_and_reset_safe(db_, servers, server, channel):
    set_snapshot(db_, servers, server)
    now = T + 1000
    # before the window 0 -> 5 does not count; reset 6 -> 0 counts +0; so in the window 1 + 0 + 1 = 2
    _series(db_, server, "web", [(now - 700, 0), (now - 500, 5), (now - 400, 6), (now - 300, 0), (now - 200, 1)])
    alerting.run(db_, now)
    assert events(db_) == []
    db_.execute("INSERT INTO samples_raw SELECT id, ?, 2 FROM series WHERE name='moni_container_restarts'", (now + 10,))
    alerting.run(db_, now + 10)
    ev = events(db_)
    assert [(e["event"], e["key"], e["value"], e["severity"]) for e in ev] == \
        [("firing", '{"name":"web"}', 3, "critical")]


def test_increase_sums_series_per_key(db_, servers, server, channel):
    set_snapshot(db_, servers, server)
    RuleStore(db_).create({"name": "Restarts total", "metric": "moni_container_restarts", "func": "increase",
                           "window_seconds": 600, "op": ">=", "critical": 4}, now=T)
    _series(db_, server, "web", [(T + 100, 0), (T + 200, 2)])
    _series(db_, server, "db", [(T + 100, 1), (T + 200, 3)])
    alerting.run(db_, T + 300)
    assert [(e["rule_name"], e["value"]) for e in events(db_)] == [("Restarts total", 4)]


def test_netzwerkfehler_regel_feuert_nach_zuwachs(db_, servers, server, channel):
    set_snapshot(db_, servers, server)
    now = T + 1000

    def lauf(punkte, iface):
        db_.execute("DELETE FROM series WHERE name='moni_network_receive_errors'")
        db_.execute("DELETE FROM alert_instances"); db_.execute("DELETE FROM alert_events")
        sid_ = db_.execute("INSERT INTO series (server_id, name, labels) VALUES (?, 'moni_network_receive_errors', ?)",
                           (server, json.dumps([["interface", iface]], separators=(",", ":")))).lastrowid
        db_.executemany("INSERT INTO samples_raw VALUES (?, ?, ?)", [(sid_, now - 250 + i * 100, v) for i, v in enumerate(punkte)])
        alerting.run(db_, now)
        return [(e["rule_name"], e["key"], e["value"], e["severity"]) for e in events(db_)]

    assert lauf([0, 15], "eth0") == [("Network errors (receive)", '{"interface":"eth0"}', 15, "warning")]
    assert lauf([0, 150], "eth0") == [("Network errors (receive)", '{"interface":"eth0"}', 150, "critical")]
    # counter reset: not negative, the new value counts as an increase (12 >= 10)
    assert lauf([100, 12], "eth0") == [("Network errors (receive)", '{"interface":"eth0"}', 12, "warning")]


def test_muted_server_records_but_does_not_queue_then_notifies_once_after(db_, servers, server, channel):
    assert servers.set_muted(server, T + 1000) and servers.get(server).muted_until == T + 1000
    assert not servers.set_muted(9999, T)
    alerting.save_settings(db_, 10)
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    alerting.run(db_, T + 900)  # would be a reminder, but never notified and muted
    assert [(e["event"], e["muted"]) for e in events(db_)] == [("firing", 1)]
    assert outbox(db_) == [] and instances(db_)[0]["last_notified"] is None
    alerting.run(db_, T + 1000)  # mute expired: exactly one firing (D5)
    alerting.run(db_, T + 1015)
    ev = events(db_)
    assert [(e["event"], e["muted"], e["severity"], e["threshold"]) for e in ev] == \
        [("firing", 1, "critical", 85), ("firing", 0, "critical", 85)]
    assert [o["event_id"] for o in outbox(db_)] == [ev[1]["id"]]
    assert instances(db_)[0]["last_notified"] == T + 1000


def test_resolved_during_mute_is_not_queued(db_, servers, server, channel):
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    assert len(outbox(db_)) == 1
    servers.set_muted(server, T + 1000)
    set_snapshot(db_, servers, server, cpu=10, ts=T + 400)
    alerting.run(db_, T + 400)
    servers.set_muted(server, None)
    alerting.run(db_, T + 415)
    assert [(e["event"], e["muted"]) for e in events(db_)] == [("firing", 0), ("resolved", 1)]
    assert len(outbox(db_)) == 1 and instances(db_) == []


def test_reminder_during_mute_is_dropped(db_, servers, server, channel):
    alerting.save_settings(db_, 10)
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    servers.set_muted(server, T + 1000)
    alerting.run(db_, T + 900)  # reminder due, but muted: no history, last_notified stays
    assert [e["event"] for e in events(db_)] == ["firing"] and instances(db_)[0]["last_notified"] == T + 300
    alerting.run(db_, T + 1000)
    assert [(e["event"], e["muted"]) for e in events(db_)] == [("firing", 0), ("reminder", 0)]
    assert len(outbox(db_)) == 2 and instances(db_)[0]["last_notified"] == T + 1000


def test_resolved_of_never_notified_firing_is_not_queued(db_, servers, server, channel):
    servers.set_muted(server, T + 400)
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    set_snapshot(db_, servers, server, cpu=10, ts=T + 400)
    alerting.run(db_, T + 400)  # mute over, resolved in the same run
    assert [(e["event"], e["muted"]) for e in events(db_)] == [("firing", 1), ("resolved", 0)]
    assert outbox(db_) == []


def test_changed_right_after_mute_sends_one_firing(db_, servers, server, channel):
    servers.set_muted(server, T + 400)
    set_snapshot(db_, servers, server, cpu=80)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    set_snapshot(db_, servers, server, cpu=90, ts=T + 400)
    alerting.run(db_, T + 400)
    ev = events(db_)
    assert [(e["event"], e["severity"], e["muted"]) for e in ev] == [("firing", "warning", 1), ("firing", "critical", 0)]
    assert [o["event_id"] for o in outbox(db_)] == [ev[1]["id"]]


def test_reminder_after_remind_minutes_only(db_, servers, server, channel):
    assert alerting.settings(db_) == {"remind_minutes": 240, "flap_firings": 3}
    want = {"remind_minutes": 10, "flap_firings": 3}
    assert alerting.save_settings(db_, 10) == want and alerting.settings(db_) == want
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    alerting.run(db_, T + 899)
    assert len(outbox(db_)) == 1
    alerting.run(db_, T + 900)
    alerting.run(db_, T + 915)
    assert [e["event"] for e in events(db_)] == ["firing", "reminder"] and len(outbox(db_)) == 2
    alerting.save_settings(db_, 0)
    alerting.run(db_, T + 9000)
    assert len(events(db_)) == 2


@pytest.mark.parametrize("bad", [-1, 10081, True, "5", 1.5, None])
def test_settings_validation(db_, bad):
    with pytest.raises(ValueError, match="Reminder must be between 0 and 10080 minutes"):
        alerting.save_settings(db_, bad)


def test_save_settings_commits_only_own_transaction(db_):
    alerting.save_settings(db_, 5)
    assert not db_.in_transaction
    db_.execute("BEGIN IMMEDIATE")
    alerting.save_settings(db_, 7)
    assert db_.in_transaction
    db_.rollback()
    assert alerting.settings(db_) == {"remind_minutes": 5, "flap_firings": 3}


def test_min_severity_routing(db_, servers, server, channel):
    crit = add_channel(db_, "crit", "critical")
    add_channel(db_, "aus", "warning", enabled=False)
    set_snapshot(db_, servers, server, cpu=80)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    assert [o["channel_id"] for o in outbox(db_)] == [channel]  # channel critical gets no warning
    set_snapshot(db_, servers, server, cpu=90, ts=T + 315)
    alerting.run(db_, T + 315)
    assert events(db_)[-1]["event"] == "changed"
    assert [o["channel_id"] for o in outbox(db_)[1:]] == [channel, crit]
    set_snapshot(db_, servers, server, cpu=10, ts=T + 330)
    alerting.run(db_, T + 330)
    ev = events(db_)[-1]
    assert (ev["event"], ev["severity"]) == ("resolved", "critical")
    assert [o["channel_id"] for o in outbox(db_)[3:]] == [channel, crit]


def test_critical_channel_gets_deescalation_and_resolved(db_, servers, server, channel):  # P5-R18
    crit = add_channel(db_, "crit", "critical")
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    late = add_channel(db_, "late", "critical")  # created after firing: nothing for the warning level
    set_snapshot(db_, servers, server, cpu=80, ts=T + 315)
    alerting.run(db_, T + 315)
    set_snapshot(db_, servers, server, cpu=10, ts=T + 330)
    alerting.run(db_, T + 330)
    sent = {e["id"]: [o["channel_id"] for o in outbox(db_) if o["event_id"] == e["id"]] for e in events(db_)}
    assert [(e["event"], e["severity"], sent[e["id"]]) for e in events(db_)] == [
        ("firing", "critical", [channel, crit]), ("changed", "warning", [channel, crit]),
        ("resolved", "warning", [channel, crit])]
    assert late not in {o["channel_id"] for o in outbox(db_)}


def test_steady_state_many_filesystems_writes_nothing(db_, servers, server, channel):  # Review Focus 2
    fs = [(f"/m{i}", 90) for i in range(8)]
    set_snapshot(db_, servers, server, filesystems=fs)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    disk = rule_id(db_, "File system full")
    n_events, n_outbox = len(events(db_)), len(outbox(db_))
    assert n_events == 8 and n_outbox == 8
    for i in range(1, 21):
        set_snapshot(db_, servers, server, filesystems=fs, ts=T + 300 + 15 * i)
        assert alerting.run(db_, T + 300 + 15 * i) == 0
    assert (len(events(db_)), len(outbox(db_))) == (n_events, n_outbox)
    assert len([i for i in instances(db_) if i["rule_id"] == disk and i["state"] == "firing"]) == 8


def _fire_cpu(db_, servers, server):
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    assert len(outbox(db_)) == 1


def test_rule_change_resolves_silently(db_, servers, server, channel):  # P5-R17: the PATCH resolves, not run
    _fire_cpu(db_, servers, server)
    store = RuleStore(db_)
    r = store.get(rule_id(db_, "CPU usage"))
    store.update(r.id, {"name": r.name, "metric": r.metric, "op": ">", "warning": 75, "critical": 85,
                        "for_seconds": 300}, now=T + 400)
    alerting.run(db_, T + 315)  # now before updated_at (race with poll_once): no resolving, no re-firing
    alerting.run(db_, T + 330)
    assert len(events(db_)) == 1 and len(outbox(db_)) == 1
    assert alerting.drop_rule(db_, r.id, T + 400, reason="rule changed") == 1
    store.update(r.id, {"name": r.name, "metric": r.metric, "op": ">", "warning": 70, "critical": 95,
                        "for_seconds": 300}, now=T + 400)
    alerting.run(db_, T + 500)
    ev = events(db_)[-1]
    assert (ev["event"], ev["reason"], ev["severity"], ev["muted"]) == ("resolved", "rule changed", "critical", 0)
    assert len(outbox(db_)) == 1
    inst = instances(db_)
    assert len(inst) == 1 and (inst[0]["state"], inst[0]["pending_since"]) == ("pending", T + 500)
    assert (ev["ts"], ev["rule_name"]) == (T + 400, "CPU usage")
    store.update(r.id, {"name": r.name, "metric": r.metric, "op": ">", "warning": 70, "critical": 95,
                        "for_seconds": 300, "enabled": False}, now=T + 600)
    alerting.run(db_, T + 600)
    assert instances(db_) == [] and len(events(db_)) == 2  # pending: removed without an event


def test_rule_disabled_resolves_silently(db_, servers, server, channel):
    _fire_cpu(db_, servers, server)
    db_.execute("UPDATE alert_rules SET enabled=0 WHERE name='CPU usage'")  # without updated_at: reason disabled
    alerting.run(db_, T + 315)
    assert (events(db_)[-1]["event"], events(db_)[-1]["reason"]) == ("resolved", "disabled")
    assert len(outbox(db_)) == 1 and instances(db_) == []


def test_disabled_server_resolves_silently(db_, servers, server, channel):
    _fire_cpu(db_, servers, server)
    servers.set_enabled(server, False)
    alerting.run(db_, T + 315)
    ev = events(db_)[-1]
    assert (ev["event"], ev["reason"], ev["server_name"]) == ("resolved", "disabled", "web1")
    assert len(outbox(db_)) == 1 and instances(db_) == []
    alerting.run(db_, T + 330)
    assert len(events(db_)) == 2


def test_drop_rule_resolves_silently_before_delete(db_, servers, server, channel):
    _fire_cpu(db_, servers, server)
    rid = rule_id(db_, "CPU usage")
    assert alerting.drop_rule(db_, rid, T + 400) == 1
    assert RuleStore(db_).delete(rid)
    ev = events(db_)[-1]
    assert (ev["event"], ev["reason"], ev["rule_id"], ev["rule_name"], ev["ts"]) == \
        ("resolved", "rule deleted", rid, "CPU usage", T + 400)
    assert len(outbox(db_)) == 1 and instances(db_) == []
    assert alerting.drop_rule(db_, rid, T + 500) == 0


def test_run_does_not_commit(db_, servers, server):
    set_snapshot(db_, servers, server, cpu=90)
    db_.execute("BEGIN IMMEDIATE")
    alerting.run(db_, T)
    assert db_.in_transaction
    db_.rollback()
    assert instances(db_) == []


def test_prune_retention(db_, servers, server, channel):
    old, recent = T - 366 * 86400, T - 364 * 86400
    ids = [db_.execute("INSERT INTO alert_events (ts, rule_name, server_name, key, event) VALUES (?, 'r', 's', '{}', "
                       "'firing')", (ts,)).lastrowid for ts in (old, recent, T)]
    for eid, created in ((ids[1], T - 31 * 86400), (ids[2], T - 29 * 86400)):
        db_.execute("INSERT INTO alert_outbox (event_id, channel_id, next_try, created_at) VALUES (?, ?, 0, ?)",
                    (eid, channel, created))
    alerting.prune(db_, T)
    assert [e["ts"] for e in events(db_)] == [recent, T]
    assert [o["event_id"] for o in outbox(db_)] == [ids[2]]


def test_previous_channels_anchor_event_id(db_, servers, server, channel):
    # the clock went back: an earlier incident has a larger ts but a smaller event ID
    other = add_channel(db_, "other", "critical")
    cpu = rule_id(db_, "CPU usage")
    for ev, ts in (("firing", T + 5000), ("resolved", T + 5100)):
        eid = alerting._event(db_, ts, cpu, "CPU usage", server, "web1", "{}", ev, "critical", 90, 85, None, False)
        db_.execute("INSERT INTO alert_outbox (event_id, channel_id, status, attempts, next_try, created_at) "
                    "VALUES (?, ?, 'sent', 1, 0, 0)", (eid, other))
    set_snapshot(db_, servers, server, cpu=80)
    alerting.run(db_, T)
    alerting.run(db_, T + 300)
    set_snapshot(db_, servers, server, cpu=10, ts=T + 315)
    alerting.run(db_, T + 315)
    res = events(db_)[-1]
    assert res["event"] == "resolved"
    assert [o["channel_id"] for o in outbox(db_) if o["event_id"] == res["id"]] == [channel]


def test_snapshot_parsed_once_per_server(db_, servers, server, channel, monkeypatch):
    set_snapshot(db_, servers, server, cpu=90)
    snap = db_.execute("SELECT last_snapshot FROM servers").fetchone()[0]
    real, calls = json.loads, []
    monkeypatch.setattr(alerting.json, "loads", lambda s, *a, **k: (calls.append(s), real(s, *a, **k))[1])
    alerting.run(db_, T)
    assert len([c for c in calls if c == snap]) == 1  # all seed rules, one server


def test_broken_meta_alerting_skips_not_stops(db_, servers, server, channel, caplog):
    for bad in ("no json", "[1]", '{"remind_minutes": "x"}', '{"flap_firings": 1}'):
        db_.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('alerting', ?)", (bad,))
        caplog.clear()
        assert alerting.settings(db_) == {"remind_minutes": 240, "flap_firings": 3}
        assert "meta.alerting" in caplog.text
    set_snapshot(db_, servers, server, cpu=90)
    alerting.run(db_, T)
    assert alerting.run(db_, T + 300) == 1  # rules run with defaults


def _rule_id(conn, name):
    return conn.execute("SELECT id FROM alert_rules WHERE name=?", (name,)).fetchone()[0]


def _fired(conn, rule):
    return [(e["key"], e["severity"]) for e in events(conn) if e["event"] == "firing" and e["rule_name"] == rule]


def test_server_restarted_fires_on_low_uptime(db_, servers, server, channel):
    snap = {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(T, timezone.utc)),
            "host": {"uptime_seconds": 120}}
    servers.record_success(server, T, T, json.dumps(snap), None)
    alerting.run(db_, T)
    assert _fired(db_, "Server restarted") == [("{}", "warning")]


def test_agent_certificate_expiry_fires_even_when_unreachable(db_, servers, channel):
    sid = servers.add_mtls("web2", "https://web2.example.org", T + 10 * 86400).id
    servers.record_failure(sid, T, "down", fatal=True)
    alerting.run(db_, T)
    assert _fired(db_, "Certificate expiring") == [('{"cert":"agent"}', "warning")]
    inst = [i for i in instances(db_) if i["rule_id"] == _rule_id(db_, "Certificate expiring")]
    assert inst[0]["value"] == 10.0


def test_manager_certificates_shown_on_local_server(db_, servers, channel):
    local = servers.ensure_local("manager").id
    alerting.run(db_, T, {"manager_https": T + 5 * 86400, "manager_ca": T + 3000 * 86400})
    assert _fired(db_, "Certificate expiring") == [('{"cert":"manager_https"}', "critical")]
    assert {e["server_id"] for e in events(db_)} == {local}


def _failed(conn, channel, now, error="Delivery failed"):
    eid = conn.execute("INSERT INTO alert_events (ts, rule_name, server_name, key, event) VALUES (?, 'r', 's', '{}', "
                       "'firing')", (now,)).lastrowid
    conn.execute("INSERT INTO alert_outbox (event_id, channel_id, status, attempts, next_try, last_error, created_at) "
                 "VALUES (?, ?, 'failed', 5, ?, ?, ?)", (eid, channel, now, error, now))


def test_failed_delivery_fires_on_local_server_and_resolves_after_a_day(db_, servers, channel):
    servers.ensure_local("manager")
    other = add_channel(db_, "mail")
    _failed(db_, channel, T - 100)
    _failed(db_, other, T - 100, error="Channel disabled")  # turned off on purpose: not a delivery problem
    alerting.run(db_, T)
    assert _fired(db_, "Alert delivery failed") == [('{"channel":"hook"}', "warning")]
    alerting.run(db_, T - 100 + alerting.DELIVERY_WINDOW + 1)
    assert [e["event"] for e in events(db_) if e["rule_name"] == "Alert delivery failed"][-1] == "resolved"


def test_disk_full_soon_from_forecast(db_, servers, server, channel):
    snap = {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(T, timezone.utc)),
            "host": {"filesystems": [{"mountpoint": "/", "device": "sda", "fstype": "ext4", "total_bytes": 1000,
                                      "used_bytes": 900, "usage_percent": 90}]}}
    servers.record_success(server, T, T, json.dumps(snap), None)
    labels = json.dumps([["mountpoint", "/"], ["device", "sda"], ["fstype", "ext4"]], separators=(",", ":"))
    for name in ("moni_filesystem_used_bytes", "moni_filesystem_size_bytes"):
        db_.execute("INSERT INTO series (server_id, name, labels) VALUES (?, ?, ?)", (server, name, labels))
    used = db_.execute("SELECT id FROM series WHERE name='moni_filesystem_used_bytes'").fetchone()[0]
    size = db_.execute("SELECT id FROM series WHERE name='moni_filesystem_size_bytes'").fetchone()[0]
    for h in range(72):  # 72 hours, +1 byte per hour: 100 bytes left = about 4 days
        ts = T - (71 - h) * 3600
        db_.execute("INSERT INTO samples_raw VALUES (?, ?, ?)", (used, ts, 829 + h))
        db_.execute("INSERT INTO samples_1h (series_id, ts, avg, min, max, count) VALUES (?, ?, ?, ?, ?, 60)",
                    (used, ts, 829 + h, 829 + h, 829 + h))
    db_.execute("INSERT INTO samples_raw VALUES (?, ?, 1000)", (size, T))
    alerting.run(db_, T)
    assert _fired(db_, "Disk full soon") == [('{"mountpoint":"/"}', "warning")]


def _containers(servers, sid, ts, names, docker=True):
    snap = {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)), "host": {},
            "containers": [{"name": n, "status": "running"} for n in names], "docker": {"reachable": docker}}
    servers.record_success(sid, ts, ts, json.dumps(snap), None)


def test_removed_container_reported_once_after_duration(db_, servers, server, channel):
    _containers(servers, server, T, ["db", "web"])
    alerting.run(db_, T)
    _containers(servers, server, T + 15, ["db"])
    alerting.run(db_, T + 15)
    _containers(servers, server, T + 60, ["db"])
    assert alerting.run(db_, T + 60) == 0  # still within the rule's minute
    _containers(servers, server, T + 75, ["db"])
    alerting.run(db_, T + 75)
    ev = [e for e in events(db_) if e["event"] == "missing"]
    assert [(e["rule_name"], e["key"], e["severity"]) for e in ev] == [("Container stopped", '{"name":"web"}', "warning")]
    assert outbox(db_)[-1]["event_id"] == ev[0]["id"]
    _containers(servers, server, T + 90, ["db"])
    assert alerting.run(db_, T + 90) == 0  # once only


def test_no_missing_when_docker_reports_nothing(db_, servers, server, channel):
    _containers(servers, server, T, ["db"])
    alerting.run(db_, T)
    for ts in (T + 100, T + 200):
        _containers(servers, server, ts, [], docker=False)
        alerting.run(db_, ts)
    assert not [e for e in events(db_) if e["event"] == "missing"]


def test_last_container_removed_is_reported(db_, servers, server, channel):
    _containers(servers, server, T, ["web"])
    alerting.run(db_, T)
    for ts in (T + 15, T + 75):
        _containers(servers, server, ts, [])  # Docker answers with an empty list
        alerting.run(db_, ts)
    assert [(e["event"], e["key"]) for e in events(db_) if e["event"] == "missing"] == [("missing", '{"name":"web"}')]


# --- flapping ----------------------------------------------------------------------------------------------------------

def _flap(db_, servers, server, start, times):
    """CPU fires (critical after the 5-minute duration) and resolves `times` times, 10 minutes per round."""
    t = start
    for _ in range(times):
        set_snapshot(db_, servers, server, cpu=90, ts=t)
        alerting.run(db_, t)
        alerting.run(db_, t + 300)
        set_snapshot(db_, servers, server, cpu=10, ts=t + 360)
        alerting.run(db_, t + 360)
        t += 600
    return t


def _sent(conn):
    return [(e["event"], e["reason"]) for e in conn.execute(
        "SELECT e.* FROM alert_outbox o JOIN alert_events e ON e.id=o.event_id ORDER BY o.id")]


def test_third_firing_within_an_hour_reports_flapping_once(db_, servers, server, channel):
    t = _flap(db_, servers, server, T, 5)
    assert _sent(db_) == [("firing", None), ("resolved", None), ("firing", None), ("resolved", None),
                          ("flapping", "started")]
    hist = [(e["event"], e["reason"]) for e in events(db_)]
    assert hist.count(("firing", "flapping")) == 3 and hist.count(("resolved", "flapping")) == 3
    assert [tuple(r) for r in db_.execute("SELECT severity, since FROM alert_flapping")] == [("critical", T + 1500)]
    alerts = [dict(r) for r in db_.execute("SELECT * FROM alert_flapping")]
    assert len(alerts) == 1
    # calm for an hour while OK: one message that the flapping stopped
    alerting.run(db_, t - 240 + alerting.FLAP_WINDOW - 1)
    assert db_.execute("SELECT COUNT(*) FROM alert_flapping").fetchone()[0] == 1
    alerting.run(db_, t - 240 + alerting.FLAP_WINDOW)
    assert _sent(db_)[-1] == ("flapping", "stopped")
    assert db_.execute("SELECT COUNT(*) FROM alert_flapping").fetchone()[0] == 0


def test_flapping_that_ends_while_firing_reports_the_alert_once(db_, servers, server, channel):
    t = _flap(db_, servers, server, T, 3)
    set_snapshot(db_, servers, server, cpu=90, ts=t)
    alerting.run(db_, t)
    alerting.run(db_, t + 300)  # fires again, still flapping: history only
    assert _sent(db_)[-1] == ("flapping", "started")
    alerting.run(db_, t + 300 + alerting.FLAP_WINDOW)  # flapping ends, the alert is open
    assert db_.execute("SELECT COUNT(*) FROM alert_flapping").fetchone()[0] == 0
    alerting.run(db_, t + 360 + alerting.FLAP_WINDOW)
    assert _sent(db_)[-1] == ("firing", None)  # caught up like after a mute (D5), no "stopped"
    assert ("flapping", "stopped") not in _sent(db_)


def test_flapping_off_sends_every_change(db_, servers, server, channel):
    alerting.save_settings(db_, 240, 0)
    _flap(db_, servers, server, T, 4)
    assert [e for e, _ in _sent(db_)] == ["firing", "resolved"] * 4
    assert db_.execute("SELECT COUNT(*) FROM alert_flapping").fetchone()[0] == 0


def test_firings_further_apart_than_the_window_are_no_flapping(db_, servers, server, channel):
    t = T
    for _ in range(4):
        _flap(db_, servers, server, t, 1)
        t += alerting.FLAP_WINDOW
    assert ("flapping", "started") not in _sent(db_)


def test_open_alert_shows_flapping_since(db_, servers, server, channel):
    t = _flap(db_, servers, server, T, 2)
    set_snapshot(db_, servers, server, cpu=90, ts=t)
    alerting.run(db_, t)
    alerting.run(db_, t + 300)
    row = db_.execute("SELECT f.since FROM alert_instances i JOIN alert_flapping f USING (rule_id, server_id, key)").fetchone()
    assert row[0] == t + 300


@pytest.mark.parametrize("bad", [1, 21, -1, True, "3", 2.5])
def test_flapping_setting_validation(db_, bad):
    with pytest.raises(ValueError, match="Flapping must be 0"):
        alerting.save_settings(db_, 240, bad)


def test_save_settings_without_flapping_keeps_it(db_):
    alerting.save_settings(db_, 240, 5)
    assert alerting.save_settings(db_, 60) == {"remind_minutes": 60, "flap_firings": 5}


def test_switching_flapping_off_releases_held_alerts(db_, servers, server, channel):
    t = _flap(db_, servers, server, T, 3)
    set_snapshot(db_, servers, server, cpu=90, ts=t)
    alerting.run(db_, t)
    alerting.run(db_, t + 300)  # fires while flapping: held back
    alerting.save_settings(db_, 240, 0)
    alerting.run(db_, t + 310)
    assert db_.execute("SELECT COUNT(*) FROM alert_flapping").fetchone()[0] == 0
    assert _sent(db_)[-1] == ("firing", None)
