import sqlite3

import pytest
from moni.auth.users import Conflict
from moni.manager import db
from moni.manager.alert_rules import KNOWN_METRICS, Rule, RuleStore, validate
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key


@pytest.fixture
def conn(tmp_path):
    p = tmp_path / "moni.db"
    db.migrate(p)
    c = db.connect(p)
    yield c
    c.close()


def _data(**over):
    d = {"name": "R", "metric": "moni_host_cpu_usage_percent", "op": ">", "warning": 75, "critical": 85}
    d.update(over)
    return d


def test_migration_seeds_default_rules(conn):
    rules = {r.name: r for r in RuleStore(conn).list()}
    assert len(rules) == 27
    disk = rules["File system full"]
    assert (disk.metric, disk.op, disk.warning, disk.critical, disk.for_seconds, disk.key_labels) == \
        ("moni_filesystem_usage_percent", ">", 75, 85, 300, ("mountpoint",))
    assert rules["Container stopped"].require_prior_ok and rules["Restart loop"].window_seconds == 600
    assert rules["Restart loop"].func == "increase" and rules["Restart loop"].op == ">="
    assert rules["Server unreachable"].warning is None and rules["Server unreachable"].metric == "moni_server_up"
    assert rules["Temperature"].key_labels == ("zone", "id")
    assert rules["Container unhealthy"].critical is None and rules["Container unhealthy"].warning == 1
    got = {n: (r.metric, r.func, r.window_seconds, r.op, r.warning, r.critical, r.for_seconds, r.key_labels,
               r.require_prior_ok) for n, r in rules.items()}
    assert got == {
        "Server unreachable": ("moni_server_up", "value", None, "<", None, 1, 0, (), False),
        "CPU usage": ("moni_host_cpu_usage_percent", "value", None, ">", 75, 85, 300, (), False),
        "Memory usage": ("moni_host_memory_usage_percent", "value", None, ">", 75, 85, 300, (), False),
        "File system full": ("moni_filesystem_usage_percent", "value", None, ">", 75, 85, 300, ("mountpoint",), False),
        "Temperature": ("moni_host_temperature_celsius", "value", None, ">", 65, 75, 120, ("zone", "id"), False),
        "Container stopped": ("moni_container_up", "value", None, "<", None, 1, 60, ("name",), True),
        "Container unhealthy": ("moni_container_healthy", "value", None, "<", 1, None, 120, ("name",), False),
        "Restart loop": ("moni_container_restarts", "increase", 600, ">=", None, 3, 0, ("name",), False),
        "Docker API unreachable": ("moni_docker_up", "value", None, "<", None, 1, 60, (), False),
        "Network errors (receive)": ("moni_network_receive_errors", "increase", 300, ">=", 10, 100, 0, ("interface",), False),
        "Network errors (transmit)": ("moni_network_transmit_errors", "increase", 300, ">=", 10, 100, 0, ("interface",), False),
        "Dropped packets (receive)": ("moni_network_receive_drops", "increase", 300, ">=", 100, 1000, 0, ("interface",), False),
        "Dropped packets (transmit)": ("moni_network_transmit_drops", "increase", 300, ">=", 100, 1000, 0, ("interface",), False),
        "Disk full soon": ("moni_filesystem_days_until_full", "value", None, "<", 14, 3, 0, ("mountpoint",), False),
        "Certificate expiring": ("moni_cert_days_left", "value", None, "<", 21, 7, 0, ("cert",), False),
        "Alert delivery failed": ("moni_alert_delivery_failures", "value", None, ">=", 1, None, 0, ("channel",), False),
        "Server restarted": ("moni_host_uptime_seconds", "value", None, "<", 900, None, 0, (), False),
        "Check failed": ("moni_check_up", "value", None, "<", None, 1, 60, ("check",), False),
        "Check slow": ("moni_check_response_seconds", "value", None, ">", 2, 5, 300, ("check",), False),
        "Check certificate expiring": ("moni_check_cert_days_left", "value", None, "<", 21, 7, 0, ("check",), False),
        "Inodes running out": ("moni_filesystem_inodes_usage_percent", "value", None, ">", 80, 90, 300, ("mountpoint",), False),
        "Disk busy": ("moni_disk_busy_percent", "value", None, ">", 90, None, 600, ("device",), False),
        "Service stopped": ("moni_service_up", "value", None, "<", None, 1, 60, ("service",), False),
        "Process not running": ("moni_process_count", "value", None, "<", None, 1, 60, ("process",), False),
        "Script check failed": ("moni_script_status", "value", None, ">", 0, 1, 0, ("script",), False),
        "Security updates pending": ("moni_host_updates_security", "value", None, ">", 0, None, 86400, (), False),
        "Restart required": ("moni_host_reboot_required", "value", None, ">", 0, None, 86400, (), False)}
    assert {n for n, r in rules.items() if r.notify_missing} == {"Container stopped", "File system full"}
    assert all(r.enabled and r.server_id is None and r.label_filter == {} for r in rules.values())


