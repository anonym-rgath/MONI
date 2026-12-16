import json

import pytest

from fastapi.testclient import TestClient

from moni.auth.sessions import COOKIE
from moni.manager import agent_update, db
from moni.manager.servers import ServerStore


@pytest.mark.parametrize("agent, manager, want", [
    ("3.0.0-rc.6", "3.0.0-rc.7", True), ("3.0.0-rc.7", "3.0.0-rc.7", False), ("3.0.0-rc.7", "3.0.0", True),
    ("3.0.0", "3.0.0-rc.7", False), ("2.2.1", "3.0.0", True), ("3.1.0", "3.0.9", False),
    (None, "3.0.0", None), ("dev", "3.0.0", None), ("3.0.0", "0.0.0+local", None),
])
def test_outdated(agent, manager, want):
    assert agent_update.outdated(agent, manager) is want


def test_linux_command_pins_the_manager_version():
    cmd = agent_update.linux_command("3.1.0")
    assert "MONI_AGENT_IMAGE=ghcr.io/anonym-rgath/moni-agent:3.1.0|" in cmd
    # No cd: /opt/moni-agent is 0700 root, every step runs with sudo and absolute paths.
    assert "cd " not in cmd and cmd.startswith("sudo sed -i") and " /opt/moni-agent/.env " in cmd
    assert cmd.count("sudo docker compose --project-directory /opt/moni-agent -f /opt/moni-agent/compose.yaml") == 2


def test_absurd_versions_count_as_unknown():
    assert agent_update.parse("1." + "9" * 5000 + ".0") is None
    assert agent_update.outdated("1." + "9" * 5000 + ".0", "3.0.0") is None


def test_api_reports_update_and_command(mgr_app, make_user, login_cookie, monkeypatch):
    client = TestClient(mgr_app, base_url="https://testserver")
    client.cookies.set(COOKIE, login_cookie(make_user("viewer"))[0])
    monkeypatch.setattr(agent_update, "__version__", "3.1.0")
    c = db.connect(mgr_app.state.settings.db_path)
    try:
        st = ServerStore(c, mgr_app.state.box)
        sid = st.add("web1", "https://web1.example.org", "tok").id
        snap = {"schema_version": 1, "timestamp": "2026-12-16T10:00:00Z", "host": {"os": {"family": "linux", "name": "Debian"}}}
        st.record_success(sid, 1, 1, json.dumps(snap), json.dumps({"version": "3.0.0"}))
    finally:
        c.close()
    s = client.get(f"/api/v1/servers/{sid}").json()
    assert (s["update_available"], s["os_family"]) == (True, "linux")
    assert "moni-agent:3.1.0" in s["update_command"]
    listed = next(x for x in client.get("/api/v1/servers").json() if x["id"] == sid)
    assert listed["update_available"] is True and "update_command" not in listed
