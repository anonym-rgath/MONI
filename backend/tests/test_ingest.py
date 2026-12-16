"""Agent-initiated connection: push servers, the ingest route, the poller's inbox and the agent's sender."""
import json
import logging
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from moni import __version__
from moni.agent import push
from moni.auth.sessions import COOKIE
from moni.config import Settings
from moni.manager import db, ingest
from moni.manager.servers import ServerStore
from moni.timeutil import iso
from test_poller import T, count_raw_points, M, snap

# fixtures from test_poller: settings, box, conn, servers, agents, local_collector, poller
from test_poller import agents, box, conn, local_collector, poller, servers, settings  # noqa: F401


def ts_iso(ts):
    return iso(datetime.fromtimestamp(ts, timezone.utc))


# --- server store -------------------------------------------------------------------------------------------------

def test_push_server_keeps_only_the_token_hash(servers, conn):
    s, token = servers.add_push("edge")
    assert s.connection == "push" and s.url is None and token.startswith("moni_push_")
    row = conn.execute("SELECT push_token_hash, token_enc FROM servers WHERE id=?", (s.id,)).fetchone()
    assert row["push_token_hash"] != token and token not in row["push_token_hash"] and row["token_enc"] is None
    assert servers.by_push_token(token).id == s.id
    assert servers.by_push_token("moni_push_wrong") is None and servers.by_push_token("x" * 500) is None


def test_renewing_the_push_token_retires_the_old_one(servers):
    s, old = servers.add_push("edge")
    new = servers.renew_push_token(s.id)
    assert new != old and servers.by_push_token(old) is None and servers.by_push_token(new).id == s.id
    pulled = servers.add("pulled", "https://pulled.example.org", "tok")
    with pytest.raises(ValueError):
        servers.renew_push_token(pulled.id)


# --- manager API --------------------------------------------------------------------------------------------------

@pytest.fixture
def admin_client(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user("admin"))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    return c


