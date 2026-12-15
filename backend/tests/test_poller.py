import copy
import json
import socket
import sqlite3
import threading
import time
from pathlib import Path
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from conftest import raw
from moni.config import Settings
from moni.manager import alerting, db, poller as pmod, selfmetrics, tsdb
from moni.manager.poller import AgentClient, AgentError, Poller
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

T = 1793793600  # 2026-11-04T12:00:00Z
M = "moni_host_cpu_usage_percent"


def snap(ts, cpu=10.0, schema=1):
    return {"schema_version": schema, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)),
            "host": {"cpu": {"usage_percent": cpu}}, "containers": [], "docker": {"reachable": True}}


class FakeAgents:
    """One script of answers, AgentErrors or callables per URL and path."""

    def __init__(self):
        self.scripts: dict[str, dict[str, list]] = {}
        self.calls: list[tuple] = []
        self.made: list[tuple] = []

    def factory(self, url, token, headers, timeout):
        self.made.append((url, token, headers, timeout))
        return FakeClient(self, url)


class FakeClient:
    def __init__(self, agents, url):
        self.agents, self.url = agents, url

    def get(self, path, params=None):
        self.agents.calls.append((self.url, path, params))
        script = self.agents.scripts[self.url].get(path)
        if script is None and path == "/api/v1/info":
            return {"version": "2.0.0", "role": "agent"}
        item = script.pop(0)
        if callable(item):
            item = item()
        if isinstance(item, Exception):
            raise item
        return item


class StubCollector:
    def __init__(self, s=None):
        self.snap = s

    def latest(self):
        return self.snap

    def history(self, since):
        return [self.snap] if self.snap and pmod._ts(self.snap) > since.timestamp() else [], None


@pytest.fixture
def settings(tmp_path):
    # tls=off: the daily HTTPS check (with nginx -s reload) is tested by its own tests
    return Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": generate_key(), "MONI_DATA_DIR": str(tmp_path),
                              "MONI_TLS": "off"})


@pytest.fixture
def box(settings):
    return SecretBox(settings.secret_key)


@pytest.fixture
def conn(settings):
    db.migrate(settings.db_path)
    c = db.connect(settings.db_path)
    yield c
    c.close()


@pytest.fixture
def servers(conn, box):
    return ServerStore(conn, box)


@pytest.fixture
def agents():
    return FakeAgents()


@pytest.fixture
def local_collector():
    return StubCollector()


@pytest.fixture
def poller(settings, box, servers, agents, local_collector):
    p = Poller(settings, box, local_collector, client_factory=agents.factory)
    yield p
    p.stop()
    p.close()


def count_raw_points(conn, sid, metric):
    return conn.execute("SELECT COUNT(*) FROM samples_raw r JOIN series s ON s.id = r.series_id "
                        "WHERE s.server_id=? AND s.name=?", (sid, metric)).fetchone()[0]


def add(servers, agents, name, script, **kw):
    s = servers.add(name, f"https://{name}.example.org", f"tok-{name}", kw.get("headers"))
    agents.scripts[s.url] = script
    return s.id


def test_slow_agent_does_not_block_others(poller, servers, agents):  # Review Focus 1
    both = threading.Barrier(2, timeout=3)  # only with parallel polling do both reach the barrier

    def slow_fail():
        both.wait()
        return AgentError("Agent unreachable")

    def ok():
        both.wait()
        return snap(T)

    a = add(servers, agents, "a", {"/api/v1/snapshot": [slow_fail]})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [ok]}, headers={"X-A": "v"})
    poller.poll_once(now=T)
    assert servers.get(b).status == "ok" and servers.get(a).failures == 1
    assert servers.get(a).last_error == "Agent unreachable" and servers.get(a).status == "unknown"
    assert ("https://b.example.org", "tok-b", {"X-A": "v"}, 10.0) in agents.made


def test_three_failures_unreachable_then_recovers(poller, servers, agents, conn):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [AgentError("Agent unreachable")] * 3 + [snap(T + 45)]})
    for i in range(3):
        poller.poll_once(now=T + 15 * i)
    assert servers.get(a).status == "unreachable" and servers.get(a).failures == 3
    poller.poll_once(now=T + 45)
    g = servers.get(a)
    assert g.status == "ok" and g.failures == 0 and g.last_error is None and g.last_ts == T + 45 and g.last_seen == T + 45
    assert count_raw_points(conn, a, M) == 1


def test_401_is_fatal_error(poller, servers, agents):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [AgentError("Agent rejects the token", fatal=True)]})
    poller.poll_once(now=T)
    assert servers.get(a).status == "error" and servers.get(a).last_error == "Agent rejects the token"


def test_schema_mismatch_is_error(poller, servers, agents, conn):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T, schema=2)]})
    poller.poll_once(now=T)
    g = servers.get(a)
    assert g.status == "error" and g.last_error == "Snapshot schema 2 is not supported"
    assert conn.execute("SELECT COUNT(*) FROM series").fetchone()[0] == 0


def test_gap_fill_uses_history_and_skips_known(poller, servers, agents, conn):  # Review Focus 2
    hist = [snap(T)] + [snap(T + 15 * i) for i in range(1, 20)]  # T (bekannt), T+15 .. T+285
    a = add(servers, agents, "a", {"/api/v1/history": [{"points": hist, "oldest": hist[0]["timestamp"]}],
                                   "/api/v1/snapshot": [snap(T + 300)]})
    tsdb.write_snapshots(conn, a, [snap(T)])
    conn.commit()
    servers.record_success(a, T, T, json.dumps(snap(T)), None)
    poller.poll_once(now=T + 300)
    paths = [(p, q) for _, p, q in agents.calls]
    assert paths[:2] == [("/api/v1/history", {"since": "2026-11-04T12:00:00Z"}), ("/api/v1/snapshot", None)]
    assert count_raw_points(conn, a, M) == 21
    g = servers.get(a)
    assert g.status == "ok" and g.last_ts == T + 300


def test_short_gap_fetches_only_snapshot(poller, servers, agents):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T + 15), snap(T + 15)], "/api/v1/history": [{"points": []}]})
    servers.record_success(a, T, T, "{}", None)
    poller.poll_once(now=T + 15)  # 15 <= 1 * 15 (P2-R8)
    assert [p for _, p, _ in agents.calls if p != "/api/v1/info"] == ["/api/v1/snapshot"]
    poller.poll_once(now=T + 30)  # same snapshot, but only 15 s since last_seen: no error
    g = servers.get(a)
    assert g.status == "ok" and g.failures == 0 and g.last_ts == T + 15 and g.last_seen == T + 15


