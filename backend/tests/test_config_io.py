import json

import pytest
from fastapi.testclient import TestClient

from moni import cli
from moni.auth.sessions import COOKIE
from moni.manager import alerting, config_io, db
from moni.manager.alert_channels import ChannelStore
from moni.manager.alert_rules import RuleStore
from moni.manager.checks import CheckStore
from moni.manager.servers import ServerStore
from moni.manager.workflow import WindowStore
from moni.secretbox import SecretBox, generate_key

P = "/api/v1"
NOW = 1_800_000_000


@pytest.fixture
def box():
    return SecretBox(generate_key())


@pytest.fixture
def conn(tmp_path):
    db.migrate(tmp_path / "moni.db")
    c = db.connect(tmp_path / "moni.db")
    yield c
    c.close()


def _setup(conn, box):
    servers = ServerStore(conn, box)
    web = servers.add_push("web")[0]
    router = servers.add_push("router")[0]
    servers.set_grouping(web.id, ["prod", "dmz"], router.id, set_tags=True, set_parent=True)
    RuleStore(conn).create({"name": "Web CPU", "metric": "moni_host_cpu_usage_percent", "op": ">", "warning": 80,
                            "critical": 95, "server_id": web.id}, NOW)
    CheckStore(conn).create({"name": "Site", "kind": "http", "target": "https://www.example.org/?key=abc",
                             "server_id": web.id}, NOW)
    WindowStore(conn).create({"name": "Sunday", "tag": "prod", "weekdays": [6], "start": "02:00",
                              "duration_minutes": 120, "timezone": "Europe/Berlin"}, NOW)
    channels = ChannelStore(conn, box)
    channels.create({"name": "Hook", "kind": "webhook", "url": "https://hooks.example.org/secret-path",
                     "hmac_secret": "s3cret-hmac"}, NOW)
    channels.create({"name": "Phone", "kind": "ntfy", "topic": "my-secret-topic", "min_severity": "critical"}, NOW)
    alerting.save_settings(conn, 30)
    return web, router


def test_export_names_servers_and_leaves_out_secrets(conn, box):
    _setup(conn, box)
    doc = config_io.export(conn, box)
    assert doc["format"] == "moni-config" and doc["version"] == 1
    text = json.dumps(doc)
    for secret in ("secret-path", "s3cret-hmac", "my-secret-topic"):
        assert secret not in text
    rule = next(r for r in doc["rules"] if r["name"] == "Web CPU")
    assert rule["server"] == "web" and "server_id" not in rule and "id" not in rule
    assert doc["checks"][0]["server"] == "web" and doc["checks"][0]["target"].endswith("key=abc")
    assert doc["maintenance_windows"][0] == {"name": "Sunday", "tag": "prod", "weekdays": [6], "start": "02:00",
                                             "duration_minutes": 120, "timezone": "Europe/Berlin", "enabled": True,
                                             "server": None}
    assert {"name": "web", "tags": ["dmz", "prod"], "parent": "router"} in doc["servers"]
    phone = next(c for c in doc["channels"] if c["name"] == "Phone")
    assert phone["kind"] == "ntfy" and phone["min_severity"] == "critical"
    assert doc["settings"] == {"remind_minutes": 30, "flap_firings": 3}


def test_reimport_of_own_export_changes_nothing(conn, box):
    _setup(conn, box)
    doc = config_io.export(conn, box)
    out = config_io.import_config(conn, box, doc, NOW, apply=True)
    assert out["summary"]["error"] == 0 and out["summary"]["create"] == 0 and out["summary"]["update"] == 0, out


