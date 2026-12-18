import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
_ENV = re.compile(r"(?m)^\s+- ([A-Z][A-Z0-9_]*)=")
# Settings only an agent has: the address in its pairing code, self-registration and sending to the manager
AGENT_ONLY = {"MONI_PUBLIC_URL", "MONI_ENROLL_URL", "MONI_ENROLL_TOKEN", "MONI_ENROLL_CA",
              "MONI_PUSH_URL", "MONI_PUSH_TOKEN", "MONI_PUSH_CA"}


def _environment(name: str) -> set[str]:
    return set(_ENV.findall((REPO / name).read_text(encoding="utf-8")))


def test_manager_passes_on_the_agent_measuring_settings():
    # The manager measures its own host with the same collector as an agent. A setting compose.agent.yaml passes on
    # but compose.manager.yaml does not would stay in the manager's .env and be ignored without a warning.
    agent = _environment("compose.agent.yaml")
    assert "MONI_COLLECT_INTERVAL" in agent  # the pattern still finds the environment entries
    missing = agent - AGENT_ONLY - _environment("compose.manager.yaml")
    assert not missing, f"compose.manager.yaml does not pass on {sorted(missing)}"
