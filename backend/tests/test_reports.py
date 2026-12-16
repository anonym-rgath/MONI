from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from moni.auth.sessions import COOKIE
from moni.manager import db, reports, tsdb
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

NOV = 1_793_491_200  # 2026-11-01T00:00:00Z
DEC = 1_796_083_200  # 2026-12-01T00:00:00Z


def snap(ts):
    return {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)),
            "host": {"cpu": {"usage_percent": 5.0}}}


@pytest.fixture
def conn(tmp_path):
    db.migrate(tmp_path / "moni.db")
    c = db.connect(tmp_path / "moni.db")
    yield c
    c.close()


def _server(conn, name, created):
    s = ServerStore(conn, SecretBox(generate_key())).add(name, f"https://{name}.example.org", "tok")
    conn.execute("UPDATE servers SET created_at=? WHERE id=?", (created, s.id))
    conn.commit()
    return s.id


def _alert(conn, sid, ts, severity, event="firing"):
    conn.execute("INSERT INTO alert_events (ts, rule_id, rule_name, server_id, server_name, key, event, severity) "
                 "VALUES (?, NULL, 'r', ?, 's', '', ?, ?)", (ts, sid, event, severity))
    conn.commit()


@pytest.mark.parametrize("month,tz,start,end", [
    ("2026-11", "UTC", NOV, DEC),
    ("2026-12", "UTC", DEC, 1_798_761_600),  # December into January of the next year
    ("2026-11", "Europe/Berlin", NOV - 3600, DEC - 3600),
])
def test_month_bounds(month, tz, start, end):
    assert reports.month_bounds(month, tz)[:2] == (start, end)


@pytest.mark.parametrize("month,tz,msg", [("2026-13", "UTC", "Month must"), ("26-11", "UTC", "Month must"),
                                          ("2026-11", "Mars/Base", "Unknown time zone")])
def test_month_bounds_rejects(month, tz, msg):
    with pytest.raises(ValueError, match=msg):
        reports.month_bounds(month, tz)


def test_availability_and_alerts(conn):
    a = _server(conn, "alpha", 0)
    b = _server(conn, "beta", NOV + 86400 * 29)  # added on the last day of November
    # alpha: data for the whole month except the first day; beta: data for its one day
    tsdb.write_snapshots(conn, a, [snap(t) for t in range(NOV + 86400, DEC, 60)])
    tsdb.write_snapshots(conn, b, [snap(t) for t in range(NOV + 86400 * 29, DEC, 60)])
    _alert(conn, a, NOV + 100, "critical")
    _alert(conn, a, NOV + 200, "warning")
    _alert(conn, a, NOV + 300, "warning", event="resolved")
    _alert(conn, a, DEC + 10, "critical")  # December
    r = reports.monthly(conn, "2026-11", "UTC", DEC + 86400, minute_days=60)
    rows = {s["name"]: s for s in r["servers"]}
    assert rows["alpha"]["availability_percent"] == pytest.approx(100 * 29 / 30, abs=0.01)
    assert rows["alpha"]["alerts"] == {"critical": 1, "warning": 1}
    assert rows["beta"]["availability_percent"] == 100.0 and rows["beta"]["minutes_counted"] == 1440
    assert r["from"] == "2026-11-01T00:00:00Z" and r["to"] == "2026-12-01T00:00:00Z"


def test_minute_retention_limits_availability(conn):
    a = _server(conn, "alpha", 0)
    tsdb.write_snapshots(conn, a, [snap(t) for t in range(NOV, DEC, 60)])
    r = reports.monthly(conn, "2026-11", "UTC", DEC + 86400 * 20, minute_days=30)
    assert r["availability_from"] == "2026-11-21T00:00:00Z"
    assert r["servers"][0]["minutes_counted"] == 10 * 1440


def test_current_month_runs_until_now_and_future_months_are_refused(conn):
    _server(conn, "alpha", 0)
    r = reports.monthly(conn, "2026-12", "UTC", DEC + 3600, minute_days=30)
    assert r["to"] == "2026-12-01T01:00:00Z" and r["servers"][0]["minutes_counted"] == 60
    with pytest.raises(ValueError, match="not started"):
        reports.monthly(conn, "2027-01", "UTC", DEC + 3600, minute_days=30)


@pytest.fixture
def viewer(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    c.cookies.set(COOKIE, login_cookie(make_user("viewer"))[0])
    return c


def test_api(viewer):
    r = viewer.get("/api/v1/reports/monthly", params={"month": "2026-01", "tz": "Europe/Berlin"})
    assert r.status_code == 200 and r.json()["timezone"] == "Europe/Berlin"
    assert any(s["name"] == "moni-test" for s in r.json()["servers"])
    bad = viewer.get("/api/v1/reports/monthly", params={"month": "2026-1"})
    assert bad.status_code == 422 and bad.json()["code"] == "invalid_input"