def test_stuck_agent_becomes_unreachable_then_recovers(poller, servers, agents):  # P2-R5
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T)] * 4 + [snap(T + 75)],
                                   "/api/v1/history": [{"points": []}] * 4})
    poller.poll_once(now=T)
    for now in (T + 31, T + 46, T + 61):  # > 2 * 15 s since last_seen without new data
        poller.poll_once(now=now)
    g = servers.get(a)
    assert g.status == "unreachable" and g.failures == 3 and g.last_error == "Agent delivers no new data"
    poller.poll_once(now=T + 76)
    assert servers.get(a).status == "ok" and servers.get(a).failures == 0


def test_never_answering_new_server_uses_created_at(poller, servers, agents, conn):  # P2-R5
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T)]})
    conn.execute("UPDATE servers SET last_ts=?, created_at=? WHERE id=?", (T, T - 100, a))
    conn.commit()
    poller.poll_once(now=T + 10)  # last_seen missing -> created_at counts
    assert servers.get(a).last_error == "Agent delivers no new data"


def test_wrong_secret_key_marks_only_that_server(poller, servers, agents, conn):  # Review Focus 3
    a = ServerStore(conn, SecretBox(generate_key())).add("a", "https://a.example.org", "tok-a").id
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T)]})
    poller.poll_once(now=T)
    assert servers.get(a).status == "error" and servers.get(a).last_error == "Credentials cannot be decrypted"
    assert servers.get(b).status == "ok"
    assert [m[0] for m in agents.made] == ["https://b.example.org"]


def test_db_error_is_logged_and_thread_survives(poller, servers, agents, monkeypatch, caplog):  # Review Focus 4
    now = int(time.time())
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(now), snap(now)]})
    monkeypatch.setattr(tsdb, "write_snapshots",
                        lambda *a: (_ for _ in ()).throw(sqlite3.OperationalError("database is locked")))
    poller._run_one_cycle()
    poller._run_one_cycle()
    assert caplog.text.count("Poll cycle failed") == 2
    assert servers.get(a).status == "unknown" and servers.get(a).failures == 0  # whole cycle rolled back
    assert not poller._conn.in_transaction


def test_bad_snapshot_rolls_back_only_that_server(poller, servers, agents, conn, monkeypatch):  # P2-R4
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T, cpu=1.0)]})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T, cpu=2.0)]})
    real = tsdb.write_snapshots

    def write(c, sid, snaps):
        real(c, sid, snaps)  # writes first, so the savepoint really has something to roll back
        if sid == a:
            raise TypeError("broken")
        return T

    monkeypatch.setattr(tsdb, "write_snapshots", write)
    poller.poll_once(now=T)
    assert servers.get(a).status == "error" and servers.get(a).last_error == "Invalid response from the agent"
    assert count_raw_points(conn, a, M) == 0
    assert servers.get(b).status == "ok" and count_raw_points(conn, b, M) == 1


def test_implausible_timestamps_dropped(poller, servers, agents, conn):  # P2-R4
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T + 301)]})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T - 3 * 3600 - 1)]})
    c = add(servers, agents, "c", {"/api/v1/snapshot": [snap(T + 300)]})
    poller.poll_once(now=T)
    for sid in (a, b):
        g = servers.get(sid)
        assert g.status == "unknown" and g.failures == 1 and g.last_error == "Agent timestamp implausible"
        assert count_raw_points(conn, sid, M) == 0
    assert servers.get(c).status == "ok"


def test_local_server_stored(poller, servers, conn, local_collector):
    loc = servers.ensure_local("pi")
    local_collector.snap = snap(T, cpu=42.0)
    before = copy.deepcopy(local_collector.snap)
    poller.poll_once(now=T + 5)
    g = servers.get(loc.id)
    assert g.status == "ok" and g.last_ts == T and g.last_seen == T + 5
    stored = conn.execute("SELECT last_snapshot FROM servers WHERE id=?", (loc.id,)).fetchone()[0]
    assert json.loads(stored) == before and local_collector.snap == before
    poller.poll_once(now=T + 10)  # not newer, only 5 s -> nothing
    assert servers.get(loc.id).last_seen == T + 5 and servers.get(loc.id).failures == 0
    poller.poll_once(now=T + 36)  # hanging local collector (P2-R5)
    g = servers.get(loc.id)
    assert g.failures == 1 and g.last_error == "Local measurement delivers no new data"
    assert count_raw_points(conn, loc.id, M) == 1


def test_disabled_server_not_polled(poller, servers, agents):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T)]})
    servers.set_enabled(a, False)
    poller.poll_once(now=T)
    assert agents.made == [] and servers.get(a).status == "unknown"


def test_info_first_success_then_every_300s(poller, servers, agents, conn):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T), snap(T + 15), snap(T + 300)],
                                   "/api/v1/history": [{"points": [], "oldest": None}]})
    for now in (T, T + 15, T + 300):
        poller.poll_once(now=now)
    # T: snapshot, info | T+15: snapshot | T+300: history, snapshot, info
    assert [n for n, (_, p, _) in enumerate(agents.calls) if p == "/api/v1/info"] == [1, 5]
    info = conn.execute("SELECT agent_info FROM servers WHERE id=?", (a,)).fetchone()[0]
    assert json.loads(info) == {"version": "2.0.0", "role": "agent"}


def test_rollup_and_prune_every_300s(poller, servers, monkeypatch):
    calls = []
    monkeypatch.setattr(tsdb, "rollup", lambda c, now: calls.append(("rollup", now)))
    monkeypatch.setattr(tsdb, "prune", lambda c, now, s: calls.append(("prune", now)))
    monkeypatch.setattr(alerting, "prune", lambda c, now: calls.append(("alerts", now)))
    for now in (T, T + 15, T + 299, T + 300):
        poller.poll_once(now=now)
    assert calls == [("rollup", T), ("prune", T), ("alerts", T), ("rollup", T + 300), ("prune", T + 300),
                     ("alerts", T + 300)]


def test_poll_cycle_runs_alerting_after_commit_before_certs(poller, servers, agents, conn, monkeypatch):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [AgentError("Agent rejects the token", fatal=True)]})
    seen = []
    monkeypatch.setattr(poller, "_renew_certs", lambda now: seen.append(
        conn.execute("SELECT COUNT(*) FROM alert_events").fetchone()[0]))
    poller.poll_once(now=T)
    assert [(r["rule_name"], r["event"], r["server_id"]) for r in conn.execute("SELECT * FROM alert_events")] == \
        [("Server unreachable", "firing", a)]
    assert seen == [1] and not poller._conn.in_transaction  # already committed when _renew_certs ran


