import json

import pytest
from fastapi.testclient import TestClient

from moni.auth.sessions import COOKIE
from moni.auth.users import Conflict
from moni.manager import alerting, checks, db
from moni.manager.probes import Result
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key

T = 4_000_000_000
P = "/api/v1"


@pytest.fixture
def conn(tmp_path):
    p = tmp_path / "moni.db"
    db.migrate(p)
    c = db.connect(p)
    ServerStore(c, SecretBox(generate_key())).ensure_local("manager")
    yield c
    c.close()


def _http(**over):
    d = {"name": "Website", "kind": "http", "target": "https://www.example.org/health"}
    d.update(over)
    return d


# --- validation -----------------------------------------------------------------------------------------------------

def test_validate_defaults_per_kind():
    v = checks.validate(_http())
    assert v["config"] == {"expected_status": "200-399", "keyword": None, "verify_tls": True, "follow_redirects": True}
    assert (v["interval_seconds"], v["timeout_seconds"], v["server_id"], v["enabled"]) == (60, 10, None, True)
    assert checks.validate({"name": "db", "kind": "tcp", "target": "db.example.org:5432"})["config"] == \
        {"tls": False, "verify_tls": True}
    assert checks.validate({"name": "gw", "kind": "ping", "target": "192.0.2.1"})["config"] == {}
    assert checks.validate({"name": "mx", "kind": "dns", "target": "example.org",
                            "config": {"record_type": "MX"}})["config"] == \
        {"record_type": "MX", "server": None, "expected": None}


@pytest.mark.parametrize("data, text", [
    (_http(kind="smtp"), "Kind must be"),
    (_http(target="ftp://example.org"), "must start with http"),
    (_http(target="https://user:pw@example.org"), "credentials"),
    (_http(config={"expected_status": "abc"}), "Expected status"),
    (_http(config={"keyword": ""}), "Keyword"),
    (_http(config={"tls": True}), "Unknown option tls"),
    (_http(config={"verify_tls": "yes"}), "verify_tls must be"),
    (_http(interval_seconds=10), "Interval"),
    (_http(timeout_seconds=60, interval_seconds=60), "Timeout"),
    (_http(name=""), "Name"),
    ({"name": "x", "kind": "tcp", "target": "example.org"}, "host:port"),
    ({"name": "x", "kind": "ping", "target": "bad host"}, "host name or an IP"),
    ({"name": "x", "kind": "dns", "target": "example.org", "config": {"record_type": "SRV"}}, "Record type"),
    ({"name": "x", "kind": "dns", "target": "example.org", "config": {"server": "dns.example.org"}}, "IP address"),
])
def test_validate_rejects(data, text):
    with pytest.raises(ValueError, match=text):
        checks.validate(data)


def test_store_crud_and_conflict(conn):
    store = checks.CheckStore(conn)
    c = store.create(_http(), T)
    assert c.id and c.last_run is None and c.config["expected_status"] == "200-399"
    with pytest.raises(Conflict):
        store.create(_http(target="https://other.example.org"), T)
    with pytest.raises(ValueError, match="Server does not exist"):
        store.create(_http(name="B", server_id=999), T)
    assert store.delete(c.id) and store.get(c.id) is None


def test_update_resets_result_only_when_probe_changes(conn):
    store = checks.CheckStore(conn)
    c = store.create(_http(), T)
    conn.execute("UPDATE checks SET last_run=?, last_ok=1, last_seconds=0.2 WHERE id=?", (T, c.id))
    conn.commit()
    assert store.update(c.id, {**_http(), "name": "Renamed"}, T + 1).last_run == T
    assert store.update(c.id, {**_http(), "name": "Renamed", "target": "https://www.example.org/"}, T + 2).last_run \
        is None


def test_limit(conn, monkeypatch):
    monkeypatch.setattr(checks, "MAX_CHECKS", 1)
    store = checks.CheckStore(conn)
    store.create(_http(), T)
    with pytest.raises(ValueError, match="At most 1 checks"):
        store.create(_http(name="Two"), T)


# --- running --------------------------------------------------------------------------------------------------------

class FakeProbe:
    def __init__(self, result):
        self.result, self.calls = result, []

    def __call__(self, kind, target, cfg, timeout):
        self.calls.append((kind, target, cfg, timeout))
        return self.result


def _run(checker, now):
    checker.run_once(now)
    checker.wait_idle()
    checker.run_once(now)  # stores what finished


@pytest.fixture
def settings(tmp_path):
    from moni.config import Settings
    return Settings.from_env({"MONI_DATA_DIR": str(tmp_path), "MONI_ROLE": "manager", "MONI_TLS": "on",
                              "MONI_SECRET_KEY": generate_key()})


