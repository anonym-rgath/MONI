"""Windows entry point: configuration from agent.env and dispatch; pywin32 is only imported for the service."""
import json
import logging

from moni import cli, logs, winagent


def test_env_file_parsing(caplog):
    text = ("\ufeff# comment\n\nMONI_PUBLIC_URL=https://agent.example.org:9810\nMONI_ENROLL_TOKEN = \"<TOKEN>\"\n"
            "broken line with secret\n=nokey\nBAD-KEY=x\nEMPTY=\n")
    with caplog.at_level(logging.WARNING):
        got = winagent.parse_env_file(text.removeprefix("\ufeff"))
    assert got == {"MONI_PUBLIC_URL": "https://agent.example.org:9810", "MONI_ENROLL_TOKEN": "<TOKEN>", "EMPTY": ""}
    assert "secret" not in caplog.text and "line 5 ignored" in caplog.text


def test_prepare_reads_agent_env_and_environment_wins(tmp_path):
    (tmp_path / "agent.env").write_text("\ufeffMONI_PUBLIC_URL=https://a.example.org:9810\nMONI_PORT=9999\n",
                                        encoding="utf-8")
    env = {"MONI_DATA_DIR": str(tmp_path), "MONI_PORT": "9810"}
    winagent.prepare(env)
    assert env["MONI_PUBLIC_URL"] == "https://a.example.org:9810" and env["MONI_PORT"] == "9810"
    assert env["MONI_ROLE"] == "agent" and env["MONI_LOG_FILE"].endswith("agent.log")


def test_default_data_dir_below_programdata():
    env = {"ProgramData": "D:\\PD"}
    winagent.prepare(env)
    assert env["MONI_DATA_DIR"].startswith("D:\\PD") and env["MONI_DATA_DIR"].endswith("agent")


def test_other_commands_go_to_the_cli(monkeypatch, tmp_path):
    monkeypatch.setenv("MONI_DATA_DIR", str(tmp_path))
    seen = []
    monkeypatch.setattr(cli, "main", lambda argv: seen.append(argv) or 0)
    assert winagent.main(["pair", "code"]) == 0
    assert seen == [["pair", "code"]]


def test_help(capsys, monkeypatch, tmp_path):
    monkeypatch.setenv("MONI_DATA_DIR", str(tmp_path))
    assert winagent.main(["--help"]) == 0
    assert "moni-agent.exe run" in capsys.readouterr().out


def test_log_file_rotating_json(monkeypatch, tmp_path):
    path = tmp_path / "logs" / "agent.log"
    monkeypatch.setenv("MONI_LOG_FILE", str(path))
    try:
        logs.setup_logging()
        logging.getLogger("moni.test").warning("hello")
        for h in logging.getLogger().handlers:
            h.flush()
        assert json.loads(path.read_text().splitlines()[-1])["msg"] == "hello"
    finally:
        for h in logging.getLogger().handlers:
            h.close()
        monkeypatch.delenv("MONI_LOG_FILE")
        logs.setup_logging()
