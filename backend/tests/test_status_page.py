from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from moni.auth.sessions import COOKIE
from moni.manager import checks, db, status_page, tsdb
from moni.manager.servers import ServerStore
from moni.metrics_model import Sample
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

DAY = 86400
NOW = 1_796_083_200 + 12 * 3600  # 2026-12-01T12:00:00Z
TODAY = NOW - NOW % DAY
P = "/api/v1"


def snap(ts):
    return {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)),
            "host": {"cpu": {"usage_percent": 5.0}}}


@pytest.fixture
def conn(tmp_path):
    db.migrate(tmp_path / "moni.db")
    c = db.connect(tmp_path / "moni.db")
    ServerStore(c, SecretBox(generate_key())).ensure_local("manager")
    yield c
    c.close()


def _server(conn, name, created, status="ok"):
    s = ServerStore(conn, SecretBox(generate_key())).add(name, f"https://{name}.example.org", "tok")
    conn.execute("UPDATE servers SET created_at=?, status=? WHERE id=?", (created, status, s.id))
    return s.id


def _check(conn, name, ok):
    c = checks.CheckStore(conn).create({"name": name, "kind": "tcp", "target": "db.example.org:5432"}, NOW - 40 * DAY)
    if ok is not None:
        conn.execute("UPDATE checks SET last_run=?, last_ok=? WHERE id=?", (NOW, int(ok), c.id))
    return c.id


def test_settings_default_validate_and_save(conn):
    assert status_page.settings(conn) == {"public": False, "title": "Status", "servers": [], "checks": []}
    sid = _server(conn, "alpha", 0)
    cid = _check(conn, "Database", True)
    out = status_page.save_settings(conn, {"public": True, "title": " Our services ", "servers": [sid, sid],
                                           "checks": [cid]})
    assert out == {"public": True, "title": "Our services", "servers": [sid], "checks": [cid]}
    assert status_page.settings(conn) == out
    for bad, msg in (({"public": "yes"}, "public"), ({"title": ""}, "Title"), ({"title": "a\nb"}, "Title"),
                     ({"title": "x" * 81}, "Title"), ({"servers": [0]}, "positive"), ({"servers": [999]}, "Server 999"),
                     ({"checks": [999]}, "Check 999"), ({"checks": "1"}, "list")):
        with pytest.raises(ValueError, match=msg):
            status_page.save_settings(conn, {"public": True, "title": "Status", "servers": [], "checks": []} | bad)


def test_broken_settings_in_db_keep_the_page_private(conn):
    conn.execute("INSERT INTO meta (key, value) VALUES ('status_page', '{\"public\": \"yes\"}')")
    assert status_page.settings(conn)["public"] is False


def test_server_days_and_uptime(conn):
    sid = _server(conn, "alpha", TODAY - 2 * DAY)  # added two days ago at midnight
    # data for the whole day before yesterday and today until now, nothing yesterday
    tsdb.write_snapshots(conn, sid, [snap(t) for t in range(TODAY - 2 * DAY, TODAY - DAY, 60)])
    tsdb.write_snapshots(conn, sid, [snap(t) for t in range(TODAY, NOW, 60)])
    page = status_page.build(conn, NOW, 60, public=False)
    row = next(s for s in page["servers"] if s["name"] == "alpha")
    assert len(row["days"]) == status_page.DAYS == len(page["days"])
    assert row["days"][-3:] == [100.0, 0.0, 100.0]
    assert row["days"][:-3] == [None] * (status_page.DAYS - 3)  # before the server was added
    assert row["uptime_percent"] == pytest.approx(100 * (1440 + 720) / (1440 * 2 + 720), abs=0.01)
    assert page["days"][-1] == iso(datetime.fromtimestamp(TODAY, timezone.utc))


def test_states_and_overall(conn):
    assert status_page.build(conn, NOW, 30, public=False)["overall"] == "unknown"  # the manager has no status yet
    _server(conn, "alpha", 0, "ok")
    assert status_page.build(conn, NOW, 30, public=False)["overall"] == "operational"
    _check(conn, "Database", False)
    page = status_page.build(conn, NOW, 30, public=False)
    assert page["overall"] == "degraded" and page["checks"][0]["state"] == "down"
    conn.execute("UPDATE servers SET status='unreachable'")
    conn.execute("UPDATE servers SET enabled=0 WHERE name='manager'")
    states = {s["name"]: s["state"] for s in status_page.build(conn, NOW, 30, public=False)["servers"]}
    assert states == {"alpha": "down"}  # disabled servers are left out
    assert status_page.build(conn, NOW, 30, public=False)["overall"] == "outage"


def test_maintenance_state(conn):
    from moni.manager import workflow
    sid = _server(conn, "alpha", 0, "unreachable")
    workflow.WindowStore(conn).create({"name": "Patch", "server_id": sid, "weekdays": list(range(7)),
                                       "start": "11:59", "duration_minutes": 60},
                                      NOW)
    row = next(s for s in status_page.build(conn, NOW, 30, public=False)["servers"] if s["name"] == "alpha")
    assert row["state"] == "maintenance"