def test_alerting_error_does_not_break_poll_cycle(poller, servers, agents, conn, monkeypatch, caplog):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T)]})

    def boom(c, now, *_):
        c.execute("INSERT INTO alert_events (ts, rule_name, server_name, key, event) VALUES (?, 'r', 's', '{}', "
                  "'firing')", (now,))
        raise RuntimeError("secret text")
    monkeypatch.setattr(alerting, "run", boom)
    with caplog.at_level("ERROR", logger="moni.poller"):
        poller.poll_once(now=T)
    assert servers.get(a).status == "ok" and count_raw_points(conn, a, M) == 1
    assert "Alert evaluation failed (RuntimeError)" in caplog.text and "secret text" not in caplog.text
    assert conn.execute("SELECT COUNT(*) FROM alert_events").fetchone()[0] == 0 and not poller._conn.in_transaction


def test_alerting_lock_timeout_does_not_escape_poll_cycle(poller, servers, agents, conn, settings, caplog):  # P5-R19
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T)]})
    other = db.connect(settings.db_path)
    poller._conn = db.connect(settings.db_path)
    poller._conn.execute("PRAGMA busy_timeout=50")

    class LockAfterWrite(threading.Event):  # locks between the cycle's commit and _alerts
        def is_set(self):
            c = poller._conn
            if c.total_changes and not c.in_transaction and not other.in_transaction:
                other.execute("BEGIN IMMEDIATE")
            return super().is_set()
    poller._stop = LockAfterWrite()
    renewed = []
    poller._renew_certs = renewed.append
    try:
        with caplog.at_level("ERROR", logger="moni.poller"):
            poller.poll_once(now=T)
    finally:
        other.rollback()
        other.close()
    assert renewed == [T] and servers.get(a).status == "ok" and not poller._conn.in_transaction
    assert "Alert evaluation failed (OperationalError)" in caplog.text and "Traceback" not in caplog.text


def test_maintenance_purges_sessions_and_old_audit(poller, conn, settings):  # D4/D10
    from moni.auth import audit
    from moni.auth.sessions import SessionStore
    conn.execute("INSERT INTO users (id, email, role, kind, created_at) VALUES (1, 'a@b.de', 'admin', 'local', ?)", (T,))
    conn.commit()
    st = SessionStore(conn, settings)
    st.create(1, "full", T - 13 * 3600, None)           # older than 12 h: expired
    fresh, plain = st.create(1, "full", T - 10, None)
    audit.record(conn, "x", "old", now=T - 366 * 86400)
    audit.record(conn, "x", "frisch", now=T - 86400)
    poller.poll_once(now=T)
    assert [r[0] for r in conn.execute("SELECT id_hash FROM sessions")] == [fresh.id_hash]
    assert [r[0] for r in conn.execute("SELECT action FROM audit_log")] == ["frisch"]


def test_start_stop_thread(settings, box, servers):
    p = Poller(settings, box, StubCollector())
    p.start()
    first = p._thread
    p.start()  # idempotent
    assert p._thread is first and first.is_alive()
    p.stop()
    assert not first.is_alive()


# --- AgentClient against real HTTP servers --------------------------------

class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        routes = {"/ok": (200, b'{"a": 1}'), "/redirect": (302, b""), "/broken": (200, b"{nope"),
                  "/list": (200, b"[1]"), "/big": (200, b'{"x": "' + b"a" * 2000 + b'"}'), "/fail": (500, b"secret body"),
                  "/forbidden": (403, b""), "/slow": None, "/empty": (204, b"")}
        if self.path.startswith("/trickle/"):  # headers right away, body 1 byte per 0.2 s
            self.send_response(200)
            self.send_header("Content-Length", "100")
            self.end_headers()
            try:
                for _ in range(100):
                    self.wfile.write(b" ")
                    self.wfile.flush()
                    time.sleep(0.2)
            except OSError:
                pass
            return
        if self.path == "/ua":
            r = (200, json.dumps({"ua": self.headers.get("User-Agent")}).encode())
        elif self.path.startswith("/good/"):
            r = (200, json.dumps(snap(int(time.time())) if self.path.endswith("/snapshot") else {}).encode())
        else:
            r = routes.get(self.path.split("?")[0], (404, b""))
        if r is None:
            time.sleep(1)
            r = (200, b"{}")
        self.send_response(r[0])
        if r[0] == 302:
            self.send_header("Location", "http://evil.example.org/x")
        self.send_header("Content-Length", str(len(r[1])))
        self.end_headers()
        self.wfile.write(r[1])

    do_POST = do_DELETE = do_GET


@pytest.fixture
def http_url():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    t = threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/"
    srv.shutdown()
    srv.server_close()
    t.join(5)


@pytest.mark.parametrize("path,message,fatal", [
    ("/redirect", "Agent responds with HTTP 302", False),
    ("/broken", "Invalid response from the agent", False),
    ("/list", "Invalid response from the agent", False),
    ("/big", "Invalid response from the agent", False),
    ("/fail", "Agent responds with HTTP 500", False),
    ("/forbidden", "Agent rejects the token", True),
    ("/slow", "Agent unreachable", False),
])
def test_agent_client_errors(http_url, monkeypatch, path, message, fatal):
    monkeypatch.setattr(pmod, "_MAX_BYTES", 1000)
    with pytest.raises(AgentError) as e:
        AgentClient(http_url, "secret-token", {"X-A": "secret-header"}, 0.3).get(path)
    assert e.value.message == message and e.value.fatal is fatal
    assert e.value.__context__ is None and "secret" not in repr(e.value) + str(e.value)


def test_agent_client_sends_own_user_agent(http_url):
    from moni import __version__
    # without its own User-Agent, Cloudflare (Browser Integrity Check) blocks the poll with error 1010
    assert AgentClient(http_url, "t", {}, 2).get("/ua") == {"ua": f"moni/{__version__}"}
    assert AgentClient(http_url, "t", {"User-Agent": "eigener"}, 2).get("/ua") == {"ua": "eigener"}


def test_agent_client_ok_and_unreachable(http_url):
    assert AgentClient(http_url, "t", {}, 2).get("/ok", {"since": "x"}) == {"a": 1}
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]  # bound, but no listen -> refused or timeout
        with pytest.raises(AgentError) as e:
            AgentClient(f"http://127.0.0.1:{port}", "t", {}, 0.3).get("/ok")
    assert e.value.message == "Agent unreachable"


def test_agent_client_rejects_non_http_scheme():
    with pytest.raises(AgentError):
        AgentClient("file:///etc", "t", {}, 1).get("/passwd")


