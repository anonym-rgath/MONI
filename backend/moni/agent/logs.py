"""Last lines of a container or a systemd service, read on demand for troubleshooting. Nothing is stored or sent
on its own; only with MONI_LOGS=1.

Containers: Docker's log API through the socket proxy (GET /containers/{name}/logs, read only).
Services: the systemd journal of the host through libsystemd (ctypes, no extra package), opened under the read-only
host root (/host/root/var/log/journal and /run/log/journal). The agent needs read access to the journal files: the
group systemd-journal or adm of the host (MONI_JOURNAL_GID in compose.agent.yaml).
"""
import ctypes
import ctypes.util
import logging
import re
import threading
from datetime import datetime, timezone

from moni.timeutil import iso

log = logging.getLogger("moni.agent.logs")

MAX_LINES = 500
MAX_LINE = 2000  # characters per line, the rest is cut
MAX_BYTES = 4 * 1024 * 1024  # of a container log answer
_CONTAINER = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}")  # same as the socket proxy allowlist
_STAMP = re.compile(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z ")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


class LogError(Exception):
    """status and code go to the API; the text is fixed, never from the source."""

    def __init__(self, status: int, code: str, text: str):
        super().__init__(text)
        self.status, self.code, self.text = status, code, text


def _line(raw: str) -> str:
    text = _CONTROL.sub("", raw.rstrip("\r\n"))
    return text if len(text) <= MAX_LINE else text[:MAX_LINE] + " …"


def _demux(body: bytes) -> list[tuple[str, bytes]] | None:
    """Docker's multiplexed stream (containers without TTY): 8-byte header (stream, 0, 0, 0, size). None if not."""
    out, i = [], 0
    while i < len(body):
        head = body[i:i + 8]
        if len(head) < 8 or head[0] not in (0, 1, 2) or head[1:4] != b"\0\0\0":
            return None
        size = int.from_bytes(head[4:8], "big")
        out.append(("stderr" if head[0] == 2 else "stdout", body[i + 8:i + 8 + size]))
        i += 8 + size
    return out


def container_logs(client, name: str, lines: int, timeout: float) -> list[dict]:
    if not _CONTAINER.fullmatch(name):
        raise LogError(404, "log_source_not_found", "Container not found")
    # Docker sends the oldest of the requested lines first: a cut answer would lose the newest ones. If the answer
    # is larger than MAX_BYTES, ask again for fewer lines, so what is shown is always the real end of the log.
    tail = lines
    while True:
        status, body = client.raw(f"/containers/{name}/logs?stdout=1&stderr=1&timestamps=1&tail={tail}", timeout,
                                  MAX_BYTES + 1)
        if status != 200 or body is None or len(body) <= MAX_BYTES:
            break
        if tail == 1:
            raise LogError(503, "logs_unavailable", "The last log line is too large to show")
        tail = max(1, tail // 2)
    if status == 404:
        raise LogError(404, "log_source_not_found", "Container not found")
    if status == 403:
        raise LogError(503, "logs_unavailable",
                       "The socket proxy does not allow container logs; update compose.agent.yaml")
    if status != 200 or body is None:
        raise LogError(503, "logs_unavailable", "Docker API not reachable")
    frames = _demux(body)
    if frames is None:  # container with TTY: plain text, stdout and stderr mixed
        frames = [("stdout", body)]
    out = []
    for stream, chunk in frames:
        for raw in chunk.decode("utf-8", "replace").splitlines():
            m = _STAMP.match(raw)  # timestamps=1: "2026-12-16T13:00:00.123456789Z text"
            out.append({"time": f"{m[1]}Z" if m else None, "stream": stream, "text": _line(raw[m.end():] if m else raw)})
    return out[-lines:]


# --- systemd journal through libsystemd --------------------------------------------------------------------------

_SD_JOURNAL_OS_ROOT = 1 << 4  # open /var/log/journal and /run/log/journal below the given root
_lib = None
_lib_lock = threading.Lock()


def _libsystemd():
    global _lib
    with _lib_lock:
        if _lib is None:
            path = ctypes.util.find_library("systemd") or "libsystemd.so.0"
            try:
                lib = ctypes.CDLL(path)
            except OSError:
                _lib = False
                return None
            p, vp, sz = ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_size_t)
            for fn, args in (("sd_journal_open_directory", [vp, ctypes.c_char_p, ctypes.c_int]),
                             ("sd_journal_add_match", [p, ctypes.c_char_p, ctypes.c_size_t]),
                             ("sd_journal_add_disjunction", [p]),
                             ("sd_journal_seek_tail", [p]), ("sd_journal_previous", [p]),
                             ("sd_journal_get_data", [p, ctypes.c_char_p, vp, sz]),
                             ("sd_journal_get_realtime_usec", [p, ctypes.POINTER(ctypes.c_uint64)])):
                getattr(lib, fn).argtypes, getattr(lib, fn).restype = args, ctypes.c_int
            lib.sd_journal_close.argtypes, lib.sd_journal_close.restype = [p], None
            _lib = lib
        return _lib or None


def _field(lib, j, name: bytes) -> str | None:
    data, size = ctypes.c_void_p(), ctypes.c_size_t()
    if lib.sd_journal_get_data(j, name, ctypes.byref(data), ctypes.byref(size)) < 0:
        return None
    raw = ctypes.string_at(data, size.value)
    return raw.split(b"=", 1)[1].decode("utf-8", "replace") if b"=" in raw else None


def service_logs(root: str, unit: str, lines: int) -> list[dict]:
    lib = _libsystemd()
    if lib is None:
        raise LogError(503, "logs_unavailable", "The systemd journal cannot be read here (libsystemd missing)")
    j = ctypes.c_void_p()
    if lib.sd_journal_open_directory(ctypes.byref(j), root.encode(), _SD_JOURNAL_OS_ROOT) < 0:
        raise LogError(503, "logs_unavailable", "The systemd journal cannot be opened")
    try:
        u = unit.encode()
        # lines of the service itself, or systemd's own lines about it (started, failed, …)
        if lib.sd_journal_add_match(j, b"_SYSTEMD_UNIT=" + u, 0) < 0 or lib.sd_journal_add_disjunction(j) < 0 \
                or lib.sd_journal_add_match(j, b"UNIT=" + u, 0) < 0 or lib.sd_journal_seek_tail(j) < 0:
            raise LogError(503, "logs_unavailable", "The systemd journal cannot be read")
        out = []
        usec = ctypes.c_uint64()
        while len(out) < lines and lib.sd_journal_previous(j) > 0:
            text = _field(lib, j, b"MESSAGE")
            if text is None:
                continue
            prio = _field(lib, j, b"PRIORITY")
            when = None
            if lib.sd_journal_get_realtime_usec(j, ctypes.byref(usec)) >= 0:
                when = iso(datetime.fromtimestamp(usec.value / 1e6, timezone.utc))
            out.append({"time": when, "priority": int(prio) if prio and prio.isdigit() else None, "text": _line(text)})
        if not out:
            raise LogError(404, "log_source_not_found", "No journal lines for this service (or no read access)")
        return out[::-1]
    finally:
        lib.sd_journal_close(j)
