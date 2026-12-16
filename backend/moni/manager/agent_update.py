"""Agent versions compared with the manager's, and the command that updates an agent to the manager's version."""
from .. import __version__
from ..versions import older, parse  # noqa: F401  (parse: used by tests and callers)
from .enroll import IMAGE

_DIR = "/opt/moni-agent"


def outdated(agent_version: str | None, manager_version: str | None = None) -> bool | None:
    """True if the agent is older than the manager; None if either version is unknown (e.g. a development build)."""
    return older(agent_version, manager_version or __version__)


def linux_command(version: str | None = None) -> str:
    """For agents installed from the manager (/opt/moni-agent, image in .env); other setups follow docs/upgrade.md.
    Absolute paths only: the installer creates the directory as root with mode 0700, so a normal account cannot cd."""
    version = version or __version__
    compose = f"sudo docker compose --project-directory {_DIR} -f {_DIR}/compose.yaml"
    return (f"sudo sed -i 's|^MONI_AGENT_IMAGE=.*|MONI_AGENT_IMAGE={IMAGE}:{version}|' {_DIR}/.env "
            f"&& {compose} pull && {compose} up -d")
