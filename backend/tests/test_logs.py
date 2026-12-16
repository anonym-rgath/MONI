"""Logs for troubleshooting: container logs through Docker, service logs from the journal, agent and manager routes."""
import pytest
from fastapi.testclient import TestClient

from moni.agent import logs
from moni.agent.logs import LogError, container_logs, service_logs
from moni.auth.sessions import COOKIE
from moni.collect.docker import DockerClient
from moni.manager import api as mapi, db
from moni.manager.poller import AgentError
from moni.manager.servers import ServerStore


def frame(stream, text):
    data = text.encode()
    return bytes([stream, 0, 0, 0]) + len(data).to_bytes(4, "big") + data


class FakeDocker:
    def __init__(self, status=200, body=b""):
        self.status, self.body, self.calls = status, body, []

    def raw(self, endpoint, timeout, limit):
        self.calls.append(endpoint)
        return self.status, self.body


def test_container_logs_split_stdout_and_stderr():
    body = frame(1, "2026-12-16T13:00:00.123456789Z started\n2026-12-16T13:00:01.5Z ready\n") + \
        frame(2, "2026-12-16T13:00:02Z \x1b[31mboom\x07\n")
    d = FakeDocker(body=body)
    got = container_logs(d, "web", 100, 5)
    assert d.calls == ["/containers/web/logs?stdout=1&stderr=1&timestamps=1&tail=100"]
    assert got == [{"time": "2026-12-16T13:00:00Z", "stream": "stdout", "text": "started"},
                   {"time": "2026-12-16T13:00:01Z", "stream": "stdout", "text": "ready"},
                   {"time": "2026-12-16T13:00:02Z", "stream": "stderr", "text": "[31mboom"}]


def test_container_with_tty_and_long_lines():
    got = container_logs(FakeDocker(body=b"plain line\n" + b"x" * 5000 + b"\n"), "web", 1, 5)
    assert len(got) == 1 and got[0]["time"] is None and got[0]["text"] == "x" * logs.MAX_LINE + " …"


@pytest.mark.parametrize("status,body,code", [(404, None, "log_source_not_found"), (403, None, "logs_unavailable"),
                                              (None, None, "logs_unavailable"), (500, b"", "logs_unavailable")])
def test_container_errors(status, body, code):
    with pytest.raises(LogError) as e:
        container_logs(FakeDocker(status, body), "web", 10, 5)
    assert e.value.code == code


def test_container_name_cannot_leave_the_path():
    d = FakeDocker()
    for name in ("../images", "a/b", ".hidden", "x?y"):
        with pytest.raises(LogError):
            container_logs(d, name, 10, 5)
    assert d.calls == []


def test_docker_raw_over_unix_socket(tmp_path):
    import socket
    import threading
    path = str(tmp_path / "d.sock")
    srv = socket.socket(socket.AF_UNIX)
    srv.bind(path)
    srv.listen()

    def serve():
        c, _ = srv.accept()
        c.recv(65536)
        c.sendall(b"HTTP/1.0 200 OK\r\nContent-Type: application/octet-stream\r\n\r\n" + frame(1, "hi\n"))
        c.close()

    threading.Thread(target=serve, daemon=True).start()
    status, body = DockerClient(f"unix://{path}").raw("/containers/web/logs", 5, 1024)
    srv.close()
    assert status == 200 and body == frame(1, "hi\n")


def test_service_logs_without_libsystemd(monkeypatch):
    monkeypatch.setattr(logs, "_libsystemd", lambda: None)
    with pytest.raises(LogError) as e:
        service_logs("/", "nginx.service", 10)
    assert e.value.code == "logs_unavailable"


def test_service_logs_from_an_empty_journal(tmp_path):
    if logs._libsystemd() is None:
        pytest.skip("libsystemd not installed")
    with pytest.raises(LogError) as e:
        service_logs(str(tmp_path), "nginx.service", 10)
    assert e.value.code in ("log_source_not_found", "logs_unavailable")


# --- agent route ---------------------------------------------------------------------------------------------------

@pytest.fixture
def agent(tmp_path, measured):
    from moni.app import create_app
    from moni.auth.tokens import TokenStore
    from moni.config import Settings

    def make(**env):
        s = Settings.from_env({"MONI_DATA_DIR": str(tmp_path), "MONI_TLS": "off", "MONI_RATE_LIMIT_PER_MINUTE": "1000",
                               "DOCKER_API_BASE": "http://proxy:2375", **env})
        app = create_app(s, measured)
        app.state.tokens = TokenStore(tmp_path / "tokens.json")
        return TestClient(app), {"Authorization": f"Bearer {app.state.tokens.create('t')[1]}"}
    return make


def test_agent_logs_are_off_by_default(agent):
    c, auth = agent()
    assert c.get("/api/v1/logs", params={"kind": "container", "name": "web"}).status_code == 401
    r = c.get("/api/v1/logs", params={"kind": "container", "name": "web"}, headers=auth)
    assert r.status_code == 409 and r.json()["code"] == "logs_disabled"