def test_api_adds_a_push_server_and_shows_the_token_once(admin_client):
    r = admin_client.post("/api/v1/servers", json={"name": "edge", "connection": "push"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["connection"] == "push" and body["url"] is None and body["push_token"].startswith("moni_push_")
    got = admin_client.get(f"/api/v1/servers/{body['id']}").json()
    assert "push_token" not in got and got["connection"] == "push"
    assert all("push_token" not in s for s in admin_client.get("/api/v1/servers").json())
    r = admin_client.post(f"/api/v1/servers/{body['id']}/push-token")
    assert r.status_code == 200 and r.json()["push_token"] != body["push_token"]
    audit = admin_client.get("/api/v1/audit", params={"category": "servers"}).json()
    actions = [e["action"] for e in (audit["entries"] if isinstance(audit, dict) else audit)]
    assert "server.push_token_renewed" in actions and "server.added" in actions
    assert body["push_token"] not in json.dumps(audit)


def test_api_push_server_takes_only_a_name(admin_client):
    r = admin_client.post("/api/v1/servers", json={"name": "edge", "connection": "push", "url": "https://x.example"})
    assert r.status_code == 422 and r.json()["code"] == "push_only_name"
    pulled = admin_client.post("/api/v1/servers", json={"name": "p", "url": "https://p.example.org", "token": "t"}).json()
    assert pulled["connection"] == "pull"
    r = admin_client.post(f"/api/v1/servers/{pulled['id']}/push-token")
    assert r.status_code == 422 and r.json()["code"] == "not_push"


def test_only_admins_renew_push_tokens(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user("viewer"))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    assert c.post("/api/v1/servers/1/push-token").status_code == 403


# --- ingest route -------------------------------------------------------------------------------------------------

@pytest.fixture
def pushed(mgr_app):
    conn = db.connect(mgr_app.state.settings.db_path)
    try:
        s, token = ServerStore(conn, mgr_app.state.box).add_push("edge")
    finally:
        conn.close()
    return s, token


def post(client, token, points, info=None):
    return client.post("/api/v1/ingest", json={"points": points, "info": info},
                       headers={"Authorization": f"Bearer {token}"} if token else {})


def test_ingest_puts_points_into_the_inbox(mgr_client, mgr_app, pushed):
    s, token = pushed
    first = post(mgr_client, token, []).json()
    assert first["last_ts"] is None and first["received_ts"] is None and first["manager_version"] == __version__
    r = post(mgr_client, token, [snap(T), snap(T + 15), snap(T + 15)], {"version": "3.1.0"})
    assert r.status_code == 200 and r.json()["received_ts"] == ts_iso(T + 15)
    points, info = mgr_app.state.inbox.take(s.id)
    assert [p["timestamp"] for p in points] == [ts_iso(T), ts_iso(T + 15)] and info == {"version": "3.1.0"}
    assert mgr_app.state.inbox.take(s.id) == ([], None)


def test_ingest_refuses_wrong_tokens_and_throttles(mgr_client, pushed):
    for tok in (None, "moni_push_" + "a" * 43, pushed[1] + "x"):
        r = post(mgr_client, tok, [snap(T)])
        assert r.status_code == 401 and r.json()["code"] == "push_token_invalid"
    for _ in range(7):
        post(mgr_client, "moni_push_wrong", [])
    r = post(mgr_client, pushed[1], [])  # throttled per address, even with the right token
    assert r.status_code == 429 and "Retry-After" in r.headers


def test_ingest_checks_the_points(mgr_client, pushed):
    tok = pushed[1]
    assert post(mgr_client, tok, [snap(T, schema=2)]).json()["code"] == "schema_unsupported"
    assert post(mgr_client, tok, [{"schema_version": 1, "timestamp": "yesterday"}]).status_code == 422
    assert post(mgr_client, tok, ["text"]).status_code == 422
    assert post(mgr_client, tok, [snap(T)] * (ingest.MAX_POINTS + 1)).json()["code"] == "too_many_points"
    r = mgr_client.post("/api/v1/ingest", content=b"{", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 422
    r = mgr_client.post("/api/v1/ingest", json={"points": [], "info": "x"}, headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 422


def test_ingest_refuses_disabled_servers(mgr_client, mgr_app, pushed):
    conn = db.connect(mgr_app.state.settings.db_path)
    try:
        ServerStore(conn, mgr_app.state.box).set_enabled(pushed[0].id, False)
    finally:
        conn.close()
    r = post(mgr_client, pushed[1], [snap(T)])
    assert r.status_code == 403 and r.json()["code"] == "server_disabled"


def test_inbox_keeps_a_bounded_number_of_points():
    box = ingest.Inbox()
    box.put(1, [snap(T + i) for i in range(ingest._KEEP + 10)], None)
    points, _ = box.take(1)
    assert len(points) == ingest._KEEP and points[0]["timestamp"] == ts_iso(T + 10)
    box.put(1, [snap(T)], {"v": 1})
    box.put(2, [snap(T)], None)
    box.drop({2})
    assert box.take(1) == ([], None) and len(box.take(2)[0]) == 1


# --- poller -------------------------------------------------------------------------------------------------------

def test_poller_stores_pushed_points(poller, servers, conn):
    s, _ = servers.add_push("edge")
    poller.inbox.put(s.id, [snap(T - 15, cpu=5), snap(T, cpu=7)], {"version": "3.1.0", "role": "agent"})
    poller.poll_once(T + 1)
    got = servers.get(s.id)
    assert got.status == "ok" and got.last_ts == T and count_raw_points(conn, s.id, M) == 2
    info = conn.execute("SELECT agent_info FROM servers WHERE id=?", (s.id,)).fetchone()[0]
    assert json.loads(info)["version"] == "3.1.0"
    poller.inbox.put(s.id, [snap(T, cpu=99)], None)  # already stored: ignored
    poller.poll_once(T + 16)
    assert count_raw_points(conn, s.id, M) == 2


def test_silent_push_agent_becomes_unreachable(poller, servers, settings):
    s, _ = servers.add_push("edge")
    poller.inbox.put(s.id, [snap(T)], None)
    poller.poll_once(T + 1)
    for i in range(1, 6):
        poller.poll_once(T + 1 + i * settings.collect_interval_seconds * 2)
    got = servers.get(s.id)
    assert got.status == "unreachable" and got.last_error == "Agent has not sent data"


def test_poller_does_not_poll_push_servers(poller, servers, agents):
    servers.add_push("edge")
    poller.poll_once(T)
    assert agents.made == []


# --- agent ----------------------------------------------------------------------------------------------------------

def agent_settings(**extra):
    env = {"MONI_ROLE": "agent", "MONI_PUSH_URL": "https://manager.example.org",
           "MONI_PUSH_TOKEN": "moni_push_" + "A" * 43, **extra}
    return Settings.from_env(env)


def test_push_settings_go_together():
    assert agent_settings().push_url == "https://manager.example.org"
    with pytest.raises(ValueError, match="set together"):
        Settings.from_env({"MONI_ROLE": "agent", "MONI_PUSH_URL": "https://m.example.org"})
    with pytest.raises(ValueError, match="invalid format") as e:
        agent_settings(MONI_PUSH_TOKEN="secret-value")
    assert "secret-value" not in str(e.value)
    with pytest.raises(ValueError, match="MONI_PUSH_URL"):
        agent_settings(MONI_PUSH_URL="http://manager.example.org")


class Buffer:
    def __init__(self, points):
        self.points = points

    def history(self, since):
        return [p for p in self.points if datetime.fromisoformat(p["timestamp"]) > since], None


class Wire:
    """Stands in for the network: records the bodies and answers from a script, or from a real manager app."""

    def __init__(self, answers=None, client=None):
        self.answers, self.client, self.bodies = answers or [], client, []

    def __call__(self, body):
        self.bodies.append(json.loads(body))
        if self.client is not None:
            r = self.client.post("/api/v1/ingest", content=body, headers={
                "Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
            return r.status_code, r.json(), None
        return self.answers.pop(0)


def pusher(points, wire, clock=None):
    p = push.Pusher(agent_settings(), Buffer(points), lambda: {"version": "3.1.0"}, None,
                    clock=clock or (lambda: 1000.0))
    p._post = wire
    return p


def test_agent_first_asks_then_sends_what_the_manager_lacks():
    points = [snap(T + i * 15) for i in range(4)]
    wire = Wire([(200, {"last_ts": ts_iso(T + 15)}, None), (200, {"last_ts": ts_iso(T + 45)}, None)])
    p = pusher(points, wire)
    assert p.once() == 15.0
    assert wire.bodies[0] == {"points": [], "info": None}
    assert p.once() == 15.0
    assert [x["timestamp"] for x in wire.bodies[1]["points"]] == [ts_iso(T + 30), ts_iso(T + 45)]
    assert wire.bodies[1]["info"] == {"version": "3.1.0"}
    assert p.once() == 15.0 and len(wire.bodies) == 2  # nothing new: no request


def test_agent_sends_a_backlog_in_several_requests_without_waiting(monkeypatch):
    monkeypatch.setattr(push, "MAX_POINTS", 2)
    points = [snap(T + i * 15) for i in range(5)]
    answers = [(200, {"last_ts": None}, None)] + [(200, {"received_ts": ts_iso(T + i * 15)}, None) for i in (1, 3, 4)]
    wire = Wire(answers)
    p = pusher(points, wire)
    p.once()
    assert [p.once(), p.once(), p.once()] == [0.0, 0.0, 15.0]
    assert [len(b["points"]) for b in wire.bodies[1:]] == [2, 2, 1]
    assert wire.bodies[2]["info"] is None  # info at most every INFO_EVERY seconds


def test_agent_backs_off_and_logs_a_problem_once(caplog):
    wire = Wire([(None, {}, "manager not reachable")] * 2 + [(401, {"detail": "x"}, None), (200, {"last_ts": None}, None)])
    p = pusher([snap(T)], wire)
    with caplog.at_level(logging.INFO, logger="moni.agent.push"):
        assert p.once() == 30.0 and p.once() == 30.0
        assert p.once() == push.RETRY_MAX
        p.once()
    texts = [r.getMessage() for r in caplog.records]
    assert texts.count("Sending to the manager: manager not reachable") == 1
    assert any("push token refused" in t for t in texts) and texts[-1] == "Sending to the manager works again"
    assert "A" * 43 not in caplog.text


def test_agent_skips_a_single_point_too_large_for_the_proxy():
    wire = Wire([(200, {"last_ts": None}, None), (413, {}, None), (200, {"last_ts": ts_iso(T + 15)}, None)])
    p = pusher([snap(T), snap(T + 15)], wire)
    p.once()
    import moni.agent.push as m
    old = m.MAX_POINTS
    m.MAX_POINTS = 1
    try:
        assert p.once() == 0.0 and p.confirmed.timestamp() == T
        p.once()
    finally:
        m.MAX_POINTS = old
    assert wire.bodies[2]["points"][0]["timestamp"] == ts_iso(T + 15)


def test_agent_sends_again_what_a_restarted_manager_lost():
    points = [snap(T + i * 15) for i in range(3)]
    wire = Wire([(200, {"last_ts": None}, None),
                 (200, {"last_ts": None, "received_ts": ts_iso(T + 30)}, None),  # received, not stored yet
                 (200, {"last_ts": ts_iso(T), "received_ts": None}, None),  # restarted: only T was stored
                 (200, {"last_ts": ts_iso(T), "received_ts": ts_iso(T + 45)}, None)])
    p = pusher(points, wire)
    p.once()
    p.once()
    assert p.confirmed.timestamp() == T + 30
    points.append(snap(T + 45))
    p.once()
    assert [x["timestamp"] for x in wire.bodies[-1]["points"]] == [ts_iso(T + 45)]
    assert p.confirmed.timestamp() == T
    p.once()
    assert [x["timestamp"] for x in wire.bodies[-1]["points"]] == [ts_iso(T + i * 15) for i in (1, 2, 3)]
    assert p.confirmed.timestamp() == T + 45


def test_restarted_manager_reports_only_stored_points(mgr_app, mgr_client, pushed):
    s, token = pushed
    post(mgr_client, token, [snap(T), snap(T + 15)])
    mgr_app.state.inbox.take(s.id)  # lost: taken by a cycle that rolled back, or gone with a restart
    answer = post(mgr_client, token, []).json()
    assert answer["last_ts"] is None and answer["received_ts"] is None


def test_agent_and_manager_end_to_end(mgr_app, mgr_client, pushed):
    s, token = pushed
    wire = Wire(client=mgr_client)
    wire.token = token
    points = [snap(T + i * 15) for i in range(3)]
    p = pusher(points, wire)
    p.once()
    p.once()
    assert p.confirmed.timestamp() == T + 30
    got, info = mgr_app.state.inbox.take(s.id)
    assert len(got) == 3 and info["version"] == "3.1.0"


def test_agent_info_says_whether_it_pushes():
    from moni.agent.api import agent_info
    assert agent_info(agent_settings(), None)["push"] is True
