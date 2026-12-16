"""Migration 0009: appearance (auto/light/dark) and English names for unchanged seed alert rules."""
import sqlite3

import pytest

from moni.manager import db

RENAMED = {
    "Server nicht erreichbar": "Server unreachable", "CPU-Auslastung": "CPU usage", "Arbeitsspeicher": "Memory usage",
    "Dateisystem voll": "File system full", "Temperatur": "Temperature", "Container gestoppt": "Container stopped",
    "Restart-Schleife": "Restart loop", "Docker-API nicht erreichbar": "Docker API unreachable",
    "Netzwerkfehler (Empfang)": "Network errors (receive)", "Netzwerkfehler (Senden)": "Network errors (transmit)",
    "Verworfene Pakete (Empfang)": "Dropped packets (receive)", "Verworfene Pakete (Senden)": "Dropped packets (transmit)",
}


@pytest.fixture
def v8(tmp_path, monkeypatch):
    """A DB at version 8 (2.2.0); returns (path, connection). Leaving the fixture migrates to the newest version."""
    old = tmp_path / "mig8"; old.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if int(f.name[:4]) <= 8:
            (old / f.name).write_text(f.read_text(encoding="utf-8"), encoding="utf-8")
    p = tmp_path / "moni.db"
    with monkeypatch.context() as m:
        m.setattr(db, "MIGRATIONS_DIR", old)
        assert db.migrate(p) == 8
    c = db.connect(p)
    yield p, c
    c.close()


def _user(c, email, darstellung):
    c.execute("INSERT INTO users (email, name, role, kind, created_at, darstellung) VALUES (?, '', 'viewer', 'local', 1, ?)",
              (email, darstellung))


def _names(p):
    c = db.connect(p)
    try:
        return {r[0]: r[1] for r in c.execute("SELECT name, metric FROM alert_rules")}
    finally:
        c.close()


def test_appearance_values_mapped(v8):
    p, c = v8
    for e, d in (("a@x.org", "auto"), ("h@x.org", "hell"), ("d@x.org", "dunkel")):
        _user(c, e, d)
    c.commit()
    assert db.migrate(p) == 15
    c2 = db.connect(p)
    assert dict(c2.execute("SELECT email, appearance FROM users").fetchall()) == {
        "a@x.org": "auto", "h@x.org": "light", "d@x.org": "dark"}
    assert "darstellung" not in {r[1] for r in c2.execute("PRAGMA table_info(users)")}
    c2.close()


def test_appearance_check(tmp_path):
    p = tmp_path / "moni.db"; db.migrate(p)
    c = db.connect(p)
    c.execute("INSERT INTO users (email, name, role, kind, created_at) VALUES ('a@x.org', '', 'viewer', 'local', 1)")
    assert c.execute("SELECT appearance FROM users").fetchone()[0] == "auto"
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("UPDATE users SET appearance='hell'")
    c.close()


def test_seed_rules_renamed(tmp_path):
    p = tmp_path / "moni.db"; db.migrate(p)
    names = _names(p)
    assert set(RENAMED.values()) <= set(names) and not set(RENAMED) & set(names)
    assert "Container unhealthy" in names


def test_renamed_rule_untouched(v8):
    p, c = v8
    c.execute("UPDATE alert_rules SET name='My CPU' WHERE name='CPU-Auslastung'"); c.commit()
    db.migrate(p)
    names = _names(p)
    assert "My CPU" in names and "CPU usage" not in names


def test_target_name_taken(v8):
    p, c = v8
    c.execute("INSERT INTO alert_rules (name, metric, func, op, critical, for_seconds, key_labels, require_prior_ok, "
              "created_at, updated_at) VALUES ('CPU usage', 'moni_host_load1', 'value', '>', 4, 0, '[]', 0, 1, 1)")
    c.commit()
    assert db.migrate(p) == 15
    names = _names(p)
    assert names["CPU usage"] == "moni_host_load1" and names["CPU-Auslastung"] == "moni_host_cpu_usage_percent"


def test_metric_changed_untouched(v8):
    p, c = v8
    c.execute("UPDATE alert_rules SET metric='moni_host_load1' WHERE name='Temperatur'"); c.commit()
    db.migrate(p)
    names = _names(p)
    assert names["Temperatur"] == "moni_host_load1" and "Temperature" not in names