@pytest.mark.parametrize("patch,msg", [
    ({"metric": "invented"}, "Unknown metric"),
    ({"warning": None, "critical": None}, "at least one threshold"),
    ({"func": "value", "window_seconds": 60}, "Window"),
    ({"func": "increase", "window_seconds": None}, "Window"),
    ({"metric": "moni_cert_days_left", "func": "increase", "window_seconds": 600}, "only supports the current value"),
    ({"func": "increase", "window_seconds": 59}, "Window"),
    ({"func": "increase", "window_seconds": 86401}, "Window"),
    ({"func": "median"}, "Unknown function median"),
    ({"key_labels": ["cpu\n"]}, "Labels"), ({"label_filter": {"cpu\n": "x"}}, "Labels"),
    ({"label_filter": {k: "x" for k in "abcdef"}}, "Label filter"), ({"label_filter": {"a": "x" * 129}}, "Label filter"),
    ({"op": "!="}, "Comparison"),
    ({"op": ">", "warning": 90, "critical": 80}, "Warning threshold"),
    ({"op": "<", "warning": 1, "critical": 2}, "Warning threshold"),
    ({"op": ">", "warning": 80, "critical": 80}, "Warning threshold"),
    ({"warning": float("nan")}, "finite"), ({"critical": float("inf")}, "finite"), ({"warning": True}, "finite"),
    ({"key_labels": ["Name!"]}, "Labels"), ({"key_labels": list("abcdef")}, "Labels"),
    ({"label_filter": {"Bad": "x"}}, "Labels"), ({"label_filter": {"a": 1}}, "Labels"),
    ({"for_seconds": -1}, "Duration"), ({"for_seconds": 86401}, "Duration"),
    ({"name": ""}, "Name must"), ({"name": "x" * 65}, "Name must"), ({"name": 5}, "Name must"),
])
def test_validate_rejects(patch, msg):
    with pytest.raises(ValueError, match=msg) as e:
        validate(_data(**patch))
    assert e.value.__context__ is None


def test_validate_normalizes():
    v = validate(_data(name=" R ", metric="moni_server_up", key_labels=["a", "a"], label_filter={"mountpoint": "/"}))
    assert v["name"] == "R" and v["func"] == "value" and v["for_seconds"] == 0 and v["key_labels"] == ["a"]
    assert v["require_prior_ok"] is False and v["enabled"] is True and v["server_id"] is None
    assert "moni_server_up" in KNOWN_METRICS
    w = validate(_data(op="<", warning=90, critical=80, func="increase", window_seconds=60))
    assert w["window_seconds"] == 60


def test_crud_and_unique_name(conn):
    st = RuleStore(conn)
    r = st.create(_data(key_labels=["mountpoint"], label_filter={"mountpoint": "/"}), 100)
    assert isinstance(r, Rule) and r.created_at == r.updated_at == 100 and r.label_filter == {"mountpoint": "/"}
    assert st.get(r.id) == r and not conn.in_transaction
    with pytest.raises(Conflict, match="Rule name is already taken") as e:
        st.create(_data(), 101)
    assert e.value.__context__ is None
    u = st.update(r.id, _data(name="R2", enabled=False, critical=95), 200)
    assert (u.name, u.enabled, u.critical, u.created_at, u.updated_at) == ("R2", False, 95, 100, 200)
    with pytest.raises(Conflict) as e:
        st.update(r.id, _data(name="CPU usage"), 300)
    assert e.value.__context__ is None
    assert st.update(9999, _data(name="Q"), 1) is None
    assert st.delete(r.id) is True and st.delete(r.id) is False and st.get(r.id) is None


def test_server_must_exist_and_cascades(conn):
    st = RuleStore(conn)
    with pytest.raises(ValueError, match="Server"):
        st.create(_data(server_id=42), 1)
    s = ServerStore(conn, SecretBox(generate_key())).add("sau", "https://a.example.org", "tok")
    r = st.create(_data(server_id=s.id), 1)
    conn.execute("DELETE FROM servers WHERE id=?", (s.id,))
    conn.commit()
    assert st.get(r.id) is None


def test_no_commit_inside_foreign_transaction(conn):
    conn.execute("BEGIN IMMEDIATE")
    RuleStore(conn).create(_data(), 1)
    assert conn.in_transaction
    conn.rollback()
    assert len(RuleStore(conn).list()) == 27


def test_transaction_is_public_and_commits(conn):
    with RuleStore(conn).transaction():
        conn.execute("UPDATE alert_rules SET enabled=0")
    assert not conn.in_transaction and not any(r.enabled for r in RuleStore(conn).list())


def test_non_unique_integrity_error_propagates(conn):
    st = RuleStore(conn)
    r = st.create(_data(), 1)
    conn.execute("CREATE TRIGGER no_ins BEFORE INSERT ON alert_rules BEGIN SELECT RAISE(ABORT, 'broken'); END")
    conn.execute("CREATE TRIGGER no_upd BEFORE UPDATE ON alert_rules BEGIN SELECT RAISE(ABORT, 'broken'); END")
    for call in (lambda: st.create(_data(name="N"), 2), lambda: st.update(r.id, _data(name="M"), 2)):
        with pytest.raises(sqlite3.IntegrityError, match="broken"):  # no Conflict, passed through
            call()
    assert not conn.in_transaction
