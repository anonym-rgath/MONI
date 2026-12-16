"""Server management of the manager. Token and header values live only encrypted in the DB."""
import hashlib
import json
import logging
import re
import secrets
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from urllib.parse import urlsplit

from .. import pki
from . import workflow
from ..secretbox import SecretBox

log = logging.getLogger("moni.manager.servers")

_HEADER_NAME = re.compile(r"^[A-Za-z0-9-]+$")
# control the connection/framing of the request; as a custom header they would allow request smuggling or proxy abuse
_FORBIDDEN_HEADERS = {"content-length", "transfer-encoding", "connection", "upgrade", "proxy-authorization", "te",
                      "trailer", "keep-alive"}
_UNREACHABLE_AFTER = 3
PUSH_TOKEN_PREFIX = "moni_push_"


@dataclass(frozen=True)
class Server:
    """Deliberately without token and header values, so repr() and API output are safe."""
    id: int
    name: str
    url: str | None
    is_local: bool
    header_names: list[str]
    enabled: bool
    status: str
    failures: int
    last_error: str | None
    last_seen: int | None
    last_ts: int | None
    created_at: int
    security: str  # "token" or "mtls" (D5)
    cert_not_after: int | None  # mtls only: expiry of the agent certificate (Unix seconds)
    muted_until: int | None  # alerts muted until (Unix seconds, D5)
    tags: list[str]
    parent_id: int | None  # depends on this server: no alerts while it is down
    connection: str = "pull"  # "pull": the manager polls the agent; "push": the agent sends to the manager


def _server(r: sqlite3.Row) -> Server:
    return Server(r["id"], r["name"], r["url"], bool(r["is_local"]), json.loads(r["header_names"]), bool(r["enabled"]),
                  r["status"], r["failures"], r["last_error"], r["last_seen"], r["last_ts"], r["created_at"],
                  r["security"], r["cert_not_after"], r["muted_until"],
                  workflow.server_tags(r["tags"]), r["parent_id"], r["connection"])


def _push_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_push_token() -> tuple[str, str]:
    """(token, hash); the token is shown once, only the hash is stored."""
    tok = PUSH_TOKEN_PREFIX + secrets.token_urlsafe(32)
    return tok, _push_hash(tok)


def _visible_ascii(value: str, allow_space: bool = False) -> bool:
    return all((0x21 if not allow_space else 0x20) <= ord(c) <= 0x7E for c in value)


def _check_secret(value, what: str, allow_space: bool = False) -> None:
    """Token and header values go into HTTP headers: visible ASCII. Error messages never name the value."""
    if not isinstance(value, str) or not value:
        raise ValueError(f"{what} must not be empty")
    if not _visible_ascii(value, allow_space):  # also covers surrogates, control characters and non-ASCII
        raise ValueError(f"{what} contains invalid characters")


def _check_url(url) -> None:
    if not isinstance(url, str) or not _visible_ascii(url):  # urlsplit would silently remove tab/CR/LF
        raise ValueError("URL is invalid (only visible ASCII without spaces allowed)")
    try:
        u = urlsplit(url)
        host, _ = u.hostname, u.port
    except ValueError:
        raise ValueError("URL is invalid") from None
    if u.scheme not in ("http", "https") or not host:
        raise ValueError("URL must start with http:// or https:// and contain a host")
    if "@" in u.netloc:
        raise ValueError("URL must not contain credentials")
    if "?" in url or "#" in url:  # empty ones too: the poller appends the API paths
        raise ValueError("URL must not contain a query or fragment (? or #)")


def _check_name(name) -> None:
    if not isinstance(name, str) or not name.strip() or len(name) > 64:
        raise ValueError("Name must be 1 to 64 characters long")
    if any(not c.isprintable() for c in name):
        raise ValueError("Name contains invalid characters")


