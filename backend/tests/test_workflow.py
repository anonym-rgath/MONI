"""Alert workflow: tags, dependencies, maintenance windows, acknowledging."""
import json
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from moni.auth.sessions import COOKIE
from moni.auth.users import Conflict
from moni.manager import alerting, db, workflow
from moni.manager.alert_rules import RuleStore
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

# Monday 2026-12-14 12:00 UTC
MON_NOON = int(datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc).timestamp())
P = "/api/v1"


@pytest.fixture
def conn(tmp_path):
    p = tmp_path / "moni.db"
    db.migrate(p)
    c = db.connect(p)
    yield c
    c.close()


@pytest.fixture
def servers(conn):
    return ServerStore(conn, SecretBox(generate_key()))


def _snap(conn, servers, sid, cpu, ts):
    snap = {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)),
            "host": {"cpu": {"usage_percent": cpu}, "filesystems": []}, "containers": [], "docker": {"reachable": True}}
    servers.record_success(sid, ts, ts, json.dumps(snap), None)


def _channel(conn):
    return conn.execute("INSERT INTO alert_channels (name, kind, config, min_severity, enabled, created_at) "
                        "VALUES ('hook', 'webhook', '{}', 'warning', 1, 0)").lastrowid


def _events(conn):
    return [(r["event"], r["muted"]) for r in conn.execute("SELECT * FROM alert_events ORDER BY id")]


def _outbox(conn):
    return conn.execute("SELECT COUNT(*) FROM alert_outbox").fetchone()[0]


# --- tags -------------------------------------------------------------------------------------------------------------

def test_tags_are_normalized_and_limited(servers):
    s = servers.add("web1", "https://web1.example.org", "tok").id
    servers.set_grouping(s, [" Prod ", "web", "prod"], set_tags=True, set_parent=False)
    assert servers.get(s).tags == ["prod", "web"]
    for bad in (["a b"], ["x" * 33], [""], [f"t{i}" for i in range(11)], "prod"):
        with pytest.raises(ValueError):
            servers.set_grouping(s, bad, set_tags=True, set_parent=False)


def test_rule_by_tag_only_applies_to_tagged_servers(conn, servers):
    a = servers.add("a", "https://a.example.org", "tok").id
    b = servers.add("b", "https://b.example.org", "tok").id
    servers.set_grouping(a, ["prod"], set_tags=True, set_parent=False)
    conn.execute("UPDATE alert_rules SET enabled=0")
    RuleStore(conn).create({"name": "Prod CPU", "metric": "moni_host_cpu_usage_percent", "op": ">", "critical": 50,
                            "server_tag": "Prod"}, 0)
    with pytest.raises(ValueError, match="not both"):
        RuleStore(conn).create({"name": "x", "metric": "moni_host_cpu_usage_percent", "op": ">", "critical": 50,
                                "server_tag": "prod", "server_id": a}, 0)
    for s in (a, b):
        _snap(conn, servers, s, 90, MON_NOON)
    alerting.run(conn, MON_NOON)
    assert [r[0] for r in conn.execute("SELECT server_id FROM alert_instances")] == [a]
    servers.set_grouping(a, [], set_tags=True, set_parent=False)  # tag removed: instance goes away quietly
    alerting.run(conn, MON_NOON + 15)
    assert conn.execute("SELECT COUNT(*) FROM alert_instances").fetchone()[0] == 0
    assert conn.execute("SELECT reason FROM alert_events ORDER BY id DESC").fetchone()[0] == "tag removed"


# --- dependencies -----------------------------------------------------------------------------------------------------

def test_parent_loops_are_refused(conn, servers):
    a = servers.add("a", "https://a.example.org", "tok").id
    b = servers.add("b", "https://b.example.org", "tok").id
    c = servers.add("c", "https://c.example.org", "tok").id
    servers.set_grouping(b, parent_id=a, set_tags=False, set_parent=True)
    servers.set_grouping(c, parent_id=b, set_tags=False, set_parent=True)
    with pytest.raises(ValueError, match="loop"):
        servers.set_grouping(a, parent_id=c, set_tags=False, set_parent=True)
    with pytest.raises(ValueError, match="itself"):
        servers.set_grouping(a, parent_id=a, set_tags=False, set_parent=True)
    with pytest.raises(ValueError, match="does not exist"):
        servers.set_grouping(a, parent_id=999, set_tags=False, set_parent=True)
    assert servers.get(c).parent_id == b


