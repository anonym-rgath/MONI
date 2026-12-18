"""Backup of the manager's data directory as one archive, while the manager runs (docs/backup.md)."""
import os
import sqlite3
import tarfile
from pathlib import Path

from ..config import Settings
from ..fsutil import write_temp
from ..timeutil import utcnow


def create(s: Settings, target: Path) -> Path:
    """Write <target>/moni-backup-<UTC timestamp>.tgz and return its path. Restored by unpacking it into the data
    directory, like the whole-volume archive. The database goes in as a consistent copy (SQLite backup API, safe while
    the manager writes), without its -wal and -shm files and the copies from before migrations; the target folder and
    the default backups folder stay out. Mode 0600: the archive holds the HTTPS key in plain text."""
    if s.role != "manager":
        raise ValueError("Backups exist only in the manager role")
    data, db_path = Path(s.data_dir).absolute(), s.db_path
    if not db_path.is_file():  # sqlite3.connect would create an empty database
        raise ValueError(f"No database at {db_path}")
    target = target.absolute()
    if target.resolve() == data.resolve():
        raise ValueError("The backup folder must not be the data directory itself")
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    final = target / f"moni-backup-{utcnow().strftime('%Y%m%d%H%M%S')}.tgz"
    if final.exists():
        raise ValueError(f"{final} already exists")
    leave_out = (target.resolve(), (data / "backups").resolve())

    def keep(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
        p = (data / info.name).resolve()
        return None if any(p == d or d in p.parents for d in leave_out) else info

    copy = write_temp(target / db_path.name, b"")
    tmp = write_temp(final, b"")
    try:
        src, dst = sqlite3.connect(db_path), sqlite3.connect(copy)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        with open(tmp, "r+b") as f:
            with tarfile.open(fileobj=f, mode="w:gz") as tar:
                tar.add(copy, arcname=db_path.name)
                for p in sorted(data.iterdir()):
                    if not p.name.startswith(db_path.name):  # moni.db itself, -wal, -shm, .bak-v*
                        tar.add(p, arcname=p.name, filter=keep)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, final)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    finally:
        copy.unlink(missing_ok=True)
        Path(f"{copy}-journal").unlink(missing_ok=True)
    return final