def test_real_agent_roundtrip(tmp_path, monkeypatch):  # integration over HTTP, the header arrives
    import uvicorn
    from moni import collector as cmod
    from moni.app import create_app
    from moni.auth.tokens import TokenStore
    from moni.collector import Collector

    s = Settings.from_env({"MONI_DATA_DIR": str(tmp_path), "MONI_TLS": "off"})
    col = Collector(s, client=object())
    monkeypatch.setattr(cmod, "read_raw", lambda *_: raw(datetime.now(timezone.utc)))
    col.collect_once()
    _, plain = TokenStore(tmp_path / "tokens.json").create("manager")
    app = create_app(s, col)
    seen = {}

    @app.middleware("http")
    async def grab(request, call_next):
        seen.update(request.headers)
        return await call_next(request)

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=sock.getsockname()[1], log_level="warning"))
    t = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    t.start()
    try:
        deadline = time.monotonic() + 5
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.02)
        assert server.started
        url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
        got = AgentClient(url, plain, {"X-Moni-Test": "hello"}, 5).get("/api/v1/snapshot")
        assert got == col.latest() and got["schema_version"] == 1
        assert seen["x-moni-test"] == "hello" and seen["authorization"] == f"Bearer {plain}"
        with pytest.raises(AgentError) as e:
            AgentClient(url, "moni_00000000_wrong", {}, 5).get("/api/v1/snapshot")
        assert e.value.fatal and e.value.message == "Agent rejects the token"
    finally:
        server.should_exit = True
        t.join(5)
        sock.close()
    assert not t.is_alive()


def test_fetch_new_drops_known_and_duplicates(agents):
    agents.scripts["u"] = {"/api/v1/history": [{"points": [snap(T - 15), snap(T), snap(T + 15), snap(T + 300)]}],
                           "/api/v1/snapshot": [snap(T + 300)]}
    got = pmod.fetch_new(agents.factory("u", "t", {}, 1), T, T + 300, 15)
    assert [s["timestamp"] for s in got] == [snap(T + 15)["timestamp"], snap(T + 300)["timestamp"]]


def test_server_deleted_during_fetch_does_not_break_cycle(poller, servers, agents, settings, conn):
    def deleted():
        c = db.connect(settings.db_path)  # worker thread: own connection, like the later API
        try:
            with c:
                c.execute("DELETE FROM servers WHERE name IN ('a', 'c')")
        finally:
            c.close()
        return snap(T)

    a = add(servers, agents, "a", {"/api/v1/snapshot": [deleted]})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T)]})
    add(servers, agents, "c", {"/api/v1/snapshot": [AgentError("Agent unreachable")]})
    poller.poll_once(now=T)
    assert servers.get(a) is None and servers.get(b).status == "ok" and count_raw_points(conn, b, M) == 1


def test_trickling_agent_hits_total_deadline_and_others_are_written(http_url, tmp_path, conn, servers):  # Fix 1
    t0 = time.monotonic()
    with pytest.raises(AgentError) as e:
        AgentClient(http_url + "trickle", "t", {}, 1).get("/x")
    assert e.value.message == "Agent unreachable" and time.monotonic() - t0 < 1.6
    a = servers.add("a", http_url + "trickle", "t").id
    b = servers.add("b", http_url + "good", "t").id
    s = Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": "x", "MONI_DATA_DIR": str(tmp_path),
                           "MONI_POLL_TIMEOUT": "1"})
    p = Poller(s, servers._box, StubCollector())
    try:
        p.poll_once(int(time.time()))
    finally:
        p.close()
    assert servers.get(a).last_error == "Agent unreachable" and servers.get(b).status == "ok"


def test_hanging_fetch_does_not_block_cycle(settings, box, servers, agents, monkeypatch):  # Fix 1
    release = threading.Event()
    monkeypatch.setattr(pmod, "_GRACE", 0)
    s = Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": settings.secret_key,
                           "MONI_DATA_DIR": settings.data_dir, "MONI_POLL_TIMEOUT": "0.1"})
    a = add(servers, agents, "a", {"/api/v1/snapshot": [lambda: release.wait(5) and snap(T)]})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T)]})
    p = Poller(s, box, StubCollector(), client_factory=agents.factory)
    try:
        t0 = time.monotonic()
        p.poll_once(now=T)
        assert time.monotonic() - t0 < 2
    finally:
        release.set()
        p.close()
    assert servers.get(a).last_error == "Agent unreachable" and servers.get(b).status == "ok"


def test_failed_history_still_stores_snapshot(poller, servers, agents, conn, caplog):  # Fix 3
    a = add(servers, agents, "a", {"/api/v1/history": [AgentError("Invalid response from the agent")],
                                   "/api/v1/snapshot": [snap(T + 300)]})
    servers.record_success(a, T, T, "{}", None)
    with caplog.at_level("INFO", logger="moni.poller"):
        poller.poll_once(now=T + 300)
    g = servers.get(a)
    assert g.status == "ok" and g.last_ts == T + 300 and count_raw_points(conn, a, M) == 1
    assert "Gap filling skipped" in caplog.text and "tok-a" not in caplog.text


def test_fatal_history_error_still_fatal(poller, servers, agents):
    a = add(servers, agents, "a", {"/api/v1/history": [AgentError("Agent rejects the token", fatal=True)]})
    servers.record_success(a, T, T, "{}", None)
    poller.poll_once(now=T + 300)
    assert servers.get(a).status == "error"


def test_corrupt_credentials_row_marks_only_that_server(poller, servers, agents, conn, box):
    a = add(servers, agents, "a", {})
    c = add(servers, agents, "c", {})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T)]})
    conn.execute("UPDATE servers SET headers_enc=? WHERE id=?", (box.encrypt("{broken"), a))
    conn.execute("UPDATE servers SET headers_enc=? WHERE id=?", (box.encrypt("[1]"), c))
    conn.commit()
    poller.poll_once(now=T)
    for sid in (a, c):
        assert servers.get(sid).status == "error" and servers.get(sid).last_error == "Credentials cannot be decrypted"
    assert servers.get(b).status == "ok"


def test_proxy_env_is_ignored(http_url):  # P2-R6
    # own process: the opener is created at import, so the environment must be set before.
    import os
    import subprocess
    import sys
    env = {k: v for k, v in os.environ.items() if k.lower() != "no_proxy"}
    env.update({k: "http://127.0.0.1:9" for k in ("HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy")})
    code = ("import sys; from moni.manager.poller import AgentClient; "
            "assert AgentClient(sys.argv[1], 't', {}, 2).get('/ok') == {'a': 1}")
    r = subprocess.run([sys.executable, "-c", code, http_url], env=env, cwd=os.path.dirname(os.path.dirname(__file__)),
                       capture_output=True, text=True, timeout=20)
    assert r.returncode == 0, r.stderr[-500:]


