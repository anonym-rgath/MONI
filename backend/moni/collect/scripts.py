"""Custom checks: scripts the operator puts into a fixed folder on the host (MONI_CHECKS_DIR).

The manager cannot send, change or start scripts; it only sees the results in the snapshot. Each script follows
the usual plugin convention: exit code 0 OK, 1 warning, 2 critical, anything else unknown; the first line of its
output is the message. Scripts run one after another in their own thread, so a slow one never delays a measurement.
"""
import logging
import os
import re
import signal
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path

from moni.timeutil import iso, utcnow

log = logging.getLogger("moni.scripts")

MAX_SCRIPTS = 50
MAX_OUTPUT = 4096  # bytes read from a script; the rest is dropped
MAX_TEXT = 300  # characters of the first line kept as the message
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
STATUS = {0: "ok", 1: "warning", 2: "critical"}
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_WINDOWS = sys.platform == "win32"
# Windows has no executable bit: the extension decides how a script is started
_WIN_RUN = {".ps1": ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"],
            ".bat": ["cmd.exe", "/d", "/c"], ".cmd": ["cmd.exe", "/d", "/c"], ".exe": []}


def check_name(path: Path) -> str:
    """Name shown and used as the metric label: the file name without the extension."""
    return path.stem if path.suffix else path.name


def _unsafe(path: Path, st: os.stat_result) -> str | None:
    """Reason why a file is skipped, or None. Only regular files that only their owner can change run."""
    if not stat.S_ISREG(st.st_mode):
        return "not a regular file"
    if _WINDOWS:
        return None if path.suffix.lower() in _WIN_RUN else "unknown extension (.ps1, .bat, .cmd or .exe)"
    if st.st_mode & 0o022:
        return "writable by group or others"
    if not os.access(path, os.X_OK):
        return "not executable for the agent"
    return None


def find(folder: Path) -> tuple[list[Path], list[str]]:
    """Scripts to run (sorted, at most MAX_SCRIPTS) and the reasons for files that are skipped."""
    skipped: list[str] = []
    try:
        st = folder.stat()
        if not _WINDOWS and st.st_mode & 0o022:
            return [], [f"{folder} is writable by group or others; no script runs"]
        entries = sorted(folder.iterdir(), key=lambda p: p.name)
    except FileNotFoundError:
        return [], []
    except OSError as e:
        return [], [f"{folder} cannot be read ({e.strerror})"]
    found: list[Path] = []
    names: dict[str, str] = {}
    for p in entries:
        if p.name.startswith(".") or p.name.endswith("~"):
            continue
        if not NAME.fullmatch(check_name(p)):
            skipped.append(f"{p.name}: name not allowed (letters, digits, ._- up to 64)")
            continue
        try:
            reason = _unsafe(p, p.lstat())  # lstat: a symbolic link is not followed
        except OSError as e:
            reason = e.strerror or "cannot be read"
        if not reason and check_name(p) in names:  # backup.sh and backup.py would share one result
            reason = f"same name as {names[check_name(p)]}"
        if reason:
            skipped.append(f"{p.name}: {reason}")
        elif len(found) >= MAX_SCRIPTS:
            skipped.append(f"{p.name}: more than {MAX_SCRIPTS} scripts")
        else:
            found.append(p)
            names[check_name(p)] = p.name
    return found, skipped


def _message(raw: bytes) -> str:
    text = raw[:MAX_OUTPUT].decode("utf-8", "replace").strip()
    first = text.splitlines()[0] if text else ""
    # plugin convention: performance data after "|" is not part of the message
    return _CONTROL.sub("", first.split("|", 1)[0]).strip()[:MAX_TEXT]


def _env(settings) -> dict[str, str]:
    """A small, fixed environment: no secrets of the agent reach the scripts."""
    keep = ("PATH", "LANG", "TZ", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env.update(HOST_PROC=settings.host_proc, HOST_SYS=settings.host_sys, HOST_ETC=settings.host_etc,
               HOST_ROOT=settings.host_root)
    return env


def run_one(path: Path, timeout: float, env: dict[str, str]) -> dict:
    """Runs one script and returns its result. Never raises."""
    cmd = [*_WIN_RUN[path.suffix.lower()], str(path)] if _WINDOWS else [str(path)]
    started = time.monotonic()
    extra = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if _WINDOWS else {"start_new_session": True}
    try:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                cwd=str(path.parent), env=env, close_fds=True, **extra)
    except OSError as e:
        return _result(path, "unknown", f"Cannot be started: {e.strerror or e}", started)
    kept = bytearray()
    reader = threading.Thread(target=_drain, args=(proc.stdout, kept), daemon=True)
    reader.start()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill(proc)
        reader.join(5)
        return _result(path, "unknown", f"No result within {timeout:g} s", started)
    reader.join(5)  # a child that keeps the pipe open must not hold up the runner
    out = bytes(kept)
    status = STATUS.get(proc.returncode, "unknown")
    text = _message(out or b"")
    if status == "unknown" and not text:
        text = f"Exit code {proc.returncode}"
    return _result(path, status, text, started)


def _drain(pipe, kept: bytearray) -> None:
    """Reads the script's output to the end, keeping only the first MAX_OUTPUT bytes in memory."""
    try:
        while chunk := pipe.read(65536):
            if len(kept) < MAX_OUTPUT:
                kept += chunk[:MAX_OUTPUT - len(kept)]
    except (OSError, ValueError):
        pass
    finally:
        pipe.close()


def _kill(proc: subprocess.Popen) -> None:
    """Ends the script and everything it started."""
    try:
        if _WINDOWS:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=10)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        proc.kill()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass


def _result(path: Path, status: str, text: str, started: float) -> dict:
    return {"name": check_name(path), "status": status, "text": text,
            "duration_seconds": round(time.monotonic() - started, 2), "ran_at": iso(utcnow())}


class ScriptRunner:
    """Runs the scripts of MONI_CHECKS_DIR every MONI_CHECKS_INTERVAL seconds."""

    def __init__(self, settings, clock=time.monotonic):
        self._settings = settings
        self._folder = Path(settings.checks_dir)
        self._clock = clock
        self._results: dict[str, dict] = {}
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._reported: set[str] = set()

    def results(self) -> list[dict]:
        with self._lock:
            return [self._results[k] for k in sorted(self._results)]

    def run_all(self) -> None:
        scripts, skipped = find(self._folder)
        for reason in skipped:  # each reason once, not every cycle
            if reason not in self._reported:
                self._reported.add(reason)
                log.warning("Script check skipped: %s", reason)
        env = _env(self._settings)
        names = set()
        for path in scripts:
            if self._stop.is_set():
                return
            r = run_one(path, self._settings.checks_timeout_seconds, env)
            names.add(r["name"])
            with self._lock:
                self._results[r["name"]] = r
        with self._lock:  # removed scripts disappear from the snapshot
            for gone in set(self._results) - names:
                del self._results[gone]

    def _loop(self) -> None:
        while not self._stop.is_set():
            begin = self._clock()
            try:
                self.run_all()
            except Exception:  # the thread must never die
                log.exception("Script checks failed")
            if self._stop.wait(max(1.0, self._settings.checks_interval_seconds - (self._clock() - begin))):
                break

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="moni-scripts", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