def test_import_into_another_manager(conn, box, tmp_path):
    _setup(conn, box)
    doc = config_io.export(conn, box)
    db.migrate(tmp_path / "other.db")
    other = db.connect(tmp_path / "other.db")
    obox = SecretBox(generate_key())
    try:
        ServerStore(other, obox).add_push("web")
        plan = config_io.import_config(other, obox, doc, NOW, apply=False)
        assert not plan["applied"]
        acts = {(e["section"], e["name"]): e["action"] for e in plan["entries"]}
        assert acts[("rules", "Web CPU")] == "create" and acts[("checks", "Site")] == "create"
        assert acts[("maintenance_windows", "Sunday")] == "create"
        assert acts[("servers", "router")] == "skip"
        assert acts[("channels", "Hook")] == "skip" and acts[("channels", "Phone")] == "skip"
        # the dependency on a server that does not exist here is an error: nothing is applied
        assert acts[("servers", "web")] == "error"
        assert "Web CPU" not in {r.name for r in RuleStore(other).list()}

        doc["servers"] = [s for s in doc["servers"] if s["name"] != "web"]
        out = config_io.import_config(other, obox, doc, NOW, apply=True)
        assert out["applied"] and out["summary"]["error"] == 0
        web = next(s for s in ServerStore(other, obox).list() if s.name == "web")
        rule = next(r for r in RuleStore(other).list() if r.name == "Web CPU")
        assert rule.server_id == web.id
        assert CheckStore(other).list()[0].server_id == web.id
        assert alerting.settings(other) == {"remind_minutes": 30, "flap_firings": 3}
    finally:
        other.close()


def test_update_by_name_and_never_delete(conn, box):
    _setup(conn, box)
    doc = {"format": "moni-config", "version": 1, "rules": [
        {"name": "Web CPU", "metric": "moni_host_cpu_usage_percent", "op": ">", "warning": 70, "critical": 90,
         "server": "web"}],
        "channels": [{"name": "Phone", "kind": "ntfy", "min_severity": "warning"},
                     {"name": "Mail", "kind": "email", "host": "smtp.example.org", "port": 587, "security": "starttls",
                      "from_addr": "moni@example.org", "to": ["ops@example.org"]}]}
    out = config_io.import_config(conn, box, doc, NOW, apply=True)
    assert out["applied"], out
    assert next(r for r in RuleStore(conn).list() if r.name == "Web CPU").warning == 70
    chans = {c.name: c for c in ChannelStore(conn, box).list()}
    assert chans["Phone"].min_severity == "warning"
    assert ChannelStore(conn, box).secrets(chans["Phone"].id)["topic"] == "my-secret-topic"  # secret kept
    assert chans["Mail"].kind == "email" and "Hook" in chans  # created; nothing deleted
    assert len(CheckStore(conn).list()) == 1


def test_errors_change_nothing(conn, box):
    _setup(conn, box)
    doc = {"format": "moni-config", "version": 1,
           "rules": [{"name": "New", "metric": "moni_host_cpu_usage_percent", "op": ">", "warning": 1},
                     {"name": "Bad", "metric": "invented", "op": ">", "warning": 1}],
           "channels": [{"name": "Hook", "kind": "webhook", "url": "https://evil.example.org"}]}
    out = config_io.import_config(conn, box, doc, NOW, apply=True)
    assert not out["applied"] and out["summary"]["error"] == 2
    reasons = {e["name"]: e.get("reason") for e in out["entries"]}
    assert reasons["Bad"] == "Unknown metric" and "Secrets do not belong" in reasons["Hook"]
    assert "New" not in {r.name for r in RuleStore(conn).list()}


def test_a_reversed_dependency_is_checked_against_the_final_graph(conn, box):
    servers = ServerStore(conn, box)
    a, b = servers.add_push("a")[0], servers.add_push("b")[0]
    servers.set_grouping(b.id, None, a.id, set_tags=False, set_parent=True)  # b depends on a
    doc = {"format": "moni-config", "version": 1, "servers": [{"name": "a", "tags": [], "parent": "b"},
                                                             {"name": "b", "tags": [], "parent": None}]}
    out = config_io.import_config(conn, box, doc, NOW, apply=True)
    assert out["applied"], out
    parents = {s.name: s.parent_id for s in servers.list()}
    assert parents["a"] == b.id and parents["b"] is None
    loop = {"format": "moni-config", "version": 1, "servers": [{"name": "a", "tags": [], "parent": "b"},
                                                              {"name": "b", "tags": [], "parent": "a"}]}
    assert config_io.import_config(conn, box, loop, NOW, apply=True)["summary"]["error"] == 1


