"""Whether local accounts must set up two-factor authentication; stored in meta, off by default."""
import sqlite3

_KEY = "two_factor_required"


def two_factor_required(conn: sqlite3.Connection) -> bool:
    r = conn.execute("SELECT value FROM meta WHERE key=?", (_KEY,)).fetchone()
    return r is not None and r["value"] == "1"


def set_two_factor_required(conn: sqlite3.Connection, required: bool) -> None:
    """The caller holds the transaction."""
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (_KEY, "1" if required else "0"))
