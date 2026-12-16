"""Agent download with one-time enrollment token: manager routes, install scripts, self-registration of the agent."""
import asyncio
import base64
import json
import logging
import re
import shutil
import subprocess
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from moni import __version__, errors
from moni.agent import enroll as agent_enroll
from moni.auth.throttle import LoginThrottle
from moni.auth.tokens import TokenStore
from moni.config import Settings
from moni.manager import db, enroll
from moni.manager.api import router
from moni.manager.enroll_api import router as enroll_router
from moni.secretbox import SecretBox, generate_key

MANAGER = "https://moni.example.org:8443"
LINUX = {"name": "web-1", "url": "https://web-1.example.org:9811", "os": "linux", "manager_url": MANAGER}


@pytest.fixture
def api(tmp_path, manager_pki):
    d = tmp_path / "mgr"
    s = Settings.from_env({"MONI_DATA_DIR": str(d), "MONI_ROLE": "manager", "MONI_TLS": "off", "MONI_POLL_TIMEOUT": "5",
                           "MONI_SECRET_KEY": generate_key()})
    db.migrate(s.db_path)
    a = FastAPI()
    a.state.settings, a.state.tokens = s, TokenStore(d / "tokens.json")
    a.state.box, a.state.pki = SecretBox(generate_key()), manager_pki
    a.state.enroll_throttle = LoginThrottle(max_failures=10, window=900)
    errors.install(a)
    a.include_router(router)
    a.include_router(enroll_router)
    c = TestClient(a)
    c.headers["Authorization"] = f"Bearer {a.state.tokens.create('a', 'admin')[1]}"
    return c


def _sql(api, query, args=()):
    conn = db.connect(api.app.state.settings.db_path)
    try:
        with conn:
            return [tuple(r) for r in conn.execute(query, args)]
    finally:
        conn.close()


def _token(script: str) -> str:
    return re.search(r"MONI_ENROLL_TOKEN=([A-Za-z0-9_-]{43})\b", script)[1]


def _claim(api, token, code):
    return api.post("/api/v1/agent-enrollments/claim", json={"pairing_code": code},
                    headers={"X-Moni-Enroll-Token": token, "Authorization": ""})


# --- create, list, delete ---------------------------------------------------------------------------------------

def test_create_linux_returns_script_with_token_and_stores_only_the_hash(api, caplog):
    caplog.set_level(logging.DEBUG)
    r = api.post("/api/v1/agent-enrollments", json=LINUX)
    assert r.status_code == 201, r.text
    d = r.json()
    assert (d["name"], d["url"], d["os"], d["filename"]) == ("web-1", LINUX["url"], "linux", "install-moni-agent.sh")
    script, token = d["script"], _token(d["script"])
    assert len(token) == 43
    assert f"MONI_ENROLL_URL={MANAGER}\n" in script and "MONI_AGENT_PORT=9811\n" in script
    assert f"MONI_AGENT_IMAGE=ghcr.io/anonym-rgath/moni-agent:{__version__}\n" in script
    ca = next(line for line in script.splitlines() if line.startswith("MONI_ENROLL_CA="))[len("MONI_ENROLL_CA="):]
    assert base64.b64decode(ca) == api.app.state.pki.ca_pem
    assert "docker-socket-proxy:" in script and "MONI_ENROLL_TOKEN=${MONI_ENROLL_TOKEN:-}" in script  # compose embedded
    assert "{{" not in script
    listed = api.get("/api/v1/agent-enrollments").json()
    assert [(e["name"], e["os"]) for e in listed] == [("web-1", "linux")] and listed[0]["created_by"]
    assert "script" not in listed[0] and token not in json.dumps(listed)
    stored = _sql(api, "SELECT token_hash FROM agent_enrollments")[0][0]
    assert token.encode() not in stored and len(stored) == 32
    audit = _sql(api, "SELECT action, target, details FROM audit_log")
    assert [(a, t) for a, t, _ in audit] == [("agent_enrollment.created", "web-1")]
    assert json.loads(audit[0][2]) == {"url": LINUX["url"], "os": "linux", "manager_url": MANAGER}
    assert token not in caplog.text and token not in json.dumps(audit)


@pytest.mark.skipif(shutil.which("sh") is None, reason="needs sh")
def test_linux_script_is_valid_shell(api, tmp_path):
    script = api.post("/api/v1/agent-enrollments", json=LINUX).json()["script"]
    (tmp_path / "i.sh").write_text(script)
    assert subprocess.run(["sh", "-n", str(tmp_path / "i.sh")], capture_output=True).returncode == 0