def test_stop_between_fetch_and_write_skips_writing(poller, servers, agents):
    def stop_then_snap():
        poller._stop.set()
        return snap(T)

    a = add(servers, agents, "a", {"/api/v1/snapshot": [stop_then_snap]})
    poller.poll_once(now=T)
    assert servers.get(a).status == "unknown" and servers.get(a).last_ts is None


def test_info_failure_not_retried_every_cycle(poller, servers, agents):
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T), snap(T + 15), snap(T + 300)],
                                   "/api/v1/history": [{"points": []}],
                                   "/api/v1/info": [AgentError("Agent responds with HTTP 404"), {"version": "x"}]})
    for now in (T, T + 15, T + 300):
        poller.poll_once(now=now)
    assert [p for _, p, _ in agents.calls].count("/api/v1/info") == 2
    assert servers.get(a).status == "ok"


def test_warning_logged_only_on_status_change(poller, servers, agents, caplog):
    add(servers, agents, "a", {"/api/v1/snapshot": [AgentError("Agent unreachable")] * 5})
    with caplog.at_level("DEBUG", logger="moni.poller"):
        for i in range(5):
            poller.poll_once(now=T + 15 * i)
    warnings = [r.getMessage() for r in caplog.records if r.levelname == "WARNING" and r.name == "moni.poller"]  # the D5 warning at creation does not count
    assert warnings == ["Polling a failed: Agent unreachable (status unreachable)"]


# --- final review fix wave --------------------------------------------------

def test_extreme_values_do_not_stop_storage(poller, servers, agents, conn):  # Final 1a
    big = 1.7e308
    pts = [snap(T, big), snap(T + 15, big), snap(T + 60, -big), snap(T + 75, -big)]
    a = add(servers, agents, "a", {"/api/v1/history": [{"points": pts}], "/api/v1/snapshot": [snap(T + 3600)]})
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T + 3600, cpu=2.0)]})
    servers.record_success(a, T - 15, T - 15, "{}", None)
    poller.poll_once(now=T + 3600)
    assert servers.get(a).status == "ok" and servers.get(b).status == "ok"
    assert count_raw_points(conn, a, M) == 1 and count_raw_points(conn, b, M) == 1
    assert conn.execute("SELECT value FROM meta WHERE key='rollup_1h_until'").fetchone()[0] == str(T + 3600)


def test_failed_maintenance_keeps_server_writes_and_retries(poller, servers, agents, conn, caplog):  # Final 1b
    b = add(servers, agents, "b", {"/api/v1/snapshot": [snap(T + 3600), snap(T + 3615)]})
    sid = conn.execute("INSERT INTO series (server_id, name, labels) VALUES (?, 'x', '[]')", (b,)).lastrowid
    conn.executemany("INSERT INTO samples_raw VALUES (?, ?, ?)",  # an write_snapshots vorbei: AVG ±inf, Stunde NaN
                     [(sid, T, 1.7e308), (sid, T + 1, 1.7e308), (sid, T + 60, -1.7e308), (sid, T + 61, -1.7e308)])
    conn.commit()
    with caplog.at_level("ERROR", logger="moni.poller"):
        poller.poll_once(now=T + 3600)
    assert servers.get(b).status == "ok" and count_raw_points(conn, b, M) == 1
    assert "Downsampling failed" in caplog.text and poller._last_maintenance is None
    conn.execute("DELETE FROM samples_raw WHERE series_id=?", (sid,))
    conn.commit()
    poller.poll_once(now=T + 3615)  # the next cycle tries again
    assert poller._last_maintenance == T + 3615 and not conn.in_transaction


class ClockAgent:
    """Agent with a 15 s tick: points at T, T+15, … up to `now`."""

    def __init__(self):
        self.now = T

    def get(self, path, params=None):
        pts = [snap(t) for t in range(T, self.now + 1, 15)]
        if path == "/api/v1/history":
            since = int(datetime.fromisoformat(params["since"]).timestamp())
            return {"points": [p for p in pts if pmod._ts(p) > since]}
        return pts[-1] if path == "/api/v1/snapshot" else {}


def test_slow_poll_cycle_loses_no_remote_points(settings, box, servers, conn):  # Final 2
    agent = ClockAgent()
    a = servers.add("a", "https://a.example.org", "t").id
    p = Poller(settings, box, StubCollector(), client_factory=lambda *x: agent)
    try:
        for now in range(T, T + 301, 20):  # poll every 20 s against a 15 s agent
            agent.now = now
            p.poll_once(now=now)
    finally:
        p.close()
    assert count_raw_points(conn, a, M) == len(range(T, T + 301, 15))


def test_slow_poll_cycle_loses_no_local_points(settings, box, servers, conn, monkeypatch):  # Final 2
    from moni import collector as cmod
    from moni.collector import Collector
    clock = [T]
    monkeypatch.setattr(cmod, "read_raw", lambda *_: raw(datetime.fromtimestamp(clock[0], timezone.utc)))
    col = Collector(settings, client=object())
    loc = servers.ensure_local("pi").id
    p = Poller(settings, box, col)
    try:
        for now in range(T, T + 301, 5):
            clock[0] = now
            if now % 15 == 0:
                col.collect_once()
            if now % 20 == 0:
                p.poll_once(now=now)
    finally:
        p.close()
    n = conn.execute("SELECT COUNT(DISTINCT r.ts) FROM samples_raw r JOIN series s ON s.id = r.series_id "
                     "WHERE s.server_id=?", (loc,)).fetchone()[0]
    assert n == len(range(T, T + 301, 15))


def test_more_servers_than_old_pool_all_contacted(poller, servers, agents):  # Final 4
    n = 12
    together = threading.Barrier(n, timeout=3)  # only reachable if all run at the same time

    def ok():
        together.wait()
        return snap(T)

    ids = [add(servers, agents, f"s{i}", {"/api/v1/snapshot": [ok]}) for i in range(n)]
    poller.poll_once(now=T)
    assert [servers.get(i).status for i in ids] == ["ok"] * n


def test_nan_snapshot_keeps_previous_json(poller, servers, agents, conn, caplog):  # Final 8
    bad = snap(T + 15, cpu=float("nan"))
    bad["host"]["uptime_seconds"] = 5.0
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T), bad]})
    poller.poll_once(now=T)
    with caplog.at_level("WARNING", logger="moni.poller"):
        poller.poll_once(now=T + 15)
    stored = conn.execute("SELECT last_snapshot FROM servers WHERE id=?", (a,)).fetchone()[0]
    assert json.loads(stored, parse_constant=lambda c: pytest.fail(c)) == snap(T)
    assert servers.get(a).last_ts == T + 15 and count_raw_points(conn, a, "moni_host_uptime_seconds") == 1
    assert "cannot be stored as JSON" in caplog.text