def test_child_of_down_parent_is_suppressed(conn, servers):
    router = servers.add("router", "https://r.example.org", "tok").id
    nas = servers.add("nas", "https://n.example.org", "tok").id
    servers.set_grouping(nas, parent_id=router, set_tags=False, set_parent=True)
    _channel(conn)
    _snap(conn, servers, router, 10, MON_NOON)
    _snap(conn, servers, nas, 10, MON_NOON)
    alerting.run(conn, MON_NOON)
    for s in (router, nas):
        for _ in range(3):
            servers.record_failure(s, MON_NOON, "Timeout")
    assert workflow.suppression(conn, MON_NOON) == {nas: "dependency"}
    alerting.run(conn, MON_NOON + 15)
    rows = conn.execute("SELECT server_name, event, muted FROM alert_events ORDER BY id").fetchall()
    assert [tuple(r) for r in rows] == [("router", "firing", 0), ("nas", "firing", 1)]
    assert _outbox(conn) == 1  # only the router


# --- maintenance windows ----------------------------------------------------------------------------------------------

def _window(**over):
    d = {"name": "Backups", "weekdays": [0, 2], "start": "11:30", "duration_minutes": 60, "timezone": "UTC"}
    d.update(over)
    return d


def test_window_active_by_weekday_time_zone_and_midnight(conn):
    store = workflow.WindowStore(conn)
    w = store.create(_window(), 0)
    assert w.weekdays == [0, 2] and w.start == "11:30"
    assert w.active(MON_NOON) and not w.active(MON_NOON + 1800) and not w.active(MON_NOON + 86400)  # Tuesday
    berlin = store.create(_window(name="Berlin", start="12:30", timezone="Europe/Berlin"), 0)
    assert berlin.active(MON_NOON - 1800 + 60) and not berlin.active(MON_NOON - 3600)  # 12:30 CET = 11:30 UTC
    night = store.create(_window(name="Night", weekdays=[6], start="23:00", duration_minutes=120), 0)
    assert night.active(MON_NOON - 12 * 3600 - 30 * 60)  # Monday 00:30, started on Sunday
    assert not night.active(MON_NOON - 9 * 3600)
    with pytest.raises(Conflict):
        store.create(_window(), 0)


def test_window_across_daylight_saving_change():
    # Saturday 23:30 for 24 hours in Berlin; the clocks jump forward on Sunday 2027-03-28, so it ends Monday 00:30
    w = workflow.validate_window(_window(weekdays=[5], start="23:30", duration_minutes=1440, timezone="Europe/Berlin"))
    win = workflow.Window(1, w["name"], None, None, w["weekdays"], w["start"], 1440, w["timezone"], True, 0, 0)
    monday_0015 = int(datetime(2027, 3, 28, 22, 15, tzinfo=timezone.utc).timestamp())  # 00:15 CEST
    assert win.active(monday_0015) and not win.active(monday_0015 + 1800)


@pytest.mark.parametrize("over, text", [
    ({"weekdays": []}, "weekday"), ({"weekdays": [7]}, "weekday"), ({"start": "24:00"}, "HH:MM"),
    ({"duration_minutes": 0}, "Duration"), ({"duration_minutes": 1441}, "Duration"),
    ({"timezone": "Mars/Base"}, "time zone"), ({"server_id": 1, "tag": "prod"}, "not both"), ({"name": ""}, "Name"),
])
def test_window_validation(over, text):
    with pytest.raises(ValueError, match=text):
        workflow.validate_window(_window(**over))


def test_window_suppresses_by_tag(conn, servers):
    a = servers.add("a", "https://a.example.org", "tok").id
    b = servers.add("b", "https://b.example.org", "tok").id
    servers.set_grouping(a, ["backup"], set_tags=True, set_parent=False)
    workflow.WindowStore(conn).create(_window(tag="backup"), 0)
    assert workflow.suppression(conn, MON_NOON) == {a: "maintenance"}
    workflow.WindowStore(conn).create(_window(name="All"), 0)
    assert workflow.suppression(conn, MON_NOON) == {a: "maintenance", b: "maintenance"}
    servers.set_muted(b, MON_NOON + 60)
    assert workflow.suppression(conn, MON_NOON)[b] == "muted"


# --- acknowledging ----------------------------------------------------------------------------------------------------

def test_acknowledged_alert_gets_no_reminders_until_it_gets_worse(conn, servers):
    s = servers.add("web1", "https://web1.example.org", "tok").id
    _channel(conn)
    alerting.save_settings(conn, 10)
    conn.execute("UPDATE alert_rules SET enabled=0")
    RuleStore(conn).create({"name": "CPU", "metric": "moni_host_cpu_usage_percent", "op": ">", "warning": 50,
                            "critical": 90}, 0)
    _snap(conn, servers, s, 60, MON_NOON)
    alerting.run(conn, MON_NOON)
    conn.execute("UPDATE alert_instances SET acked_by='admin', acked_at=?", (MON_NOON,))
    alerting.run(conn, MON_NOON + 900)  # would be a reminder
    assert _events(conn) == [("firing", 0)]
    _snap(conn, servers, s, 95, MON_NOON + 960)
    alerting.run(conn, MON_NOON + 960)  # worse: notified, acknowledgement ends
    assert [e for e, _ in _events(conn)] == ["firing", "changed"]
    assert conn.execute("SELECT acked_at FROM alert_instances").fetchone()[0] is None