def test_create_windows_script_downloads_matching_release(api):
    r = api.post("/api/v1/agent-enrollments", json={**LINUX, "os": "windows", "name": "Win Srv \"1\"$(x)"})
    assert r.status_code == 201, r.text
    d = r.json()
    script = d["script"]
    assert d["filename"] == "install-moni-agent.ps1"
    assert f"$Base = 'https://github.com/anonym-rgath/MONI/releases/download/v{__version__}'" in script
    assert "moni-agent-windows-amd64-$Version.zip" in script and "Get-FileHash" in script
    assert f"'MONI_ENROLL_TOKEN={_token(script)}'," in script
    assert "PublicUrl = 'https://web-1.example.org:9811'; Port = 9811" in script
    assert '"Win Srv _1__(x)"' in script and "$(x)" not in script  # the name cannot break out of its strings


@pytest.mark.parametrize("change,detail", [
    ({"manager_url": "http://moni.example.org"}, "Manager address must be https://host[:port]"),
    ({"manager_url": "https://moni.example.org/moni"}, "Manager address must be https://host[:port]"),
    ({"manager_url": "https://u@moni.example.org"}, "Manager address must be https://host[:port]"),
    ({"manager_url": "https://moni.example.org'$x"}, "Manager address must be https://host[:port]"),
    ({"url": "http://web-1.example.org:9810"}, "mTLS requires an https:// URL"),
    ({"url": "https://web-1.example.org:9810/x"}, "URL must not have a path for paired servers"),
    ({"url": "https://web-1.example.org:9810$x"}, "URL is invalid"),
    ({"name": ""}, "Name must be 1 to 64 characters long"),
])
def test_create_validates_before_storing(api, change, detail):
    r = api.post("/api/v1/agent-enrollments", json={**LINUX, **change})
    assert (r.status_code, r.json()["detail"]) == (422, detail)
    assert api.get("/api/v1/agent-enrollments").json() == []


@pytest.mark.parametrize("body", [{**LINUX, "os": "macos"}, {**LINUX, "extra": 1}, {"name": "x"}])
def test_create_rejects_bad_fields(api, body):
    assert api.post("/api/v1/agent-enrollments", json=body).status_code == 422


def test_create_refuses_taken_names(api):
    assert api.post("/api/v1/servers", json={"name": "pi", "url": "https://a", "token": "t"}).status_code == 201
    r = api.post("/api/v1/agent-enrollments", json={**LINUX, "name": "pi"})
    assert (r.status_code, r.json()["detail"]) == (422, "Name is already taken")
    assert api.post("/api/v1/agent-enrollments", json=LINUX).status_code == 201
    r = api.post("/api/v1/agent-enrollments", json=LINUX)
    assert (r.status_code, r.json()["detail"]) == (422, "An agent installation with this name is already waiting")


def test_delete_revokes_and_expired_disappear(api):
    first = api.post("/api/v1/agent-enrollments", json=LINUX).json()
    second = api.post("/api/v1/agent-enrollments", json={**LINUX, "name": "web-2"}).json()
    assert api.delete(f"/api/v1/agent-enrollments/{first['id']}").status_code == 204
    r = api.delete(f"/api/v1/agent-enrollments/{first['id']}")
    assert (r.status_code, r.json()["code"]) == (404, "enrollment_not_found")
    assert _claim(api, _token(first["script"]), "moni-pair-v1:" + "A" * 43 + ":" + "B" * 43).status_code == 401
    _sql(api, "UPDATE agent_enrollments SET expires_at=1 WHERE id=?", (second["id"],))
    assert api.get("/api/v1/agent-enrollments").json() == []
    assert [a for a, in _sql(api, "SELECT action FROM audit_log ORDER BY id")] == [
        "agent_enrollment.created", "agent_enrollment.created", "agent_enrollment.revoked"]


# --- claim --------------------------------------------------------------------------------------------------------

def _enroll_for(api, agent):
    r = api.post("/api/v1/agent-enrollments", json={**LINUX, "name": "pi", "url": agent.url})
    assert r.status_code == 201, r.text
    return _token(r.json()["script"])


