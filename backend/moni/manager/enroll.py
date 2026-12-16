"""Agent enrollment: the manager hands out an install script with a one-time token, the new agent registers itself.

Flow: an admin creates an enrollment (name, agent URL, operating system). The manager stores only the SHA-256 of a
fresh token and renders an install script that contains the token, the manager URL and the manager CA. The agent
starts unpaired, calls POST /api/v1/agent-enrollments/claim with the token and its pairing code (fingerprint and
pairing token, without URL), and the manager pairs it exactly like a manually entered pairing code
(pairing.add_server against the URL the admin entered). The enrollment is used up once the server is paired.

Never the token, the pairing code or script contents in logs, errors or the audit log.
"""
import base64
import hashlib
import re
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from moni import __version__
from .ca import ManagerPki
from .pairing import add_server, parse_code
from .servers import Server, ServerStore

VALID_SECONDS = 24 * 3600
CLAIM_SECONDS = 120  # a claim that has not finished by then (crash, timeout) frees the enrollment again
OS = ("linux", "windows")
IMAGE = "ghcr.io/anonym-rgath/moni-agent"
RELEASES = "https://github.com/anonym-rgath/MONI/releases/download"
_DIR = Path(__file__).parent / "installers"
# compose.agent.yaml: copied next to the templates in the manager image (Dockerfile), in the repository at the root
_COMPOSE = (_DIR / "compose.agent.yaml", Path(__file__).resolve().parents[3] / "compose.agent.yaml")
_QUOTES = "'\"`$\\"
_SAFE_NAME = re.compile(r"[^A-Za-z0-9 ._()-]")
INVALID = "Enrollment token is invalid or expired"


@dataclass(frozen=True)
class Enrollment:
    """Deliberately without the token hash."""
    id: int
    name: str
    url: str
    os: str
    created_by: str | None
    created_at: int
    expires_at: int


def _row(r: sqlite3.Row) -> Enrollment:
    return Enrollment(r["id"], r["name"], r["url"], r["os"], r["created_by"], r["created_at"], r["expires_at"])


def _hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def _prune(conn: sqlite3.Connection, now: int) -> None:
    conn.execute("DELETE FROM agent_enrollments WHERE expires_at <= ?", (now,))


def list_open(conn: sqlite3.Connection, now: int) -> list[Enrollment]:
    with conn:
        _prune(conn, now)
    return [_row(r) for r in conn.execute("SELECT * FROM agent_enrollments ORDER BY id")]


def create(conn: sqlite3.Connection, store: ServerStore, name: str, url: str, os_name: str, actor: str | None,
           now: int) -> tuple[Enrollment, str]:
    """Checks everything that pairing will check later, so a typo fails here and not on the new server."""
    if os_name not in OS:
        raise ValueError("Operating system must be linux or windows")
    url = url.rstrip("/") if isinstance(url, str) else url
    store.check_mtls(name, url)
    if any(c in url for c in _QUOTES):  # the URL goes into the script
        raise ValueError("URL contains invalid characters")  # name, https URL without path, host usable as certificate SAN, name free
    token = secrets.token_urlsafe(32)
    try:
        with conn:
            _prune(conn, now)
            cur = conn.execute(
                "INSERT INTO agent_enrollments (name, url, os, token_hash, created_by, created_at, expires_at) "
                "VALUES (?,?,?,?,?,?,?)", (name, url, os_name, _hash(token), actor, now, now + VALID_SECONDS))
    except sqlite3.IntegrityError:
        raise ValueError("An agent installation with this name is already waiting") from None
    return _row(conn.execute("SELECT * FROM agent_enrollments WHERE id=?", (cur.lastrowid,)).fetchone()), token


def delete(conn: sqlite3.Connection, enrollment_id: int) -> Enrollment | None:
    with conn:
        r = conn.execute("SELECT * FROM agent_enrollments WHERE id=?", (enrollment_id,)).fetchone()
        if r is not None:
            conn.execute("DELETE FROM agent_enrollments WHERE id=?", (enrollment_id,))
    return None if r is None else _row(r)