class ServerStore:
    def __init__(self, conn: sqlite3.Connection, box: SecretBox):
        self._conn = conn
        self._box = box

    @contextmanager
    def _tx(self, immediate: bool = False):
        """Commits only if the transaction was started here; otherwise the caller decides (poller cycle)."""
        if self._conn.in_transaction:
            yield
            return
        if immediate:  # write lock before the SELECT, so checking and inserting are atomic
            self._conn.execute("BEGIN IMMEDIATE")
        with self._conn:
            yield

    def _row(self, server_id: int) -> sqlite3.Row | None:
        return self._conn.execute("SELECT * FROM servers WHERE id=?", (server_id,)).fetchone()

    def ensure_local(self, name: str) -> Server:
        with self._tx(immediate=True):
            r = self._conn.execute("SELECT * FROM servers WHERE is_local=1").fetchone()
            try:
                if r is None:
                    cur = self._conn.execute("INSERT INTO servers (name, is_local, created_at) VALUES (?, 1, strftime('%s','now'))", (name,))
                    return _server(self._row(cur.lastrowid))
                if r["name"] != name:
                    self._conn.execute("UPDATE servers SET name=? WHERE id=?", (name, r["id"]))
                    r = self._row(r["id"])
            except sqlite3.IntegrityError:
                raise ValueError("Name is already taken") from None
            return _server(r)

    def add(self, name: str, url: str, token: str, headers: dict[str, str] | None = None) -> Server:
        _check_name(name)
        _check_url(url)
        _check_secret(token, "Token")
        headers = dict(headers or {})
        for k, v in headers.items():
            if not isinstance(k, str) or not _HEADER_NAME.match(k):
                raise ValueError("Header name may only contain letters, digits and hyphens")
            if k.lower() == "authorization":
                raise ValueError("The Authorization header is reserved (agent token)")
            if k.lower() in _FORBIDDEN_HEADERS:
                raise ValueError(f"The header {k} is not allowed (controls the connection)")
            _check_secret(v, f"Value of header {k}", allow_space=True)
        try:
            with self._tx():
                cur = self._conn.execute(
                    "INSERT INTO servers (name, url, token_enc, headers_enc, header_names, created_at) "
                    "VALUES (?, ?, ?, ?, ?, strftime('%s','now'))",
                    (name, url, self._box.encrypt(token), self._box.encrypt(json.dumps(headers)), json.dumps(list(headers))))
        except sqlite3.IntegrityError:
            raise ValueError("Name is already taken") from None
        log.warning("Server %s added without mTLS (weaker variant, only behind a trusted proxy)", name)
        return _server(self._row(cur.lastrowid))

    def check_mtls(self, name: str, url: str) -> None:
        """Check everything that can be checked before pairing: afterwards the agent is paired and needs this entry."""
        _check_name(name)
        _check_url(url)
        u = urlsplit(url)
        if u.scheme != "https":
            raise ValueError("mTLS requires an https:// URL")
        if u.path not in ("", "/"):  # pairing and renewal address the agent directly under /api/v1
            raise ValueError("URL must not have a path for paired servers")
        pki.san_for_host(u.hostname)
        if self._conn.execute("SELECT 1 FROM servers WHERE name=?", (name,)).fetchone():
            raise ValueError("Name is already taken")

    def add_mtls(self, name: str, url: str, cert_not_after: int) -> Server:
        self.check_mtls(name, url)
        try:
            with self._tx():
                cur = self._conn.execute(
                    "INSERT INTO servers (name, url, security, cert_not_after, created_at) "
                    "VALUES (?, ?, 'mtls', ?, strftime('%s','now'))", (name, url, cert_not_after))
        except sqlite3.IntegrityError:
            raise ValueError("Name is already taken") from None
        return _server(self._row(cur.lastrowid))

    def add_push(self, name: str) -> tuple[Server, str]:
        """The agent connects to the manager: no URL, no credentials for the agent; returns the push token once."""
        _check_name(name)
        token, digest = new_push_token()
        try:
            with self._tx():
                cur = self._conn.execute(
                    "INSERT INTO servers (name, connection, push_token_hash, created_at) "
                    "VALUES (?, 'push', ?, strftime('%s','now'))", (name, digest))
        except sqlite3.IntegrityError:
            raise ValueError("Name is already taken") from None
        return _server(self._row(cur.lastrowid)), token

    def renew_push_token(self, server_id: int) -> str:
        """New token; the old one stops working at once. ValueError for a server that is not a push server."""
        token, digest = new_push_token()
        with self._tx():
            n = self._conn.execute("UPDATE servers SET push_token_hash=? WHERE id=? AND connection='push'",
                                   (digest, server_id)).rowcount
        if not n:
            raise ValueError("The server does not connect to the manager")
        return token

    def by_push_token(self, token: str) -> Server | None:
        if not token.startswith(PUSH_TOKEN_PREFIX) or len(token) > 128:
            return None
        r = self._conn.execute("SELECT * FROM servers WHERE push_token_hash=? AND connection='push'",
                               (_push_hash(token),)).fetchone()
        return _server(r) if r else None

    def list(self) -> list[Server]:
        return [_server(r) for r in self._conn.execute("SELECT * FROM servers ORDER BY id")]

    def get(self, server_id: int) -> Server | None:
        r = self._row(server_id)
        return _server(r) if r else None

    def delete(self, server_id: int) -> bool:
        from moni.manager import status_page
        with self._tx():
            if self._conn.execute("DELETE FROM servers WHERE id=? AND is_local=0", (server_id,)).rowcount:
                status_page.forget(self._conn, "servers", server_id)  # SQLite reuses the highest ID: no inherited opt-in
                return True
        if self._row(server_id) is not None:
            raise ValueError("The local server cannot be deleted")
        return False

    def set_enabled(self, server_id: int, enabled: bool) -> bool:
        with self._tx():
            return self._conn.execute("UPDATE servers SET enabled=? WHERE id=?", (int(enabled), server_id)).rowcount > 0

    def set_grouping(self, server_id: int, tags=None, parent_id=None, *, set_tags: bool, set_parent: bool) -> None:
        """Tags and dependency; raises ValueError with a fixed text."""
        with self._tx(immediate=True):
            if set_tags:
                self._conn.execute("UPDATE servers SET tags=? WHERE id=?",
                                   (json.dumps(workflow.normalize_tags(tags)), server_id))
            if set_parent:
                workflow.check_parent(self._conn, server_id, parent_id)
                self._conn.execute("UPDATE servers SET parent_id=? WHERE id=?", (parent_id, server_id))

    def set_muted(self, server_id: int, until: int | None) -> bool:
        with self._tx():
            return self._conn.execute("UPDATE servers SET muted_until=? WHERE id=?", (until, server_id)).rowcount > 0

    def credentials(self, server_id: int) -> tuple[str, dict[str, str]]:
        r = self._row(server_id)
        if r is None or r["token_enc"] is None:
            raise ValueError("No credentials for this server")
        return self._box.decrypt(r["token_enc"]), json.loads(self._box.decrypt(r["headers_enc"]))

    def record_success(self, server_id: int, now: int, last_ts: int, snapshot_json: str | None, info_json: str | None) -> None:
        with self._tx():
            self._conn.execute(
                "UPDATE servers SET status='ok', failures=0, last_error=NULL, last_seen=?, last_ts=?, "
            "last_snapshot=COALESCE(?, last_snapshot), "
                "agent_info=COALESCE(?, agent_info) WHERE id=?", (now, last_ts, snapshot_json, info_json, server_id))

    # `now` is still unused (signature per plan; reserved for an error timestamp).
    def record_failure(self, server_id: int, now: int, error: str, fatal: bool = False) -> str:
        with self._tx():
            self._conn.execute(
                "UPDATE servers SET failures=failures+1, last_error=?, status=CASE WHEN ? THEN 'error' "
                "WHEN failures+1>=? THEN 'unreachable' ELSE status END WHERE id=?",
                (error, int(fatal), _UNREACHABLE_AFTER, server_id))
            r = self._row(server_id)
        if r is None:
            raise ValueError("Server not found")
        return r["status"]

    def reencrypt_all(self) -> int:
        n = 0
        with self._tx():
            for r in self._conn.execute("SELECT id, token_enc, headers_enc FROM servers WHERE token_enc IS NOT NULL").fetchall():
                self._conn.execute("UPDATE servers SET token_enc=?, headers_enc=? WHERE id=?",
                                   (self._box.rotate(r["token_enc"]), self._box.rotate(r["headers_enc"]), r["id"]))
                n += 1
        return n