def test_checker_runs_due_checks_and_stores_series(conn, settings):
    store = checks.CheckStore(conn)
    c = store.create(_http(), T)
    probe = FakeProbe(Result(True, 0.25, None, T + 30 * 86400))
    chk = checks.Checker(settings, probe=probe)
    try:
        _run(chk, T)
        assert len(probe.calls) == 1 and probe.calls[0][0] == "http"
        got = store.get(c.id)
        assert (got.last_run, got.last_ok, got.last_seconds, got.cert_not_after) == (T, True, 0.25, T + 30 * 86400)
        _run(chk, T + 30)  # not due yet
        assert len(probe.calls) == 1
        _run(chk, T + 60)
        assert len(probe.calls) == 2
        names = {r[0] for r in conn.execute("SELECT name FROM series WHERE labels=?",
                                            (json.dumps([["check_id", str(c.id)]], separators=(",", ":")),))}
        assert names == {"moni_check_up", "moni_check_response_seconds", "moni_check_cert_days_left"}
        assert checks.uptime(conn, c.id, T - 1, checks.local_server_id(conn)) == 100.0
    finally:
        chk.stop()


def test_checker_drops_result_of_changed_check(conn, settings):
    store = checks.CheckStore(conn)
    c = store.create(_http(), T)
    import threading
    gate = threading.Event()

    def slow(*_):
        gate.wait(5)
        return Result(False, None, "Timeout")
    chk = checks.Checker(settings, probe=slow)
    try:
        chk.run_once(T)  # the probe is still running
        store.update(c.id, {**_http(), "target": "https://other.example.org"}, T)  # same second as the creation
        gate.set()
        chk.wait_idle()
        chk.run_once(T + 1)
        assert store.get(c.id).last_run is None
    finally:
        chk.stop()


def test_uptime_mixes_tiers(conn):
    local = checks.local_server_id(conn)
    from moni.metrics_model import Sample
    from moni.manager import tsdb
    lab = tuple(checks.series_labels(7).items())
    b = T - T % 3600
    for i, v in enumerate((1, 1, 1, 0)):
        tsdb.write_samples(conn, local, b + i * 60, [Sample("moni_check_up", lab, v)])
    assert checks.uptime(conn, 7, b, local) == 75.0
    tsdb.rollup(conn, b + 120)  # first two minutes rolled up, the rest still raw
    assert checks.uptime(conn, 7, b, local) == 75.0
    assert checks.uptime(conn, 8, b, local) is None


def test_uptime_counts_partial_boundary_hours_from_minutes(conn):
    # a month in Asia/Kathmandu starts at :15 UTC: the run at :20 belongs to it, the one at :05 does not
    local = checks.local_server_id(conn)
    from moni.metrics_model import Sample
    from moni.manager import tsdb
    lab = tuple(checks.series_labels(7).items())
    b = T - T % 3600 - 7200
    tsdb.write_samples(conn, local, b + 300, [Sample("moni_check_up", lab, 0)])
    tsdb.write_samples(conn, local, b + 1200, [Sample("moni_check_up", lab, 1)])
    tsdb.write_samples(conn, local, b + 4200, [Sample("moni_check_up", lab, 1)])  # :10 of the next hour
    tsdb.write_samples(conn, local, b + 4500, [Sample("moni_check_up", lab, 0)])  # after the end
    tsdb.rollup(conn, b + 7200)  # everything rolled up into minutes and hours
    assert checks.uptime(conn, 7, b + 900, local, b + 4500) == 100.0


# --- alerts ---------------------------------------------------------------------------------------------------------

def _result(conn, cid, ok, seconds=0.1, error=None, cert=None, at=T):
    conn.execute("UPDATE checks SET last_run=?, last_ok=?, last_seconds=?, last_error=?, cert_not_after=? WHERE id=?",
                 (at, int(ok), seconds, error, cert, cid))


def _events(conn):
    return [(r["rule_name"], r["event"], json.loads(r["key"])) for r in conn.execute("SELECT * FROM alert_events")]


def test_failed_check_fires_after_duration_on_its_server(conn):
    store = checks.CheckStore(conn)
    c = store.create(_http(), T)
    _result(conn, c.id, False, None, "Timeout")
    alerting.run(conn, T)
    assert _events(conn) == []
    _result(conn, c.id, False, None, "Timeout", at=T + 60)
    alerting.run(conn, T + 60)
    assert _events(conn) == [("Check failed", "firing", {"check": "Website"})]
    sid = conn.execute("SELECT server_id FROM alert_events").fetchone()[0]
    assert sid == checks.local_server_id(conn)
    _result(conn, c.id, True, 0.1, at=T + 120)
    alerting.run(conn, T + 120)
    assert _events(conn)[-1] == ("Check failed", "resolved", {"check": "Website"})


