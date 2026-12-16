"""Automatic update of the Windows agent to the manager's version (opt-in with MONI_AUTO_UPDATE=1).

The agent runs under its own unprivileged account and cannot replace its program. It only notes the wish in
<data dir>/update/request.json; the scheduled task "Moni Agent Update" (windows/update.ps1, runs as SYSTEM) picks it
up, downloads that release from GitHub, checks it against the release's SHA-256 file and installs it with its own
install.ps1. The task trusts nothing in the request but the version number, and never goes back to an older version.

The manager's version only counts from authenticated traffic: a poll that passed the agent's token or certificate
check (header X-Moni-Manager-Version), or the answer of the manager to a push over verified TLS.
"""
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path

from moni import __version__
from moni.config import Settings
from moni.versions import older, parse

log = logging.getLogger("moni.agent.autoupdate")
HEADER = "X-Moni-Manager-Version"
AGAIN_AFTER = 6 * 3600  # the task drops a request it could not fulfil; ask again for the same version after this


class Updater:
    def __init__(self, settings: Settings, platform: str = sys.platform, version: str = __version__,
                 clock=time.monotonic, status_dir: Path | None = None):
        self._enabled = settings.auto_update and platform == "win32"
        self._dir = Path(settings.data_dir) / "update"
        # written by the task as SYSTEM, only readable for the agent (windows/update.ps1)
        self._status = status_dir or Path(os.environ.get("ProgramData", r"C:\ProgramData")) / "Moni" / "update-status"
        self._version = version
        self._requested: tuple[str, float] | None = None  # version and when
        self._clock = clock
        self._lock = threading.Lock()
        if settings.auto_update and platform != "win32":
            log.warning("MONI_AUTO_UPDATE only works for the Windows agent; update this agent as in docs/upgrade.md")

    def note(self, manager_version: str | None) -> None:
        """Called with the manager's version from authenticated traffic; asks for an update if it is newer."""
        if not self._enabled or parse(manager_version) is None or older(self._version, manager_version) is not True:
            return
        with self._lock:
            now = self._clock()
            if self._requested and self._requested[0] == manager_version and now - self._requested[1] < AGAIN_AFTER:
                return
            self._requested = (manager_version, now)  # also on failure: try again after AGAIN_AFTER, log once
            try:
                self._dir.mkdir(parents=True, exist_ok=True)
                tmp = self._dir / "request.json.tmp"
                tmp.write_text(json.dumps({"version": manager_version, "requested_at": int(time.time())}),
                               encoding="utf-8")
                os.replace(tmp, self._dir / "request.json")
            except OSError as e:  # an optional update must never stop the measurements
                log.warning("Update request cannot be written (%s); trying again later", type(e).__name__)
                return
        log.info("Manager runs %s, this agent %s: update requested, the task installs it within 15 minutes",
                 manager_version, self._version)

    def info(self) -> dict:
        """For GET /api/v1/info: whether the agent updates itself, the pending wish and the task's last result."""
        out = {"enabled": self._enabled, "requested": None, "last_result": None}
        if not self._enabled:
            return out
        try:
            out["requested"] = json.loads((self._dir / "request.json").read_text(encoding="utf-8")).get("version")
        except (OSError, ValueError, AttributeError):
            pass
        try:
            r = json.loads((self._status / "result.json").read_text(encoding="utf-8-sig"))
            if isinstance(r, dict):
                out["last_result"] = {k: (v[:300] if isinstance(v, str) else v) for k in ("version", "ok", "message", "at")
                                      if isinstance(v := r.get(k), (str, int, bool)) or v is None}
        except (OSError, ValueError):
            pass
        return out