# --- mTLS servers (package 4) -------------------------------------------------

class _Pki:
    def __init__(self, ctx=None, error=None):
        self.ctx, self.error = ctx, error

    def client_context(self):
        if self.error:
            raise self.error
        return self.ctx

    def ensure(self, now):
        pass


def _mtls_factory(agents, made):
    def factory(url, token, headers, timeout, ssl_context=None):
        made.append((url, token, headers, ssl_context))
        return FakeClient(agents, url)
    return factory


def test_mtls_server_polled_with_client_context_and_no_token(settings, box, servers, agents, local_collector):
    sid = servers.add_mtls("pi", "https://pi.example", T + 90 * 86400).id
    tid = add(servers, agents, "tok", {"/api/v1/snapshot": [snap(T)]})
    agents.scripts["https://pi.example"] = {"/api/v1/snapshot": [snap(T)]}
    ctx, made = object(), []
    p = Poller(settings, box, local_collector, client_factory=_mtls_factory(agents, made), pki=_Pki(ctx))
    p.poll_once(now=T)
    p.close()
    assert ("https://pi.example", "", {}, ctx) in made
    assert ("https://tok.example.org", "tok-tok", {}, None) in made  # token server: no Moni context
    assert servers.get(sid).status == "ok" and servers.get(tid).status == "ok"


@pytest.mark.parametrize("pki", [None, _Pki(error=pmod.SecretError("Secret cannot be decrypted")),
                                 _Pki(error=OSError("broken"))])
def test_mtls_server_without_usable_client_cert_is_error(settings, box, servers, agents, local_collector, pki):
    sid = servers.add_mtls("pi", "https://pi.example", T + 90 * 86400).id
    made = []
    p = Poller(settings, box, local_collector, client_factory=_mtls_factory(agents, made), pki=pki)
    p.poll_once(now=T)
    p.close()
    s = servers.get(sid)
    assert made == [] and (s.status, s.last_error) == ("error", "Client certificate not available")


# --- AgentClient: POST/DELETE and TLS aborts (task 5, P4-R4a) ---------------

def test_agent_client_post_and_delete(http_url):
    c = AgentClient(http_url, "secret-token", {}, 2)
    assert c.post("/ok", {"x": 1}) == {"a": 1}
    assert c.post("/empty", {}) is None and c.delete("/empty") is None
    for call, message in ((lambda: c.post("/redirect", {}), "Agent responds with HTTP 302"),
                          (lambda: c.delete("/fail"), "Agent responds with HTTP 500"),
                          (lambda: c.post("/broken", {}), "Invalid response from the agent")):
        with pytest.raises(AgentError) as e:
            call()
        assert (e.value.message, e.value.fatal, e.value.__context__) == (message, False, None)


def test_agent_client_get_list_only_when_asked(http_url):
    c = AgentClient(http_url, "t", {}, 2)
    assert c.get("/list", expect=list) == [1]
    with pytest.raises(AgentError, match="Invalid response"):
        c.get("/list")


@pytest.mark.parametrize("exc,message,fatal", [
    (pmod.ssl.SSLEOFError(8, "EOF"), "Agent unreachable", False),
    (pmod.ssl.SSLZeroReturnError(6, "zero"), "Agent unreachable", False),
    (pmod.urllib.error.URLError(pmod.ssl.SSLEOFError(8, "EOF")), "Agent unreachable", False),
    (pmod.urllib.error.URLError(pmod.ssl.SSLZeroReturnError(6, "zero")), "Agent unreachable", False),
    (pmod.ssl.SSLCertVerificationError(1, "verify"), "Agent TLS verification failed", True),
    (pmod.urllib.error.URLError(pmod.ssl.SSLCertVerificationError(1, "verify")), "Agent TLS verification failed", True),
    (pmod.ssl.SSLError(1, "[SSL: TLSV1_ALERT_UNKNOWN_CA] alert"), "Agent TLS verification failed", True),
])
def test_tls_abort_is_unreachable_only_verification_is_fatal(exc, message, fatal):
    c = AgentClient("https://pi.example", "", {}, 1, ssl_context=pmod.pki.client_context(None))

    def boom(*a, **kw):
        raise exc
    c._opener.open = boom
    for call in (lambda: c.get("/x"), lambda: c.post("/x", {}), lambda: c.delete("/x")):
        with pytest.raises(AgentError) as e:
            call()
        assert (e.value.message, e.value.fatal, e.value.__context__) == (message, fatal, None)


# --- certificate renewal against a real agent (task 5, D1) -------------------

def _at(ts):
    return datetime.fromtimestamp(ts, timezone.utc)


class Clock:
    now = 0

    def set(self, ts):
        self.now = int(ts)


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def paired_env(agent_tls_server, tmp_path, settings, box, servers, conn, monkeypatch):
    """Paired 61 days ago: the agent certificate now has 29 days left (real clock, TLS)."""
    from types import SimpleNamespace

    from moni import collector as cmod
    from moni.manager import pairing
    from moni.manager.ca import ManagerPki
    real = int(time.time())
    mp = ManagerPki(tmp_path / "mgr", box)
    mp.ensure(_at(real))
    exp = pairing.pair(agent_tls_server.url, agent_tls_server.code, mp, _at(real - 61 * 86400), 5)
    sid = servers.add_mtls("pi", agent_tls_server.url, exp).id
    monkeypatch.setattr(cmod, "read_raw", lambda *_: raw(datetime.now(timezone.utc)))
    agent_tls_server.app.state.collector.collect_once()
    csrs = []
    real_csr = agent_tls_server.state.new_csr
    monkeypatch.setattr(agent_tls_server.state, "new_csr", lambda: csrs.append(1) or real_csr())
    p = Poller(settings, box, StubCollector(), pki=mp)
    yield SimpleNamespace(poller=p, pki=mp, cert_not_after=exp, agent=agent_tls_server, agent_state=agent_tls_server.state,
                          server=lambda: servers.get(sid), real=real, csrs=csrs,
                          tried=lambda: conn.execute("SELECT cert_renew_tried FROM servers WHERE id=?", (sid,)).fetchone()[0])
    p.stop()
    p.close()


def test_renewal_when_30_days_left(paired_env, clock):
    clock.set(paired_env.cert_not_after - 29 * 86400)
    paired_env.poller.poll_once(clock.now)
    assert paired_env.server().cert_not_after > paired_env.cert_not_after
    assert paired_env.agent_state.cert_not_after.timestamp() == paired_env.server().cert_not_after
    assert paired_env.server().cert_not_after - clock.now > 89 * 86400 and paired_env.tried() is None
    assert paired_env.server().status == "ok" and paired_env.csrs == [1]
    from moni.auth import audit
    e = audit.entries(paired_env.poller._conn, category="servers")[0]
    assert (e["actor"], e["action"], e["target"]) == ("system", "agent_cert.renewed", "pi") and e["details"]["until"]
    paired_env.poller.poll_once(clock.now + 15)  # new certificate: no further attempt, polling works
    assert paired_env.csrs == [1] and paired_env.server().failures == 0