def test_duplicate_names_in_the_file(conn, box):
    rule = {"name": "Twice", "metric": "moni_host_cpu_usage_percent", "op": ">", "warning": 1}
    out = config_io.import_config(conn, box, {"format": "moni-config", "version": 1, "rules": [rule, rule]}, NOW, True)
    assert out["summary"]["error"] == 1 and not out["applied"]


@pytest.mark.parametrize("doc,msg", [
    ([], "Not a moni configuration"),
    ({"format": "other", "version": 1}, "Not a moni configuration"),
    ({"format": "moni-config", "version": 2}, "not supported"),
    ({"format": "moni-config", "version": 1, "rules": {}}, "rules must be a list"),
    ({"format": "moni-config", "version": 1, "checks": [{}] * 501}, "at most 500"),
])
def test_unusable_files(conn, box, doc, msg):
    with pytest.raises(config_io.ConfigFileError, match=msg):
        config_io.import_config(conn, box, doc, NOW, apply=False)


# --- API and CLI -----------------------------------------------------------------------------------------------------

@pytest.fixture
def admin(mgr_app, make_user, login_cookie):
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user("admin"))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    return c


def test_api_export_import_and_audit(admin, mgr_app, make_user, login_cookie):
    r = admin.get(f"{P}/config/export")
    assert r.status_code == 200 and r.headers["content-disposition"].startswith('attachment; filename="moni-config-')
    assert r.headers["cache-control"] == "no-store"
    doc = r.json()
    doc["rules"].append({"name": "Load", "metric": "moni_host_load1", "op": ">", "warning": 8})
    plan = admin.post(f"{P}/config/import", json=doc)
    assert plan.status_code == 200 and not plan.json()["applied"] and plan.json()["summary"]["create"] == 1
    done = admin.post(f"{P}/config/import?dry_run=false", json=doc).json()
    assert done["applied"]
    assert admin.post(f"{P}/config/import", json={"format": "x"}).json()["code"] == "config_invalid"
    viewer = TestClient(mgr_app, base_url="https://testserver")
    viewer.cookies.set(COOKIE, login_cookie(make_user("viewer"))[0])
    assert viewer.get(f"{P}/config/export").status_code == 403
    actions = [e["action"] for e in admin.get(f"{P}/audit", params={"category": "system"}).json()["entries"]]
    assert "config.exported" in actions and "config.imported" in actions
    assert actions.count("config.imported") == 1  # the dry run is not recorded


def test_cli_round_trip(mgr_settings, monkeypatch, capsys, tmp_path):
    for k, v in {"MONI_DATA_DIR": mgr_settings.data_dir, "MONI_ROLE": "manager",
                 "MONI_SECRET_KEY": mgr_settings.secret_key, "HOST_ETC": mgr_settings.host_etc}.items():
        monkeypatch.setenv(k, v)
    assert cli.main(["config", "export"]) == 0
    doc = json.loads(capsys.readouterr().out)
    doc["rules"].append({"name": "Load", "metric": "moni_host_load1", "op": ">", "warning": 8})
    f = tmp_path / "c.json"
    f.write_text(json.dumps(doc))
    assert cli.main(["config", "import", str(f)]) == 0
    assert "create    rules: Load" in capsys.readouterr().out
    assert cli.main(["config", "import", str(f), "--apply"]) == 0
    assert "Applied." in capsys.readouterr().out
    doc["rules"][-1]["metric"] = "invented"
    f.write_text(json.dumps(doc))
    assert cli.main(["config", "import", str(f), "--apply"]) == 1
    assert "Unknown metric" in capsys.readouterr().out
    f.write_text("{")
    assert cli.main(["config", "import", str(f)]) == 2

