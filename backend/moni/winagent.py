"""Entry point of the native Windows agent (moni-agent.exe, built with PyInstaller).

    moni-agent.exe              started by the service manager: runs as the Windows service MoniAgent
    moni-agent.exe run          in the foreground in a console (for trying things out)
    moni-agent.exe <command>    everything else goes to moni.cli, e.g. "pair code", "pair reset", "token create"

The configuration comes from %ProgramData%\\Moni\\agent\\agent.env (KEY=VALUE lines), so the service and the CLI in
an administrator's console see the same settings. Variables already set in the environment win. Only this module
imports pywin32; everything it needs on Linux for the tests is in plain functions.
"""
import logging
import os
import sys
from collections.abc import Mapping, MutableMapping

from moni.logs import setup_logging

SERVICE_NAME = "MoniAgent"
ENV_FILE = "agent.env"
_KEY_CHARS = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_")

USAGE = """Usage: moni-agent.exe run | pair code | pair reset | token create --name NAME | token list | token revoke ID
Without arguments the program only runs as the Windows service MoniAgent (Start-Service MoniAgent)."""

log = logging.getLogger("moni.winagent")


def data_dir(env: Mapping[str, str]) -> str:
    return env.get("MONI_DATA_DIR") or os.path.join(env.get("ProgramData", r"C:\ProgramData"), "Moni", "agent")


def parse_env_file(text: str) -> dict[str, str]:
    """KEY=VALUE per line, # starts a comment line, quotes around the value are removed. Invalid lines are skipped
    without echoing them (they might contain a secret)."""
    out = {}
    for n, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if not sep or not key or not set(key) <= _KEY_CHARS:
            log.warning("%s line %d ignored: not KEY=VALUE", ENV_FILE, n)
            continue
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        out[key] = value
    return out


def load_env_file(env: MutableMapping[str, str]) -> None:
    path = os.path.join(data_dir(env), ENV_FILE)
    try:
        with open(path, encoding="utf-8-sig") as f:  # -sig: Notepad and PowerShell 5 like to write a BOM
            values = parse_env_file(f.read())
    except FileNotFoundError:
        return
    for k, v in values.items():
        env.setdefault(k, v)


def prepare(env: MutableMapping[str, str]) -> None:
    """Agent role, data directory and the log file next to it; then the variables from agent.env."""
    load_env_file(env)
    env.setdefault("MONI_ROLE", "agent")
    env.setdefault("MONI_DATA_DIR", data_dir(env))
    env.setdefault("MONI_LOG_FILE", os.path.join(env["MONI_DATA_DIR"], "logs", "agent.log"))


def build_server():
    """The same server as python -m moni in the container (TLS state, mTLS, collector)."""
    from pathlib import Path

    import uvicorn

    from moni.__main__ import build_agent_server, server_args
    from moni.agent.tls import TlsState
    from moni.config import Settings
    from moni.timeutil import utcnow

    s = Settings.from_env()
    if s.tls == "on":
        state = TlsState(Path(s.data_dir))
        state.ensure(utcnow())
        return build_agent_server(s, state)
    return uvicorn.Server(uvicorn.Config("moni.app:create_app", factory=True, log_config=None, **server_args(s)))


def _service_class():
    import servicemanager
    import win32service
    import win32serviceutil

    class AgentService(win32serviceutil.ServiceFramework):
        _svc_name_ = SERVICE_NAME
        _svc_display_name_ = "Moni Agent"
        _svc_description_ = "Measures this Windows host and provides the data to the Moni manager through an encrypted API."

        def __init__(self, args):
            super().__init__(args)
            self.server = None

        def SvcStop(self):
            self.ReportServiceStatus(win32service.SERVICE_STOP_PENDING)
            if self.server is not None:
                self.server.should_exit = True

        def SvcDoRun(self):
            try:
                self.server = build_server()
                self.server.run()  # returns after should_exit; uvicorn skips signal handlers outside the main thread
            except Exception as e:  # into the Windows event log as well: the log file may be the problem
                logging.getLogger("moni.winagent").exception("Agent stopped with an error")
                servicemanager.LogErrorMsg(f"Moni agent stopped with an error: {type(e).__name__}")
                raise

    return AgentService, servicemanager


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    prepare(os.environ)
    if not argv:
        setup_logging()
        service, servicemanager = _service_class()
        servicemanager.Initialize()
        servicemanager.PrepareToHostSingle(service)
        try:
            servicemanager.StartServiceCtrlDispatcher()
        except Exception:  # started by hand instead of by the service manager
            print(USAGE, file=sys.stderr)
            return 2
        return 0
    if argv == ["run"]:
        os.environ["MONI_LOG_FILE"] = ""  # in the console: log to the console
        setup_logging()
        build_server().run()
        return 0
    if argv[0] in ("-h", "--help", "help"):
        print(USAGE)
        return 0
    from moni import cli
    return cli.main(argv)


if __name__ == "__main__":
    sys.exit(main())