def test_check_days(conn):
    cid = _check(conn, "Database", True)
    local = checks.local_server_id(conn)
    lab = tuple(checks.series_labels(cid).items())
    for i, v in enumerate((1, 1, 1, 0)):
        tsdb.write_samples(conn, local, TODAY + i * 60, [Sample("moni_check_up", lab, v)])
    tsdb.write_samples(conn, local, TODAY - DAY, [Sample("moni_check_up", lab, 1)])
    row = status_page.build(conn, NOW, 30, public=False)["checks"][0]
    assert row["days"][-2:] == [100.0, 75.0] and row["uptime_percent"] == 80.0 and row["state"] == "up"


def test_public_view_shows_only_picked_entries_without_ids(conn):
    a = _server(conn, "alpha", 0)
    _server(conn, "secret-box", 0)
    c = _check(conn, "Database", None)
    _check(conn, "Internal", True)
    status_page.save_settings(conn, {"public": True, "title": "Status", "servers": [a], "checks": [c]})
    page = status_page.build(conn, NOW, 30, public=True)
    assert [s["name"] for s in page["servers"]] == ["alpha"]
    assert page["checks"] == [{"name": "Database", "state": "unknown", "uptime_percent": None,
                               "days": [None] * status_page.DAYS}]
    assert "public" not in page and set(page["servers"][0]) == {"name", "state", "uptime_percent", "days"}
    inner = status_page.build(conn, NOW, 30, public=False)
    assert {s["name"]: s["public"] for s in inner["servers"]} == {"alpha": True, "manager": False,
                                                                  "secret-box": False}


# --- API -------------------------------------------------------------------------------------------------------------

@pytest.fixture
def admin(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user("admin"))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    return c


def test_api(admin, mgr_app, make_user, login_cookie):
    anon = TestClient(mgr_app, base_url="https://testserver")
    assert anon.get(f"{P}/status").status_code == 401
    r = anon.get(f"{P}/status/public")
    assert r.status_code == 404 and r.json()["code"] == "status_page_not_public"
    inner = admin.get(f"{P}/status").json()
    assert inner["public"] is False
    sid = inner["servers"][0]["id"]
    body = {"public": True, "title": "Home lab", "servers": [sid], "checks": []}
    assert admin.put(f"{P}/status-page", json=body).json() == body
    assert admin.put(f"{P}/status-page", json=body | {"servers": [9999]}).json()["code"] == "invalid_input"
    assert admin.put(f"{P}/status-page", json=body | {"extra": 1}).status_code == 422
    r = anon.get(f"{P}/status/public")
    assert r.status_code == 200 and r.json()["title"] == "Home lab"
    assert r.headers["cache-control"] == "public, max-age=30"
    assert [s["name"] for s in r.json()["servers"]] == [inner["servers"][0]["name"]]
    viewer = TestClient(mgr_app, base_url="https://testserver")
    viewer.cookies.set(COOKIE, login_cookie(make_user("viewer"))[0])
    assert viewer.get(f"{P}/status").status_code == 200
    assert viewer.get(f"{P}/status-page").status_code == 403
    # switching off takes effect at once, despite the cache
    assert admin.put(f"{P}/status-page", json=body | {"public": False}).status_code == 200
    assert anon.get(f"{P}/status/public").status_code == 404
    entries = admin.get(f"{P}/audit", params={"category": "system"}).json()["entries"]
    assert [e["action"] for e in entries].count("status_page.changed") == 2


def test_deleted_entries_leave_the_public_picks(conn):
    store = ServerStore(conn, SecretBox(generate_key()))
    a = _server(conn, "alpha", 0)
    c = _check(conn, "Database", True)
    status_page.save_settings(conn, {"public": True, "title": "Status", "servers": [a], "checks": [c]})
    assert store.delete(a) and checks.CheckStore(conn).delete(c)
    assert status_page.settings(conn) == {"public": True, "title": "Status", "servers": [], "checks": []}
    # SQLite hands out the highest ID again: the new server must not inherit the opt-in
    b = _server(conn, "beta", 0)
    assert b == a
    assert status_page.build(conn, NOW, 30, public=True)["servers"] == []


def test_stale_picks_in_the_db_are_ignored_so_saving_still_works(conn):
    a = _server(conn, "alpha", 0)
    conn.execute("INSERT INTO meta (key, value) VALUES ('status_page', ?)",
                 ('{"public": true, "title": "Status", "servers": [%d, 4242], "checks": [4343]}' % a,))
    s = status_page.settings(conn)
    assert s["servers"] == [a] and s["checks"] == []
    assert status_page.save_settings(conn, s | {"public": False})["public"] is False
