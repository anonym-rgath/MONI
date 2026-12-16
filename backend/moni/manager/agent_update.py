"""Agent versions compared with the manager's, and the command that updates an agent to the manager's version."""
import re

from .. import __version__
from .enroll import IMAGE

_DIR = "/opt/moni-agent"

# Bounded components: the agent reports its version, and an absurd one must count as unknown, not raise.
_VERSION = re.compile(r"(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-rc\.(\d{1,9}))?")


def parse(version: str | None) -> tuple[int, int, int, float] | None:
    """3.1.0-rc.2 -> (3, 1, 0, 2); a final version sorts after its release candidates. None if not readable."""
    m = _VERSION.fullmatch(version or "")
    if m is None:
        return None
    return int(m[1]), int(m[2]), int(m[3]), float(m[4]) if m[4] is not None else float("inf")


def outdated(agent_version: str | None, manager_version: str | None = None) -> bool | None:
    """True if the agent is older than the manager; None if either version is unknown (e.g. a development build)."""
    a, m = parse(agent_version), parse(manager_version or __version__)
    if a is None or m is None:
        return None
    return a < m


def linux_command(version: str | None = None) -> str:
    """For agents installed from the manager (/opt/moni-agent, image in .env); other setups follow docs/upgrade.md.
    Absolute paths only: the installer creates the directory as root with mode 0700, so a normal account cannot cd."""
    version = version or __version__
    compose = f"sudo docker compose --project-directory {_DIR} -f {_DIR}/compose.yaml"
    return (f"sudo sed -i 's|^MONI_AGENT_IMAGE=.*|MONI_AGENT_IMAGE={IMAGE}:{version}|' {_DIR}/.env "
            f"&& {compose} pull && {compose} up -d")