def test_agent_returns_container_lines(agent, monkeypatch):
    c, auth = agent(MONI_LOGS="1")
    monkeypatch.setattr(DockerClient, "raw", lambda self, ep, t, lim: (200, frame(1, "hello\n")))
    r = c.get("/api/v1/logs", params={"kind": "container", "name": "web", "lines": 5}, headers=auth)
    assert r.status_code == 200 and r.json()["lines"] == [{"time": None, "stream": "stdout", "text": "hello"}]
    assert c.get("/api/v1/logs", params={"kind": "container", "name": "a/b"}, headers=auth).status_code == 404
    assert c.get("/api/v1/logs", params={"kind": "service", "name": "x", "lines": 501}, headers=auth).status_code == 422


def test_agent_service_logs_use_the_unit_name(agent, monkeypatch):
    c, auth = agent(MONI_LOGS="1")
    seen = []
    monkeypatch.setattr("moni.agent.api.service_logs", lambda root, unit, n: seen.append((root, unit, n)) or [])
    c.get("/api/v1/logs", params={"kind": "service", "name": "nginx", "lines": 7}, headers=auth)
    assert seen == [("/", "nginx.service", 7)]


# --- manager route -------------------------------------------------------------------------------------------------

def session(mgr_app, make_user, login_cookie, role):
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user(role))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    return c


def add(mgr_app, how):
    conn = db.connect(mgr_app.state.settings.db_path)
    try:
        store = ServerStore(conn, mgr_app.state.box)
        return store.add_push("edge")[0] if how == "push" else store.add("web", "https://web.example.org", "tok")
    finally:
        conn.close()


def test_manager_fetches_lines_from_the_agent_and_records_it(mgr_app, make_user, login_cookie, monkeypatch):
    s = add(mgr_app, "token")
    calls = []

    def get(self, path, params=None, expect=dict):
        calls.append((path, params))
        return {"lines": [{"time": "2026-12-16T13:00:00Z", "stream": "stderr", "text": "boom", "evil": 1},
                          {"text": 5}, "garbage", {"text": "ok", "priority": 9}]}

    monkeypatch.setattr(mapi.AgentClient, "get", get)
    c = session(mgr_app, make_user, login_cookie, "admin")
    r = c.get(f"/api/v1/servers/{s.id}/logs", params={"kind": "container", "name": "web", "lines": 20})
    assert r.status_code == 200, r.text
    assert calls == [("/api/v1/logs", {"kind": "container", "name": "web", "lines": 20})]
    assert r.json()["lines"] == [{"time": "2026-12-16T13:00:00Z", "stream": "stderr", "priority": None, "text": "boom"},
                                 {"time": None, "stream": None, "priority": None, "text": "ok"}]
    audit = c.get("/api/v1/audit", params={"category": "servers"}).json()
    entries = audit["entries"] if isinstance(audit, dict) else audit
    assert any(e["action"] == "server.logs_viewed" for e in entries)


@pytest.mark.parametrize("status,code", [(409, "logs_disabled"), (404, "log_source_not_found"),
                                         (501, "logs_not_supported"), (503, "logs_unavailable"),
                                         (500, "agent_unreachable"), (None, "agent_unreachable")])
def test_manager_maps_agent_errors(mgr_app, make_user, login_cookie, monkeypatch, status, code):
    s = add(mgr_app, "token")

    def get(self, path, params=None, expect=dict):
        raise AgentError("x", status=status)

    monkeypatch.setattr(mapi.AgentClient, "get", get)
    c = session(mgr_app, make_user, login_cookie, "admin")
    r = c.get(f"/api/v1/servers/{s.id}/logs", params={"kind": "service", "name": "nginx"})
    assert r.json()["code"] == code


def test_manager_logs_need_admin_and_a_reachable_agent(mgr_app, make_user, login_cookie):
    push = add(mgr_app, "push")
    viewer = session(mgr_app, make_user, login_cookie, "viewer")
    assert viewer.get(f"/api/v1/servers/{push.id}/logs", params={"kind": "service", "name": "x"}).status_code == 403
    admin = session(mgr_app, make_user, login_cookie, "admin")
    r = admin.get(f"/api/v1/servers/{push.id}/logs", params={"kind": "service", "name": "x"})
    assert r.status_code == 422 and r.json()["code"] == "not_for_push"
    local = admin.get("/api/v1/servers/1/logs", params={"kind": "container", "name": "x"})
    assert local.status_code == 409 and local.json()["code"] == "logs_disabled"  # the manager's own host, MONI_LOGS off


def test_too_large_answers_ask_for_fewer_lines_so_the_newest_stay(monkeypatch):
    from moni.agent import logs
    monkeypatch.setattr(logs, "MAX_BYTES", 100)

    class Sized(FakeDocker):
        def raw(self, endpoint, timeout, limit):
            self.calls.append(endpoint)
            n = int(endpoint.rsplit("=", 1)[1])
            lines = "".join(f"2026-12-16T13:00:{i:02d}Z line {i}\n" for i in range(60 - n, 60))
            return 200, frame(1, lines)[:limit]
    d = Sized()
    got = container_logs(d, "web", 20, 5)
    assert [c.rsplit("=", 1)[1] for c in d.calls] == ["20", "10", "5", "2"]
    assert got[-1]["text"] == "line 59" and len(got) == 2


def test_a_single_huge_line_is_refused(monkeypatch):
    from moni.agent import logs
    monkeypatch.setattr(logs, "MAX_BYTES", 10)
    with pytest.raises(LogError, match="too large"):
        container_logs(FakeDocker(body=frame(1, "x" * 50)), "web", 4, 5)