def test_no_renewal_with_31_days_left(paired_env, clock):
    clock.set(paired_env.cert_not_after - 31 * 86400)
    paired_env.poller.poll_once(clock.now)
    assert paired_env.csrs == [] and paired_env.tried() is None
    assert paired_env.server().cert_not_after == paired_env.cert_not_after
    assert paired_env.agent_state.cert_not_after.timestamp() == paired_env.cert_not_after


def test_renewal_failure_keeps_old_cert_and_retries_hourly(paired_env, clock, monkeypatch, caplog):
    from fastapi import HTTPException

    def broken():
        paired_env.csrs.append(1)
        raise HTTPException(500, "secret-content")
    monkeypatch.setattr(paired_env.agent_state, "new_csr", broken)
    clock.set(paired_env.real)
    paired_env.poller.poll_once(clock.now)
    assert paired_env.csrs == [1] and paired_env.tried() == clock.now
    assert paired_env.server().cert_not_after == paired_env.cert_not_after
    assert paired_env.agent_state.cert_not_after.timestamp() == paired_env.cert_not_after
    assert "Certificate for pi could not be renewed: Agent responds with HTTP 500" in [
        r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert "secret-content" not in caplog.text
    from moni.auth import audit
    e = audit.entries(paired_env.poller._conn)[0]
    assert (e["action"], e["target"], e["details"]) == ("agent_cert.renewal_failed", "pi", {"reason": "Agent responds with HTTP 500"})
    assert "secret-content" not in str(e)
    paired_env.poller.poll_once(clock.now + 1800)  # after 30 min: no attempt
    assert paired_env.csrs == [1] and paired_env.tried() == clock.now
    paired_env.poller.poll_once(clock.now + 3660)  # after 61 min: again
    assert paired_env.csrs == [1, 1] and paired_env.tried() == clock.now + 3660


def test_client_cert_renewed_without_restart(paired_env, clock):
    from moni import pki
    mp, real = paired_env.pki, paired_env.real
    (mp.dir / "client.crt").unlink()
    mp.ensure(_at(real - 306 * 86400))  # client certificate with 59 days left
    old_crt, old_ctx = (mp.dir / "client.crt").read_bytes(), mp.client_context()
    assert 58 < pki.days_left(pki.load_cert(old_crt), _at(real)) < 60
    clock.set(real)
    paired_env.poller.poll_once(clock.now)
    assert paired_env.server().status == "ok"
    new_crt = (mp.dir / "client.crt").read_bytes()
    assert new_crt != old_crt and pki.days_left(pki.load_cert(new_crt), _at(real)) > 364
    new_ctx = mp.client_context()
    assert new_ctx is not old_ctx
    assert AgentClient(paired_env.agent.url, "", {}, 5, ssl_context=new_ctx).get("/api/v1/info")["paired"] is True
    paired_env.poller.poll_once(clock.now + 15)  # the same poller, without restart, with a new context
    assert paired_env.server().failures == 0 and paired_env.server().last_error is None


def test_client_cert_checked_at_most_hourly(paired_env, clock, monkeypatch):
    calls = []
    monkeypatch.setattr(paired_env.pki, "ensure", lambda now: calls.append(int(now.timestamp())))
    clock.set(paired_env.cert_not_after - 31 * 86400)
    for dt in (0, 15, 3599, 3600):
        paired_env.poller.poll_once(clock.now + dt)
    assert calls == [clock.now, clock.now + 3600]


def test_expired_agent_cert_sets_status_error(paired_env, clock):
    from moni import pki
    st, real = paired_env.agent_state, paired_env.real
    csr = pki.make_csr(pki.load_key((st.dir / "key.pem").read_bytes()), "moni-agent")
    (st.dir / "cert.pem").write_bytes(paired_env.pki.agent_signer()(csr, "127.0.0.1", _at(real - 100 * 86400)))
    st._load()  # like an agent whose certificate expired 10 days ago
    clock.set(real)
    paired_env.poller.poll_once(clock.now)
    s = paired_env.server()
    assert (s.status, s.last_error) == ("error", "Agent TLS verification failed")
    assert paired_env.csrs == [] and paired_env.tried() == clock.now  # renewal fails the TLS check as well


def test_renewal_runs_after_cycle_commit(paired_env, clock, monkeypatch):
    """Never network while the write lock is held: during renewal the DB is free."""
    from moni.manager import pairing
    seen = []
    real_renew = pairing.renew

    def spy(client, url, mp, now):
        seen.append(paired_env.poller._conn.in_transaction)
        return real_renew(client, url, mp, now)
    monkeypatch.setattr(pairing, "renew", spy)
    clock.set(paired_env.real)
    paired_env.poller.poll_once(clock.now)
    assert seen == [False]


# --- manager HTTPS certificate (D7) ---------------------------------------------

@pytest.fixture
def https_env(tmp_path, monkeypatch):
    """Manager with tls=on, real PKI and a recorded `nginx -s reload`."""
    import subprocess
    from types import SimpleNamespace

    from moni.manager.ca import ManagerPki
    s = Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": generate_key(), "MONI_DATA_DIR": str(tmp_path),
                           "MONI_MANAGER_HOSTNAMES": "moni.example.org,localhost"})
    db.migrate(s.db_path)
    box = SecretBox(s.secret_key)
    mp = ManagerPki(tmp_path, box)
    mp.ensure(_at(T))
    runs, rc = [], [0]

    def run(cmd, **kw):
        runs.append((cmd, kw))
        return subprocess.CompletedProcess(cmd, rc[0], stdout=b"secret-output", stderr=b"secret-output")
    monkeypatch.setattr(pmod.subprocess, "run", run)
    p = Poller(s, box, StubCollector(), pki=mp)
    yield SimpleNamespace(poller=p, pki=mp, runs=runs, rc=rc, crt=lambda: (tmp_path / "tls" / "https.crt").read_bytes())
    p.close()


_RELOAD = (["nginx", "-s", "reload"], {"timeout": 10, "check": False, "capture_output": True})