# --- API --------------------------------------------------------------------------------------------------------------

@pytest.fixture
def admin(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user("admin"))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    return c


@pytest.fixture
def viewer(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    c.cookies.set(COOKIE, login_cookie(make_user("viewer"))[0])
    return c


def _db(mgr_app):
    return db.connect(mgr_app.state.settings.db_path)


def test_api_server_tags_and_parent(admin, viewer, mgr_app):
    c = _db(mgr_app)
    try:
        st = ServerStore(c, mgr_app.state.box)
        a, b = st.add("a", "https://a.example.org", "tok").id, st.add("b", "https://b.example.org", "tok").id
    finally:
        c.close()
    r = admin.patch(f"{P}/servers/{b}", json={"tags": ["Prod"], "parent_id": a})
    assert r.status_code == 200 and (r.json()["tags"], r.json()["parent_id"]) == (["prod"], a)
    assert admin.patch(f"{P}/servers/{a}", json={"parent_id": b}).json()["code"] == "invalid_input"
    assert admin.patch(f"{P}/servers/{a}", json={}).json()["code"] == "no_fields"
    assert viewer.patch(f"{P}/servers/{a}", json={"tags": []}).status_code == 403
    assert admin.patch(f"{P}/servers/{b}", json={"parent_id": None}).json()["parent_id"] is None


def test_api_maintenance_windows(admin, viewer, mgr_app):
    r = admin.post(f"{P}/maintenance-windows", json=_window())
    assert r.status_code == 201, r.text
    w = r.json()
    assert w["weekdays"] == [0, 2] and isinstance(w["active"], bool)
    assert viewer.get(f"{P}/maintenance-windows").json()[0]["name"] == "Backups"
    assert viewer.post(f"{P}/maintenance-windows", json=_window(name="x")).status_code == 403
    assert admin.post(f"{P}/maintenance-windows", json=_window()).json()["code"] == "conflict"
    r = admin.patch(f"{P}/maintenance-windows/{w['id']}", json={"start": "02:00", "duration_minutes": 30})
    assert r.status_code == 200 and r.json()["start"] == "02:00"
    assert admin.patch(f"{P}/maintenance-windows/{w['id']}", json={"start": "2"}).json()["code"] == "invalid_input"
    assert admin.patch(f"{P}/maintenance-windows/999", json={"start": "02:00"}).json()["code"] == \
        "maintenance_window_not_found"
    assert admin.delete(f"{P}/maintenance-windows/{w['id']}").status_code == 204
    c = _db(mgr_app)
    try:
        acts = [r[0] for r in c.execute("SELECT action FROM audit_log WHERE action LIKE 'maintenance.%' ORDER BY id")]
    finally:
        c.close()
    assert acts == ["maintenance.created", "maintenance.updated", "maintenance.deleted"]


def test_api_acknowledge(admin, viewer, mgr_app):
    c = _db(mgr_app)
    try:
        st = ServerStore(c, mgr_app.state.box)
        s = st.add("web1", "https://web1.example.org", "tok").id
        _snap(c, st, s, 95, MON_NOON)
        alerting.run(c, MON_NOON)
        alerting.run(c, MON_NOON + 300)
        c.commit()
    finally:
        c.close()
    alerts = viewer.get(f"{P}/alerts").json()
    a = next(x for x in alerts if x["state"] == "firing")
    assert a["acknowledged"] is None and a["suppressed_by"] is None
    ref = {"rule_id": a["rule"]["id"], "server_id": a["server"]["id"], "key": a["key"]}
    assert viewer.post(f"{P}/alerts/ack", json=ref).status_code == 403
    assert admin.post(f"{P}/alerts/ack", json={**ref, "comment": "x" * 201}).json()["code"] == "invalid_input"
    assert admin.post(f"{P}/alerts/ack", json={**ref, "comment": "looking"}).status_code == 204
    a = next(x for x in viewer.get(f"{P}/alerts").json() if x["key"] == ref["key"] and x["rule"]["id"] == ref["rule_id"])
    assert a["acknowledged"]["comment"] == "looking" and a["acknowledged"]["by"]
    assert admin.post(f"{P}/alerts/unack", json=ref).status_code == 204
    assert admin.post(f"{P}/alerts/ack", json={**ref, "key": '{"x":"y"}'}).json()["code"] == "alert_not_found"
