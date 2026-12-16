"""Automatic update of the Windows agent: the agent's request, the manager's version on the wire, the status."""
import json
import logging

import pytest

from moni import versions
from moni.agent import autoupdate, push
from moni.agent.autoupdate import HEADER, Updater
from moni.config import Settings
from moni.manager.poller import AgentClient


@pytest.fixture
def agent_settings(tmp_path):
    return Settings.from_env({"MONI_DATA_DIR": str(tmp_path), "MONI_TLS": "off", "MONI_AUTO_UPDATE": "1",
                              "MONI_RATE_LIMIT_PER_MINUTE": "1000"})


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def updater(settings, tmp_path, version="3.1.0", clock=None):
    return Updater(settings, platform="win32", version=version, clock=clock or Clock(), status_dir=tmp_path / "status")


def request(tmp_path):
    f = tmp_path / "update" / "request.json"
    return json.loads(f.read_text()) if f.exists() else None


def test_versions_compare_release_candidates_before_the_final():
    assert versions.older("3.1.0-rc.2", "3.1.0") and versions.older("3.0.9", "3.1.0-rc.1")
    assert not versions.older("3.1.0", "3.1.0") and versions.older("dev", "3.1.0") is None


def test_newer_manager_version_writes_a_request(agent_settings, tmp_path):
    u = updater(agent_settings, tmp_path)
    for v in (None, "garbage", "3.1.0", "3.0.9", "3.1.0-rc.1"):
        u.note(v)
    assert request(tmp_path) is None
    u.note("3.2.0")
    assert request(tmp_path)["version"] == "3.2.0"
    assert u.info()["requested"] == "3.2.0" and u.info()["enabled"] is True


def test_same_version_is_asked_again_only_after_a_while(agent_settings, tmp_path):
    clock = Clock()
    u = updater(agent_settings, tmp_path, clock=clock)
    u.note("3.2.0")
    (tmp_path / "update" / "request.json").unlink()  # the task gave up on it
    u.note("3.2.0")
    assert request(tmp_path) is None
    clock.now += autoupdate.AGAIN_AFTER
    u.note("3.2.0")
    assert request(tmp_path)["version"] == "3.2.0"


def test_off_or_not_windows_does_nothing(tmp_path, agent_settings, caplog):
    off = Settings.from_env({"MONI_DATA_DIR": str(tmp_path), "MONI_TLS": "off"})
    Updater(off, platform="win32", version="3.1.0").note("3.2.0")
    with caplog.at_level(logging.WARNING, logger="moni.agent.autoupdate"):
        linux = Updater(agent_settings, platform="linux", version="3.1.0")
    linux.note("3.2.0")
    assert request(tmp_path) is None and linux.info() == {"enabled": False, "requested": None, "last_result": None}
    assert "only works for the Windows agent" in caplog.text


def test_info_shows_the_task_result(agent_settings, tmp_path):
    u = updater(agent_settings, tmp_path)
    (tmp_path / "status").mkdir()
    (tmp_path / "status" / "result.json").write_text(
        json.dumps({"version": "3.2.0", "ok": False, "message": "x" * 1000, "at": 5, "other": "dropped"}), encoding="utf-8")
    r = u.info()["last_result"]
    assert r == {"version": "3.2.0", "ok": False, "message": "x" * 300, "at": 5}


def test_header_counts_only_after_authentication(agent_settings, tmp_path, collector, auth, measured):
    from fastapi.testclient import TestClient
    from moni.app import create_app
    from moni.auth.tokens import TokenStore
    app = create_app(agent_settings, measured)
    app.state.tokens = TokenStore(tmp_path / "tokens.json")
    app.state.updater = updater(agent_settings, tmp_path)
    c = TestClient(app)
    token = app.state.tokens.create("t")[1]
    assert c.get("/api/v1/snapshot", headers={HEADER: "3.2.0"}).status_code == 401
    assert request(tmp_path) is None
    r = c.get("/api/v1/snapshot", headers={HEADER: "3.2.0", "Authorization": f"Bearer {token}"})
    assert r.status_code == 200 and request(tmp_path)["version"] == "3.2.0"
    info = c.get("/api/v1/info", headers={"Authorization": f"Bearer {token}"}).json()
    assert info["auto_update"]["requested"] == "3.2.0"


def test_manager_sends_its_version_to_the_agents():
    from moni import __version__
    c = AgentClient("https://agent.example.org", "tok", {}, 5.0)
    assert c._headers["X-Moni-Manager-Version"] == __version__


def test_push_answer_carries_the_manager_version(agent_settings, tmp_path):
    seen = []

    class Note:
        def note(self, v):
            seen.append(v)

    s = Settings.from_env({"MONI_ROLE": "agent", "MONI_PUSH_URL": "https://m.example.org",
                           "MONI_PUSH_TOKEN": "moni_push_" + "A" * 43})
    p = push.Pusher(s, None, lambda: {}, None, updater=Note())
    p._post = lambda body: (200, {"last_ts": None, "manager_version": "3.2.0"}, None)
    p.once()
    assert seen == ["3.2.0"]


def test_manager_keeps_only_the_known_update_fields():
    from moni.manager.api import _clean_info
    info = {"version": "3.0.0", "push": True, "auto_update": {
        "enabled": True, "requested": "3.1.0" * 20, "evil": 1,
        "last_result": {"version": "3.1.0", "ok": "yes", "message": "m" * 999, "at": 1.5, "x": 2}}}
    got = _clean_info(info)
    assert got["push"] is True and got["auto_update"] == {
        "enabled": True, "requested": ("3.1.0" * 20)[:32],
        "last_result": {"version": "3.1.0", "ok": None, "message": "m" * 300, "at": None}}
    assert "auto_update" not in _clean_info({"auto_update": {"enabled": "on"}})


def test_unwritable_request_does_not_stop_the_agent(agent_settings, tmp_path, caplog):
    (tmp_path / "update").write_text("a file where the folder should be")
    u = updater(agent_settings, tmp_path)
    with caplog.at_level(logging.WARNING, logger="moni.agent.autoupdate"):
        u.note("3.2.0")
        u.note("3.2.0")
    assert caplog.text.count("cannot be written") == 1


def test_push_loop_survives_an_unexpected_error(monkeypatch):
    import asyncio
    calls = []

    class Boom:
        def once(self):
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError("x")
            raise asyncio.CancelledError

    async def no_sleep(_):
        return None

    monkeypatch.setattr(push.asyncio, "sleep", no_sleep)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(push.run(Boom(), first_delay=0))
    assert len(calls) == 2