def test_https_checked_daily_and_nginx_reloaded_only_on_change(https_env):
    https_env.pki.ensure_https(("moni.example.org", "localhost"), _at(T))  # like `tls init` at start
    first = https_env.crt()
    https_env.poller.poll_once(T)
    assert https_env.runs == [] and https_env.crt() == first  # valid: nothing to do
    https_env.poller.poll_once(T + 368 * 86400)  # 29 days left
    assert https_env.runs == [_RELOAD] and https_env.crt() != first
    second = https_env.crt()
    https_env.poller.poll_once(T + 368 * 86400 + 86399)  # within 24 h: no check
    https_env.poller.poll_once(T + 368 * 86400 + 86400)  # check, but valid
    assert https_env.runs == [_RELOAD] and https_env.crt() == second


def test_https_check_skipped_more_than_daily(https_env, monkeypatch):
    calls = []
    monkeypatch.setattr(https_env.pki, "ensure_https", lambda hosts, now: calls.append((hosts, int(now.timestamp()))))
    for dt in (0, 15, 3600, 86399, 86400):
        https_env.poller.poll_once(T + dt)
    assert calls == [(("moni.example.org", "localhost"), T), (("moni.example.org", "localhost"), T + 86400)]
    assert https_env.runs == []  # ensure_https returned nothing true


def test_nginx_reload_failure_logged_without_output(https_env, caplog):
    https_env.rc[0] = 1
    https_env.poller.poll_once(T)  # no certificate yet: newly written, reload fails
    assert https_env.runs == [_RELOAD]
    assert [r.getMessage() for r in caplog.records if r.levelname == "WARNING"] == [
        "nginx -s reload failed (exit code 1)"]
    assert "secret-output" not in caplog.text


def test_https_error_logged_and_cycle_continues(https_env, monkeypatch, caplog):
    import subprocess

    def boom(cmd, **kw):
        raise subprocess.TimeoutExpired(cmd, 10)
    monkeypatch.setattr(pmod.subprocess, "run", boom)
    https_env.poller.poll_once(T)
    assert "nginx -s reload failed (TimeoutExpired)" in caplog.text
    monkeypatch.setattr(https_env.pki, "ensure_https", lambda hosts, now: (_ for _ in ()).throw(OSError("x")))
    https_env.poller.poll_once(T + 86400)
    assert "Manager HTTPS certificate cannot be renewed (OSError)" in caplog.text


def test_ca_half_state_logs_fixed_text(https_env, caplog):  # P4-R5 also during operation
    (https_env.pki.dir / "ca.crt").unlink()
    https_env.poller.poll_once(T)
    assert ("Manager client certificate cannot be renewed (CA files incomplete (ca.crt or ca.key.enc missing) "
            "– restore the backup or delete both to create a new CA (all pairings are lost))"
            ) in [r.getMessage() for r in caplog.records if r.levelname == "ERROR"]


def test_client_cert_error_other_than_runtime_logs_type_only(https_env, monkeypatch, caplog):
    monkeypatch.setattr(https_env.pki, "ensure", lambda now: (_ for _ in ()).throw(OSError("/secret/path")))
    https_env.poller.poll_once(T)
    assert "Manager client certificate cannot be renewed (OSError)" in caplog.text and "secret/path" not in caplog.text


def test_no_https_check_in_proxy_mode(settings, box, monkeypatch, tmp_path):
    calls = []
    p = Poller(settings, box, StubCollector(), pki=type("P", (), {"ensure": lambda self, now: None,
                                                                    "ensure_https": lambda self, *a: calls.append(a)})())
    db.migrate(settings.db_path)
    try:
        p.poll_once(T)
    finally:
        p.close()
    assert calls == [] and settings.tls == "off"


def test_renew_respects_stop(paired_env, servers, monkeypatch):
    """_stop in the middle of renewal: no further agent call."""
    from moni.manager import pairing
    p = paired_env.poller
    p._conn = db.connect(p._settings.db_path)
    servers.add_mtls("zwei", "https://127.0.0.2:1", 1)
    calls = []

    def first(client, url, mp, now):
        calls.append(url)
        p._stop.set()
        raise OSError
    monkeypatch.setattr(pairing, "renew", first)
    p._renew_certs(paired_env.real)
    assert len(calls) == 1


def _errs(p, name):
    return p.stats.snapshot()["servers"][name]["errors"]


def test_store_side_failure_counts_as_error(poller, servers, agents):  # fix round 1
    a = add(servers, agents, "a", {"/api/v1/snapshot": [snap(T)]})
    poller.poll_once(now=T + 10 * 3600)  # timestamp implausible: the error arises only when storing
    assert servers.get(a).last_error == "Agent timestamp implausible" and _errs(poller, "a") == 1
    assert 'moni_manager_server_up{server="a"} 0' in selfmetrics.render(
        poller.stats.snapshot(), servers.list(), Path(poller._settings.db_path), "x")


def test_local_failure_counts_as_error(poller, servers, local_collector):  # fix round 1
    servers.ensure_local("local")
    poller.poll_once(now=int(time.time()) + 1000)  # collector without data: "no new data"
    assert _errs(poller, "local") == 1


def test_hung_worker_counts_one_error_and_late_finish_changes_nothing(settings, box, servers, agents, monkeypatch):
    release = threading.Event()
    monkeypatch.setattr(pmod, "_GRACE", 0)
    s = Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": settings.secret_key,
                           "MONI_DATA_DIR": settings.data_dir, "MONI_POLL_TIMEOUT": "0.1"})
    add(servers, agents, "a", {"/api/v1/snapshot": [lambda: release.wait(5) and snap(T)]})
    p = Poller(s, box, StubCollector(), client_factory=agents.factory)
    try:
        p.poll_once(now=T)
        before = p.stats.snapshot()["servers"]["a"]
        release.set()
        time.sleep(0.5)  # the straggler runs to completion
        assert before["errors"] == 1 and p.stats.snapshot()["servers"]["a"] == before
    finally:
        release.set()
        p.close()


def test_manager_cert_expiries_passed_to_alerting_and_cached(settings, box, monkeypatch):
    reads, seen = [], []

    class P:
        def ensure(self, now):
            pass

        def expiries(self, https):
            reads.append(https)
            return {"manager_client": T + 86400}

    monkeypatch.setattr(alerting, "run", lambda conn, now, certs=None: seen.append(certs) or 0)
    p = Poller(settings, box, StubCollector(), pki=P())
    db.migrate(settings.db_path)
    p._conn = db.connect(settings.db_path)
    try:
        assert p._cert_expiries(T) == {"manager_client": T + 86400}
        p._cert_expiries(T + 10)  # cached
        assert reads == [False]  # tls=off: no HTTPS certificate of its own
        p._alerts(T + pmod._CERTS_EVERY)
        assert reads == [False, False] and seen == [{"manager_client": T + 86400}]
    finally:
        p.close()