def test_slow_and_certificate_rules(conn):
    c = checks.CheckStore(conn).create(_http(), T)
    _result(conn, c.id, True, 6.0, cert=T + 5 * 86400)
    alerting.run(conn, T)
    assert ("Check certificate expiring", "firing", {"check": "Website"}) in _events(conn)
    alerting.run(conn, T + 300)
    assert ("Check slow", "firing", {"check": "Website"}) in _events(conn)


def test_check_on_unreachable_server_still_evaluated(conn):
    remote = ServerStore(conn, SecretBox(generate_key())).add("web1", "https://web1.example.org", "tok").id
    conn.execute("UPDATE servers SET status='unreachable' WHERE id=?", (remote,))
    c = checks.CheckStore(conn).create(_http(server_id=remote), T)
    _result(conn, c.id, False, None, "Timeout")
    alerting.run(conn, T)
    alerting.run(conn, T + 60)
    rows = conn.execute("SELECT rule_name, server_id FROM alert_events WHERE rule_name='Check failed'").fetchall()
    assert [tuple(r) for r in rows] == [("Check failed", remote)]


def test_disabled_check_resolves(conn):
    store = checks.CheckStore(conn)
    c = store.create(_http(), T)
    _result(conn, c.id, False, None, "Timeout")
    alerting.run(conn, T)
    alerting.run(conn, T + 60)
    store.update(c.id, {**_http(), "enabled": False}, T + 61)
    alerting.run(conn, T + 75)
    assert _events(conn)[-1][1] == "resolved"


# --- API ------------------------------------------------------------------------------------------------------------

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


def test_api_crud_and_roles(admin, viewer, mgr_app):
    r = admin.post(f"{P}/checks", json=_http(config={"keyword": "ok"}))
    assert r.status_code == 201, r.text
    c = r.json()
    assert c["status"] == "pending" and c["uptime_24h"] is None and c["config"]["keyword"] == "ok"
    assert viewer.get(f"{P}/checks").json()[0]["name"] == "Website"
    assert viewer.post(f"{P}/checks", json=_http(name="B")).status_code == 403
    assert admin.post(f"{P}/checks", json=_http()).json()["code"] == "conflict"
    r = admin.patch(f"{P}/checks/{c['id']}", json={"kind": "ping", "target": "192.0.2.1"})
    assert r.status_code == 200 and r.json()["config"] == {}, r.text
    assert admin.patch(f"{P}/checks/{c['id']}", json={}).json()["code"] == "no_fields"
    assert admin.patch(f"{P}/checks/{c['id']}", json={"interval_seconds": 5}).json()["code"] == "invalid_input"
    assert admin.get(f"{P}/checks/999").json()["code"] == "check_not_found"
    assert viewer.get(f"{P}/checks/{c['id']}/history?metric=up").json()["points"] == []
    assert admin.delete(f"{P}/checks/{c['id']}").status_code == 204
    conn = db.connect(mgr_app.state.settings.db_path)
    try:
        rows = conn.execute("SELECT action, details FROM audit_log WHERE action LIKE 'check.%' ORDER BY id").fetchall()
    finally:
        conn.close()
    assert [r[0] for r in rows] == ["check.created", "check.updated", "check.deleted"]
    assert "example.org" not in "".join(r[1] or "" for r in rows)  # the target (URL) only as hidden
    assert json.loads(rows[1][1])["changes"]["target"] == {"hidden": True}


def test_api_history_returns_points(admin, mgr_app):
    c = admin.post(f"{P}/checks", json=_http()).json()
    conn = db.connect(mgr_app.state.settings.db_path)
    try:
        from moni.metrics_model import Sample
        from moni.manager import tsdb
        import time
        now = int(time.time())
        tsdb.write_samples(conn, checks.local_server_id(conn), now - 60,
                           [Sample("moni_check_response_seconds", tuple(checks.series_labels(c["id"]).items()), 0.3)])
        conn.commit()
    finally:
        conn.close()
    r = admin.get(f"{P}/checks/{c['id']}/history")
    assert r.status_code == 200 and r.json()["points"][0][1] == 0.3
    assert admin.get(f"{P}/checks/{c['id']}/history?metric=nope").status_code == 422