def test_claim_pairs_agent_once(api, agent_tls_server, caplog):
    caplog.set_level(logging.DEBUG)
    token = _enroll_for(api, agent_tls_server)
    r = _claim(api, token, agent_tls_server.code)
    assert (r.status_code, r.json()) == (201, {"name": "pi"})
    assert agent_tls_server.state.paired
    servers = api.get("/api/v1/servers").json()
    assert [(s["name"], s["security"], s["url"]) for s in servers] == [("pi", "mtls", agent_tls_server.url)]
    assert api.get("/api/v1/agent-enrollments").json() == []
    actor, details = _sql(api, "SELECT actor, details FROM audit_log WHERE action='server.added'")[0]
    assert actor == "enrollment" and json.loads(details)["security"] == "mtls"
    r = _claim(api, token, agent_tls_server.code)
    assert (r.status_code, r.json()["code"]) == (401, "enroll_token_invalid")
    for secret in (token, agent_tls_server.code.split(":")[2]):
        assert secret not in caplog.text


def test_claim_refuses_code_with_url_and_broken_code(api, agent_tls_server):
    token = _enroll_for(api, agent_tls_server)
    r = _claim(api, token, agent_tls_server.code + ":https://evil.example.org:9810")
    assert (r.status_code, r.json()["detail"]) == (422, "Pairing code must not contain a URL")
    r = _claim(api, token, "broken")
    assert (r.status_code, r.json()["detail"]) == (422, "Pairing code is invalid")
    assert not agent_tls_server.state.paired and len(api.get("/api/v1/agent-enrollments").json()) == 1


def test_claim_while_another_claim_runs_is_409(api, agent_tls_server):
    token = _enroll_for(api, agent_tls_server)
    _sql(api, "UPDATE agent_enrollments SET claimed_at=strftime('%s','now')")
    r = _claim(api, token, agent_tls_server.code)
    assert (r.status_code, r.json()["code"]) == (409, "enroll_in_progress")
    _sql(api, f"UPDATE agent_enrollments SET claimed_at=strftime('%s','now') - {enroll.CLAIM_SECONDS}")
    assert _claim(api, token, agent_tls_server.code).status_code == 201  # a stale claim frees the enrollment


def test_failed_pairing_frees_the_enrollment(api, agent_tls_server):
    token = _enroll_for(api, agent_tls_server)
    bad = agent_tls_server.code.replace(agent_tls_server.fp, "A" * 43)
    r = _claim(api, token, bad)
    assert (r.status_code, r.json()["code"]) == (502, "pairing_failed")
    assert _sql(api, "SELECT claimed_at FROM agent_enrollments") == [(None,)]
    assert _claim(api, token, agent_tls_server.code).status_code == 201


def test_claim_without_or_with_wrong_token_is_throttled(api):
    code = "moni-pair-v1:" + "A" * 43 + ":" + "B" * 43
    r = api.post("/api/v1/agent-enrollments/claim", json={"pairing_code": code}, headers={"Authorization": ""})
    assert (r.status_code, r.json()["code"]) == (401, "enroll_token_invalid")
    for _ in range(9):
        assert _claim(api, "C" * 43, code).status_code == 401
    r = _claim(api, "C" * 43, code)
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0


def test_expired_token_is_refused(api, agent_tls_server):
    token = _enroll_for(api, agent_tls_server)
    _sql(api, "UPDATE agent_enrollments SET expires_at=1")
    assert _claim(api, token, agent_tls_server.code).status_code == 401
    assert not agent_tls_server.state.paired


# --- agent side ---------------------------------------------------------------------------------------------------

def _agent_settings(**env):
    return Settings.from_env({"MONI_ENROLL_URL": MANAGER, "MONI_ENROLL_TOKEN": "T" * 43, **env})


@pytest.mark.parametrize("env,error", [
    ({"MONI_ENROLL_URL": "http://moni.example.org"}, "MONI_ENROLL_URL must be https://host[:port]"),
    ({"MONI_ENROLL_TOKEN": "short"}, "MONI_ENROLL_TOKEN has an invalid format"),
    ({"MONI_ENROLL_TOKEN": ""}, "MONI_ENROLL_URL and MONI_ENROLL_TOKEN must be set together"),
    ({"MONI_ENROLL_CA": "not base64!"}, "MONI_ENROLL_CA must be a base64-encoded PEM certificate"),
])
def test_agent_settings_validation(env, error):
    with pytest.raises(ValueError, match=error.replace("[", r"\[").replace("]", r"\]")):
        _agent_settings(**env)


def test_agent_settings_repr_hides_token():
    s = _agent_settings()
    assert s.enroll_token == "T" * 43 and "T" * 43 not in repr(s)


