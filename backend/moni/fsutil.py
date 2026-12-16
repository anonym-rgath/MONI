import os
import secrets
import sys
from pathlib import Path


def lock_exclusive(fd: int) -> None:
    """Block until this process holds the exclusive lock on the open file; closing the descriptor releases it.
    flock on Linux; on Windows (agent as a service, CLI in a console) msvcrt locks the first byte."""
    if sys.platform == "win32":
        import msvcrt
        while True:
            try:
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)  # tries for about 10 s, then raises
                return
            except OSError:
                continue
    import fcntl
    fcntl.flock(fd, fcntl.LOCK_EX)


def write_temp(path: Path, data: bytes) -> Path:
    """Write a temporary file next to `path` with 0600 and fsync it; the caller puts it in place with os.replace."""
    tmp = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            os.fchmod(f.fileno(), 0o600)  # independent of umask and file system
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return tmp


def write_private(path: Path, data: bytes) -> None:
    """Write atomically (tmp, fsync, replace) with 0600."""
    tmp = write_temp(path, data)
    try:
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