class EnrollError(Exception):
    """Fixed text; `status` and `code` for the API."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _take(conn: sqlite3.Connection, token, now: int) -> Enrollment:
    if not isinstance(token, str) or not token.isascii():
        raise EnrollError(401, "enroll_token_invalid", INVALID)
    conn.execute("BEGIN IMMEDIATE")  # check and mark atomically: two claims with the same token pair only once
    try:
        _prune(conn, now)
        r = conn.execute("SELECT * FROM agent_enrollments WHERE token_hash=?", (_hash(token),)).fetchone()
        if r is None:
            raise EnrollError(401, "enroll_token_invalid", INVALID)
        if r["claimed_at"] is not None and now - r["claimed_at"] < CLAIM_SECONDS:
            raise EnrollError(409, "enroll_in_progress", "This agent is being registered right now")
        conn.execute("UPDATE agent_enrollments SET claimed_at=? WHERE id=?", (now, r["id"]))
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    return _row(r)


def claim(conn: sqlite3.Connection, store: ServerStore, mp: ManagerPki, token, code, now: datetime,
          timeout: float) -> tuple[Enrollment, Server]:
    """Pairs the agent that presents `token`; raises EnrollError, ValueError or pairing.PairingError."""
    try:
        _, _, code_url = parse_code(code)
    except ValueError:
        raise EnrollError(422, "invalid_input", "Pairing code is invalid") from None
    if code_url is not None:  # the URL is the one the admin entered, never one the agent brings along
        raise EnrollError(422, "invalid_input", "Pairing code must not contain a URL")
    e = _take(conn, token, int(now.timestamp()))
    # cleanup by token hash, not by id: an admin may cancel during pairing, and SQLite may give the id to a new row
    try:
        server = add_server(store, mp, e.name, code, e.url, now, timeout)
    except BaseException:
        with conn:
            conn.execute("UPDATE agent_enrollments SET claimed_at=NULL WHERE token_hash=?", (_hash(token),))
        raise
    with conn:
        conn.execute("DELETE FROM agent_enrollments WHERE token_hash=?", (_hash(token),))
    return e, server


# --- install scripts ------------------------------------------------------------------------------------------

def _compose() -> str:
    for p in _COMPOSE:
        if p.is_file():
            return p.read_text(encoding="utf-8")
    raise OSError("compose.agent.yaml not found")


def check_manager_url(url) -> str:
    """https://host[:port] without path: the agent appends /api/v1/agent-enrollments/claim."""
    err = "Manager address must be https://host[:port]"
    if not isinstance(url, str) or not url or not all(0x21 <= ord(c) <= 0x7E for c in url):
        raise ValueError(err)
    url = url.rstrip("/")
    try:
        u = urlsplit(url)
        _ = u.port
    except ValueError:
        raise ValueError(err) from None
    if (u.scheme != "https" or not u.hostname or url != f"https://{u.netloc}" or "@" in u.netloc
            or any(c in url for c in _QUOTES)):
        raise ValueError(err)
    return url


def _port(url: str) -> int:
    return urlsplit(url).port or 443


def _fill(template: str, values: dict[str, str]) -> str:
    for k, v in values.items():
        template = template.replace("{{" + k + "}}", v)
    if "{{" in template:  # a forgotten placeholder would end up on the server
        raise RuntimeError("Unfilled placeholder in the install script")
    return template


def script(e: Enrollment, token: str, manager_url: str, ca_pem: bytes) -> tuple[str, str]:
    """Returns (file name, content). All inserted values are checked: URLs are visible ASCII without quotes,
    the token is base64url, the CA base64; the name is reduced to harmless characters. Raises ValueError only for
    the manager address, so check it with check_manager_url() before create()."""
    manager_url = check_manager_url(manager_url)
    values = {
        "NAME": _SAFE_NAME.sub("_", e.name),  # goes into echo/Write-Host strings
        "VERSION": __version__,
        "EXPIRES": datetime.fromtimestamp(e.expires_at, timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "MANAGER_URL": manager_url,
        "AGENT_URL": e.url,
        "AGENT_PORT": str(_port(e.url)),
        "TOKEN": token,
        "CA": base64.b64encode(ca_pem).decode(),
    }
    if e.os == "linux":
        values["IMAGE"] = f"{IMAGE}:{__version__}"
        values["COMPOSE"] = _compose().rstrip("\n")
        if "\nMONI_COMPOSE_EOF\n" in "\n" + values["COMPOSE"] + "\n":
            raise RuntimeError("compose.agent.yaml contains the heredoc delimiter")
        return "install-moni-agent.sh", _fill((_DIR / "install-moni-agent.sh").read_text(encoding="utf-8"), values)
    values["RELEASES"] = f"{RELEASES}/v{__version__}"
    return "install-moni-agent.ps1", _fill((_DIR / "install-moni-agent.ps1").read_text(encoding="utf-8"), values)
