import os
import sys
from dataclasses import replace

import pytest

from moni.collect import scripts
from moni.collect.scripts import ScriptRunner, find, run_one
from moni.collector import Collector
from moni.config import Settings
from moni.metrics_model import flatten

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="shell scripts")


def script(folder, name, body, mode=0o755):
    p = folder / name
    p.write_text("#!/bin/sh\n" + body + "\n")
    p.chmod(mode)
    return p


@pytest.fixture
def folder(tmp_path):
    d = tmp_path / "checks"
    d.mkdir(mode=0o755)
    d.chmod(0o755)
    return d


BASE = Settings.from_env({"DOCKER_API_BASE": "off", "HOST_PROC": "/proc"})


def settings(folder, **kw):
    return replace(BASE, checks_dir=str(folder), **kw)


def env():
    return {"PATH": os.environ.get("PATH", "/usr/bin:/bin")}


@pytest.mark.parametrize("code,status", [(0, "ok"), (1, "warning"), (2, "critical"), (3, "unknown"), (42, "unknown")])
def test_exit_codes_follow_the_plugin_convention(folder, code, status):
    r = run_one(script(folder, "disk.sh", f"echo 'DISK {status}|used=5'; echo second line; exit {code}"), 5, env())
    assert r["name"] == "disk" and r["status"] == status
    assert r["text"] == f"DISK {status}"  # first line, without performance data
    assert r["duration_seconds"] >= 0 and r["ran_at"].endswith("Z")


def test_silent_unknown_names_the_exit_code(folder):
    assert run_one(script(folder, "x", "exit 7"), 5, env())["text"] == "Exit code 7"


def test_timeout_kills_the_script_and_its_children(folder, tmp_path):
    marker = tmp_path / "survived"
    p = script(folder, "slow", f"(sleep 3; touch {marker}) & sleep 30")
    r = run_one(p, 0.5, env())
    assert r["status"] == "unknown" and "within 0.5 s" in r["text"]
    import time
    time.sleep(3.5)
    assert not marker.exists()


def test_output_is_bounded_and_cleaned(folder):
    r = run_one(script(folder, "big", "printf 'a\\033[31mb%.0s' $(seq 1 2000); exit 0"), 5, env())
    assert len(r["text"]) <= scripts.MAX_TEXT and "\x1b" not in r["text"]


def test_scripts_get_a_small_environment(folder, monkeypatch):
    monkeypatch.setenv("MONI_SECRET_KEY", "do-not-leak")
    p = script(folder, "env", 'echo "${MONI_SECRET_KEY:-none} $HOST_PROC"')
    r = run_one(p, 5, scripts._env(BASE))
    assert r["text"] == "none /proc"


def test_only_safe_files_run(folder):
    script(folder, "ok.sh", "exit 0")
    script(folder, "group-writable", "exit 0", 0o775)
    script(folder, "not-executable", "exit 0", 0o644)
    script(folder, "bad name!", "exit 0")
    script(folder, ".hidden", "exit 0")
    script(folder, "backup~", "exit 0")
    (folder / "sub").mkdir()
    os.symlink("/bin/true", folder / "link")
    found, skipped = find(folder)
    assert [p.name for p in found] == ["ok.sh"]
    text = " ".join(skipped)
    for reason in ("group-writable: writable by group or others", "not-executable: not executable for the agent",
                   "name not allowed", "sub: not a regular file", "link: not a regular file"):
        assert reason in text


def test_a_writable_folder_runs_nothing(folder):
    script(folder, "ok", "exit 0")
    folder.chmod(0o777)
    found, skipped = find(folder)
    assert found == [] and "writable by group or others" in skipped[0]


def test_missing_folder_is_quiet(tmp_path):
    assert find(tmp_path / "nope") == ([], [])


def test_at_most_50_scripts(folder):
    for i in range(52):
        script(folder, f"c{i:02d}", "exit 0")
    found, skipped = find(folder)
    assert len(found) == 50 and len(skipped) == 2


def test_runner_keeps_results_and_drops_removed_scripts(folder, caplog):
    a = script(folder, "a", "echo fine; exit 0")
    script(folder, "b", "echo broken; exit 2")
    script(folder, "c", "exit 0", 0o777)
    r = ScriptRunner(settings(folder))
    r.run_all()
    assert [(x["name"], x["status"], x["text"]) for x in r.results()] == [("a", "ok", "fine"), ("b", "critical", "broken")]
    r.run_all()
    assert caplog.text.count("c: writable by group or others") == 1  # logged once
    a.unlink()
    r.run_all()
    assert [x["name"] for x in r.results()] == ["b"]


def test_snapshot_and_metric(folder):
    script(folder, "backup", "echo 'last run 30 h ago'; exit 1")
    c = Collector(settings(folder))
    c._scripts.run_all()
    snap = c.collect_once()
    assert snap["host"]["script_checks"][0]["status"] == "warning"
    samples = {(s.name, s.labels): s.value for s in flatten(snap)}
    assert samples[("moni_script_status", (("script", "backup"),))] == 1


def test_without_folder_the_snapshot_says_null():
    snap = Collector(BASE).collect_once()
    assert snap["host"]["script_checks"] is None


@pytest.mark.parametrize("env_,msg", [
    ({"MONI_CHECKS_INTERVAL": "5"}, "MONI_CHECKS_INTERVAL"),
    ({"MONI_CHECKS_TIMEOUT": "61"}, "MONI_CHECKS_TIMEOUT"),
    ({"MONI_CHECKS_TIMEOUT": "0"}, "MONI_CHECKS_TIMEOUT"),
    ({"MONI_CHECKS_DIR": "checks"}, "absolute path"),
])
def test_settings_are_checked(env_, msg):
    with pytest.raises(ValueError, match=msg):
        Settings.from_env(env_)


def test_settings_defaults():
    s = Settings.from_env({"MONI_CHECKS_DIR": "/checks"})
    assert (s.checks_dir, s.checks_interval_seconds, s.checks_timeout_seconds) == ("/checks", 60, 10)


def test_scripts_with_the_same_name_run_once(folder):
    script(folder, "backup.py", "exit 2")
    script(folder, "backup.sh", "exit 0")
    found, skipped = find(folder)
    assert [p.name for p in found] == ["backup.py"]
    assert skipped == ["backup.sh: same name as backup.py"]


def test_large_output_is_read_but_not_kept(folder, monkeypatch):
    kept = []
    real = scripts._message
    monkeypatch.setattr(scripts, "_message", lambda raw: kept.append(len(raw)) or real(raw))
    r = run_one(script(folder, "noisy", "echo first; head -c 20000000 /dev/zero; exit 1"), 20, env())
    assert r["status"] == "warning" and r["text"] == "first"
    assert kept == [scripts.MAX_OUTPUT]
