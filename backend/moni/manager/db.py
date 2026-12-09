"""SQLite access of the manager: connection, versioned migrations, backup before upgrades."""
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import Request

from moni.errors import ApiProblem

MIGRATIONS_DIR = Path(__file__).parent / "migrations"


def _create_private(path: Path) -> None:
    """Creates the file with 0600 if it is missing; SQLite applies the mode to -wal and -shm.

    An existing file stays untouched: close() on an own descriptor releases, under POSIX, all locks of the
    process on this file, including those of open SQLite connections. A second process (CLI) would then delete
    -wal and -shm on close while the manager keeps writing.
    """
    if path.exists():
        return
    try:
        os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    except FileExistsError:  # created at the same time by another process
        pass


def connect(path: Path) -> sqlite3.Connection:
    """New connection. check_same_thread stays on: every thread/request opens its own."""
    _create_private(path)
    conn = sqlite3.connect(path)
    try:
        conn.row_factory = sqlite3.Row
        if conn.execute("PRAGMA journal_mode=WAL").fetchone()[0] != "wal":
            raise RuntimeError(f"WAL mode not available for {path}")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA synchronous=NORMAL")
    except BaseException:
        conn.close()
        raise
    return conn


@contextmanager
def request_conn(request: Request):
    """Connection for one request; open, use and close in the same thread (check_same_thread stays on).

    A sync dependency can run in a different thread than the endpoint, so never share it across functions.
    """
    try:
        conn = connect(request.app.state.settings.db_path)
        try:
            yield conn
        finally:
            conn.close()
    except sqlite3.OperationalError as e:  # poller cycle or CLI holds the write lock longer than busy_timeout
        if "locked" not in str(e) and "busy" not in str(e):
            raise
        raise ApiProblem(503, "database_busy", "Database is busy right now, please try again",
                            headers={"Retry-After": "5"}) from None


def _statements(sql: str):
    """Splits SQL into single statements (knows strings, comments and trigger blocks)."""
    buf = ""
    for piece in sql.split(";"):
        buf += piece + ";"
        if sqlite3.complete_statement(buf):
            stmt = buf.strip()
            buf = ""
            body = "\n".join(l for l in stmt.splitlines() if not l.strip().startswith("--"))
            if body.strip(" \t\r\n;"):
                yield stmt
    rest = "\n".join(l for l in buf[:-1].splitlines() if not l.strip().startswith("--")).strip()
    if rest:
        yield rest


def _pending(current: int) -> list[tuple[int, Path]]:
    files = sorted(MIGRATIONS_DIR.glob("[0-9][0-9][0-9][0-9]_*.sql"))
    return [(n, f) for f in files if (n := int(f.name[:4])) > current]


def _backup(path: Path, version: int) -> None:
    """Backup before the upgrade. Own read connection: the migrating one holds the write lock (WAL allows reading)."""
    # No second backup in a crash loop: after rollback the DB stays at the same version.
    if any(not b.name.endswith(".tmp") for b in path.parent.glob(f"{path.name}.bak-v{version}-*")):
        return
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    final = path.with_name(f"{path.name}.bak-v{version}-{stamp}")
    tmp = final.with_name(final.name + ".tmp")
    _create_private(tmp)
    src, bak = sqlite3.connect(path), sqlite3.connect(tmp)
    try:
        src.backup(bak)
        bak.close()
        os.replace(tmp, final)
    except BaseException:
        bak.close()
        tmp.unlink(missing_ok=True)
        raise
    finally:
        src.close()


def migrate(path: Path) -> int:
    path = Path(path)
    if not path.parent.is_dir():
        raise RuntimeError(f"Data directory {path.parent} does not exist")
    existed = path.exists()
    conn = connect(path)
    try:
        conn.isolation_level = None  # autocommit: BEGIN/COMMIT/ROLLBACK explicitly
        current = conn.execute("PRAGMA user_version").fetchone()[0]
        newest = max((int(f.name[:4]) for f in MIGRATIONS_DIR.glob("[0-9][0-9][0-9][0-9]_*.sql")), default=0)
        if current > newest:
            raise RuntimeError(f"Database version {current} is newer than this Moni version")
        # table rebuilds (DROP + RENAME) must not trigger ON DELETE CASCADE;
        # the PRAGMA only takes effect outside a transaction.
        conn.execute("PRAGMA foreign_keys=OFF")
        backed_up = False
        for n, f in _pending(current):
            try:
                # write lock before reading the version: app start and CLI can migrate at the same time.
                conn.execute("BEGIN IMMEDIATE")
                current = conn.execute("PRAGMA user_version").fetchone()[0]
                if current >= n:  # already applied by the other instance
                    conn.execute("COMMIT")
                    continue
                if not backed_up and existed and current > 0:
                    _backup(path, current)
                backed_up = True
                for stmt in _statements(f.read_text(encoding="utf-8")):
                    conn.execute(stmt)
                conn.execute(f"PRAGMA user_version = {n}")
                if conn.execute("PRAGMA foreign_key_check").fetchone():
                    raise sqlite3.IntegrityError("Foreign key violated")
                conn.execute("COMMIT")
            except Exception as e:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise RuntimeError(f"Migration {n} failed: {e}") from e
            current = n
        return current
    finally:
        conn.close()