class _Conn:
    calls: list = []
    answers: list = []

    def __init__(self, host, port, context, timeout):
        self.target = (host, port)

    def request(self, method, path, body, headers):
        _Conn.calls.append((self.target, method, path, json.loads(body), headers))

    def getresponse(self):
        a = _Conn.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        status, body, retry = a
        return SimpleNamespace(status=status, getheader=lambda _n: retry, read=lambda _n: json.dumps(body).encode())

    def close(self):
        pass


@pytest.fixture
def conn(monkeypatch):
    _Conn.calls, _Conn.answers = [], []
    monkeypatch.setattr(agent_enroll.http.client, "HTTPSConnection", _Conn)
    return _Conn


@pytest.mark.parametrize("answer,result", [
    ((201, {"name": "pi"}, None), (agent_enroll.DONE, None)),
    ((401, {"detail": "Enrollment token is invalid or expired"}, None), (agent_enroll.STOP, None)),
    ((422, {"detail": "Name is already taken"}, None), (agent_enroll.STOP, None)),
    ((409, {"detail": "busy"}, None), (agent_enroll.RETRY, None)),
    ((429, {"detail": "slow down"}, "120"), (agent_enroll.RETRY, 120.0)),
    ((502, {"detail": "Agent unreachable"}, None), (agent_enroll.RETRY, None)),
    (OSError("refused"), (agent_enroll.RETRY, None)),
])
def test_agent_claim_maps_answers(conn, caplog, answer, result):
    conn.answers = [answer]
    code = "moni-pair-v1:" + "A" * 43 + ":" + "B" * 43
    assert agent_enroll.claim(_agent_settings(), code, None) == result
    target, method, path, body, headers = conn.calls[0]
    assert (target, method, path, body) == (("moni.example.org", 8443), "POST", agent_enroll.PATH, {"pairing_code": code})
    assert headers["X-Moni-Enroll-Token"] == "T" * 43
    assert "T" * 43 not in caplog.text and "B" * 43 not in caplog.text


def test_agent_run_retries_until_paired(monkeypatch):
    tls = SimpleNamespace(paired=False, pairing_code=lambda url: "moni-pair-v1:" + "A" * 43 + ":" + "B" * 43)
    answers = [(agent_enroll.RETRY, None), (agent_enroll.RETRY, 2.0), (agent_enroll.DONE, None)]
    sleeps = []

    async def sleep(s):
        sleeps.append(s)

    monkeypatch.setattr(agent_enroll, "claim", lambda *a: answers.pop(0))
    monkeypatch.setattr(agent_enroll.asyncio, "sleep", sleep)
    asyncio.run(agent_enroll.run(_agent_settings(), tls, first_delay=0))
    assert answers == [] and sleeps == [0, agent_enroll.RETRY_MIN, 2.0]


def test_agent_run_stops_when_paired_or_ca_broken(monkeypatch, caplog):
    called = []
    monkeypatch.setattr(agent_enroll, "claim", lambda *a: called.append(1))
    asyncio.run(agent_enroll.run(_agent_settings(), SimpleNamespace(paired=True), first_delay=0))
    asyncio.run(agent_enroll.run(_agent_settings(MONI_ENROLL_CA="QUJD"), SimpleNamespace(paired=False), first_delay=0))
    assert called == [] and "MONI_ENROLL_CA is not a valid certificate" in caplog.text


def test_agent_start_only_for_unpaired_agent_with_enrollment():
    async def check():
        unpaired, paired = SimpleNamespace(paired=False), SimpleNamespace(paired=True)
        assert agent_enroll.start(Settings.from_env({}), unpaired) is None
        assert agent_enroll.start(_agent_settings(MONI_TLS="off"), unpaired) is None
        assert agent_enroll.start(_agent_settings(), paired) is None
        task = agent_enroll.start(_agent_settings(), unpaired)
        assert task is not None
        task.cancel()
    asyncio.run(check())


def test_claim_cleanup_never_touches_a_replacement_with_the_same_id(api, agent_tls_server, monkeypatch):
    """Canceled during pairing, then recreated: SQLite may reuse the id; the finished claim must keep the new one."""
    token = _enroll_for(api, agent_tls_server)
    real = enroll.add_server

    def cancel_and_recreate(*a, **kw):
        _sql(api, "DELETE FROM agent_enrollments")
        assert api.post("/api/v1/agent-enrollments", json={**LINUX, "name": "other"}).json()["id"] == 1
        return real(*a, **kw)
    monkeypatch.setattr(enroll, "add_server", cancel_and_recreate)
    assert _claim(api, token, agent_tls_server.code).status_code == 201
    assert [e["name"] for e in api.get("/api/v1/agent-enrollments").json()] == ["other"]
