"""Polling the agents: parallel over HTTP, gap filling via /history, one DB write cycle per tick."""
import functools
import http.client
import json
import logging
import sqlite3
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import datetime, timezone

from .. import __version__, netguard, pki
from ..auth import audit
from ..auth.sessions import SessionStore
from ..collector import Collector
from ..config import Settings
from ..secretbox import SecretBox, SecretError
from ..timeutil import iso, parse_iso
from . import alerting, db, tsdb
from .ingest import Inbox
from .selfmetrics import PollStats
from .servers import ServerStore

log = logging.getLogger("moni.poller")

_MAX_BYTES = 20 * 1024 * 1024
_MAINTENANCE_EVERY = 300
_INFO_EVERY = 300
_MAX_FUTURE = 300
_MAX_PAST = 3 * 3600
_MAX_WORKERS = 32  # one worker per server, so hanging agents do not crowd out others
_GRACE = 5  # seconds beyond 3 requests x timeout before a poll counts as hanging
_CERTS_EVERY = 600  # re-read the manager's certificate files for the expiry alert
_RENEW_BEFORE = 30 * 86400  # renew the agent certificate from 30 days remaining validity (D1)
_RENEW_RETRY = 3600  # after a failure try again after an hour at the earliest, same for pki.ensure
_HTTPS_EVERY = 86400  # check the manager's HTTPS certificate once a day (D7)


class AgentError(Exception):
    """Polling error. `message` is a fixed text without secrets, URLs or response contents."""

    def __init__(self, message: str, fatal: bool = False, status: int | None = None):
        super().__init__(message)
        self.message = message
        self.fatal = fatal
        self.status = status  # HTTP status of the agent response, otherwise None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # never follow: 3xx becomes an HTTPError
        return None


# No proxy from HTTP(S)_PROXY: token and headers would otherwise go to a third party.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect, netguard.HTTPHandler,
                                      netguard.HTTPSHandler)
_TLS_FAILED = "Agent TLS verification failed"


def _ssl_error(e: ssl.SSLError) -> AgentError:
    """An aborted connection is not a verification error: only verification and TLS alerts are fatal (P4-R4)."""
    if isinstance(e, (ssl.SSLEOFError, ssl.SSLZeroReturnError)):
        return AgentError("Agent unreachable")
    return AgentError(_TLS_FAILED, fatal=True)


@functools.cache
def _system_context() -> ssl.SSLContext:
    return pki.client_context(None)  # token server with https: system trust store, never the Moni CA (D5)


class AgentClient:
    def __init__(self, url: str, token: str, headers: dict[str, str], timeout: float,
                 ssl_context: ssl.SSLContext | None = None):
        """With `ssl_context` (mTLS) the client certificate authenticates, without an Authorization header."""
        self._base = url.rstrip("/")
        auth = {} if ssl_context is not None else {"Authorization": f"Bearer {token}"}
        # own User-Agent: Cloudflare's Browser Integrity Check blocks "Python-urllib" (error 1010); a header set by the admin wins
        self._headers = {"User-Agent": f"moni/{__version__}", **headers, **auth, "Accept": "application/json",
                         "X-Moni-Manager-Version": __version__}  # the agent may update itself to it (autoupdate.py)
        self._timeout = timeout
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect, netguard.HTTPHandler,
                                                   netguard.HTTPSHandler(context=ssl_context or _system_context()))

    def __repr__(self) -> str:
        return "AgentClient(…)"

    def get(self, path: str, params: dict | None = None, expect: type = dict) -> dict | list:
        """`expect=list` only for responses that are a list by contract (e.g. /tokens)."""
        url = self._base + path + ("?" + urllib.parse.urlencode(params) if params else "")
        return self._request("GET", url, None, expect)

    def post(self, path: str, body: dict) -> dict | None:
        """None for an empty response (204)."""
        return self._request("POST", self._base + path, json.dumps(body).encode(), dict)

    def delete(self, path: str) -> None:
        self._request("DELETE", self._base + path, None, dict)

    def _request(self, method: str, url: str, data: bytes | None, expect: type):
        if urllib.parse.urlsplit(url).scheme not in ("http", "https"):
            raise AgentError("Agent URL must start with http:// or https://", fatal=True)
        headers = self._headers if data is None else {**self._headers, "Content-Type": "application/json"}
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        err = body = None
        deadline = time.monotonic() + self._timeout  # overall deadline: the urllib timeout only applies per socket operation
        try:
            with self._opener.open(req, timeout=self._timeout) as resp:
                body = bytearray()
                while len(body) <= _MAX_BYTES and (chunk := resp.read1(65536)):
                    body += chunk
                    if time.monotonic() > deadline:  # trickling agent
                        raise TimeoutError
        except urllib.error.HTTPError as e:
            e.close()
            err = AgentError("Agent rejects the token", fatal=True, status=e.code) if e.code in (401, 403) else \
                AgentError(f"Agent responds with HTTP {e.code}", status=e.code)
        except ssl.SSLError as e:  # also while reading, e.g. when the agent rejects the client certificate (TLS 1.3)
            err = _ssl_error(e)
        except urllib.error.URLError as e:
            err = _ssl_error(e.reason) if isinstance(e.reason, ssl.SSLError) else AgentError("Agent unreachable")
        except (OSError, http.client.HTTPException, ValueError):  # URLError, timeout, abort, broken response
            err = AgentError("Agent unreachable")
        if err is None:
            if not body and method != "GET":
                return None
            try:
                data = json.loads(body) if len(body) <= _MAX_BYTES else None
            except ValueError:
                data = None
            if not isinstance(data, expect):
                err = AgentError("Invalid response from the agent")
        if err is not None:  # outside of except: no __context__ with request or response details
            raise err
        return data


def _ts(snap) -> int | None:
    try:
        return int(parse_iso(snap["timestamp"]).timestamp())
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        return None


def _dumps(obj) -> str | None:
    """Store standard JSON only: the API outputs the text unchanged."""
    try:
        return json.dumps(obj, allow_nan=False)
    except ValueError:
        return None


def fetch_new(client: AgentClient, last_ts: int | None, now: int, interval: int) -> list[dict]:
    snaps = []
    if last_ts is not None and now - last_ts > interval:  # P2-R8: every missed agent tick is caught up
        try:
            points = client.get("/api/v1/history", {"since": iso(datetime.fromtimestamp(last_ts, timezone.utc))}).get("points")
            if not isinstance(points, list):
                raise AgentError("Invalid response from the agent")
            snaps = list(points)
        except AgentError as e:
            if e.fatal:
                raise
            log.info("Gap filling skipped, gap remains: %s", e.message)  # otherwise a too large history locks the server out
    snaps.append(client.get("/api/v1/snapshot"))
    out, seen = [], set()
    for s in snaps:
        if not isinstance(s, dict):
            raise AgentError("Invalid response from the agent")
        v = s.get("schema_version")
        if not (type(v) is int and v == 1):
            raise AgentError(f"Snapshot schema {v if type(v) is int else '?'} is not supported", fatal=True)
        ts = _ts(s)
        if ts is None or (last_ts is not None and ts <= last_ts) or ts in seen:
            continue
        seen.add(ts)
        out.append(s)
    return out


class Poller:
    def __init__(self, settings: Settings, box: SecretBox, collector: Collector, client_factory=AgentClient, pki=None,
                 inbox: Inbox | None = None):
        self._settings = settings
        self.inbox = inbox or Inbox()  # points from agents that connect to the manager (ingest.py)
        self._pki = pki  # ManagerPki; without it mTLS servers cannot be polled
        self._box = box
        self._collector = collector
        self._client_factory = client_factory
        self._conn: sqlite3.Connection | None = None
        self._last_maintenance: int | None = None
        self._ensured_at: int | None = None
        self._https_at: int | None = None
        self._certs: tuple[int, dict[str, int]] | None = None  # (read at, expiries) for _cert_expiries
        self._info_at: dict[int, int] = {}  # time of the last info attempt, successful or not
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.stats = PollStats()

    def alive(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def _fetch(self, server, client, now: int):
        """Runs in the worker thread: HTTP only, no DB."""
        try:
            snaps = fetch_new(client, server.last_ts, now, self._settings.collect_interval_seconds)
            info = None
            if server.id not in self._info_at or now - self._info_at[server.id] >= _INFO_EVERY:
                self._info_at[server.id] = now  # one key per server, only this worker writes it
                try:
                    info = client.get("/api/v1/info")
                except AgentError:
                    pass  # info is a side issue; next attempt after _INFO_EVERY
            return snaps, info
        except AgentError as e:
            return e
        except Exception as e:  # an unexpected response shape must not drag other servers down
            log.error("Polling %s failed (%s)", server.name, type(e).__name__)
            return AgentError("Invalid response from the agent")

    def _fail(self, store: ServerStore, server, now: int, message: str, fatal: bool = False) -> None:
        status = store.record_failure(server.id, now, message, fatal=fatal)
        self.stats.fail(server.name)
        # warning only on status change, not every 15 s
        log.log(logging.WARNING if status != server.status else logging.DEBUG,
                "Polling %s failed: %s (status %s)", server.name, message, status)

    def _write(self, store: ServerStore, server, result, now: int) -> None:
        if isinstance(result, AgentError):
            return self._fail(store, server, now, result.message, result.fatal)
        snaps, info = result
        if not snaps:  # nothing new since last_ts: is the agent (or the local collector) hanging?
            if now - (server.last_seen or server.created_at) > 2 * self._settings.collect_interval_seconds:
                self._fail(store, server, now, "Local measurement delivers no new data" if server.is_local
                           else "Agent has not sent data" if server.connection == "push"
                           else "Agent delivers no new data")
            return
        plausible = [s for s in snaps if now - _MAX_PAST <= _ts(s) <= now + _MAX_FUTURE]
        if not plausible:
            return self._fail(store, server, now, "Agent timestamp implausible")
        newest = tsdb.write_snapshots(self._conn, server.id, plausible)
        snap_json = _dumps(max(plausible, key=_ts))
        if snap_json is None:  # values are still in the time series; the API returns the previous snapshot
            log.warning("Snapshot from %s cannot be stored as JSON (NaN/inf), previous one stays", server.name)
        store.record_success(server.id, now, newest, snap_json, _dumps(info) if info else None)

    def _store(self, store: ServerStore, server, result, now: int) -> None:
        """Own savepoint per server: broken data from one agent only rolls back its own writes."""
        conn = self._conn
        conn.execute("SAVEPOINT server")
        try:
            self._write(store, server, result, now)
        except sqlite3.OperationalError:  # DB problem (e.g. locked), not the agent's fault: whole cycle
            raise
        except Exception as e:
            conn.execute("ROLLBACK TO server")
            if store.get(server.id) is not None:  # deleted during the poll: nothing left to record
                log.error("Response from %s cannot be stored (%s)", server.name, type(e).__name__)
                self._fail(store, server, now, "Invalid response from the agent", fatal=True)
        conn.execute("RELEASE server")

    def _timed(self, server, client, now: int):
        """The worker never writes metrics, it only returns the duration along with the result."""
        t0 = time.monotonic()
        return self._fetch(server, client, now), time.monotonic() - t0

    def _fetch_all(self, jobs, now: int) -> dict:
        """In parallel, outside any DB transaction; stragglers do not block the cycle."""
        ex = ThreadPoolExecutor(max_workers=max(1, min(_MAX_WORKERS, len(jobs))))
        start = time.monotonic()
        try:
            futs = {ex.submit(self._timed, s, c, now): s for s, c in jobs}
            pending, end = set(futs), time.monotonic() + self._settings.poll_timeout_seconds * 3 + _GRACE
            while pending and not self._stop.is_set() and (left := end - time.monotonic()) > 0:
                _, pending = wait(pending, timeout=min(left, 0.5))  # in steps, so that stop() takes effect
            out = {}
            for f, s in futs.items():
                if f in pending:
                    out[s.id], seconds = AgentError("Agent unreachable"), time.monotonic() - start
                else:
                    out[s.id], seconds = f.result()
                self.stats.record(s.name, seconds)
            return out
        finally:
            ex.shutdown(wait=False, cancel_futures=True)

    def _maintain(self, now: int) -> bool:
        """Downsampling and cleanup in their own savepoint: an error must not cost the cycle's server data."""
        conn = self._conn
        conn.execute("SAVEPOINT maintenance")
        try:
            tsdb.rollup(conn, now)
            tsdb.prune(conn, now, self._settings)
            SessionStore(conn, self._settings).purge_expired(now)  # both join the open transaction
            audit.prune(conn, now - audit.RETENTION_DAYS * 86400)
            alerting.prune(conn, now)
        except Exception as e:
            conn.execute("ROLLBACK TO maintenance")
            conn.execute("RELEASE maintenance")
            log.error("Downsampling failed (%s), retrying in the next cycle", type(e).__name__)
            return False
        conn.execute("RELEASE maintenance")
        return True

    def poll_once(self, now: int) -> None:
        if self._conn is None:
            self._conn = db.connect(self._settings.db_path)
        conn = self._conn
        store = ServerStore(conn, self._box)
        servers = store.list()
        self.inbox.drop({s.id for s in servers if s.connection == "push" and s.enabled})
        enabled = [s for s in servers if s.enabled]
        results, jobs = {}, []
        for s in enabled:
            if s.connection == "push":  # the agent sent them; checked in the ingest route, filtered here
                snaps, info = self.inbox.take(s.id)
                results[s.id] = ([x for x in snaps if s.last_ts is None or _ts(x) > s.last_ts], info)
                continue
            if s.is_local:  # all points since last_ts from the buffer, not just the newest (P2-R8)
                snaps = [self._collector.latest()] if s.last_ts is None else \
                    self._collector.history(datetime.fromtimestamp(s.last_ts, timezone.utc))[0]
                results[s.id] = ([x for x in snaps if x is not None and (ts := _ts(x)) is not None
                                  and (s.last_ts is None or ts > s.last_ts)], None)
                continue
            timeout = self._settings.poll_timeout_seconds
            if s.security == "mtls":
                try:
                    if self._pki is None:
                        raise ValueError
                    ctx = self._pki.client_context()
                except (SecretError, OSError, ValueError):  # ssl.SSLError is an OSError; text without details
                    results[s.id] = AgentError("Client certificate not available", fatal=True)
                    continue
                jobs.append((s, self._client_factory(s.url, "", {}, timeout, ssl_context=ctx)))
                continue
            try:
                token, headers = store.credentials(s.id)
                if not isinstance(headers, dict):
                    raise ValueError
            except (SecretError, ValueError):  # wrong key or broken row; text without details
                results[s.id] = AgentError("Credentials cannot be decrypted", fatal=True)
                continue
            jobs.append((s, self._client_factory(s.url, token, headers, timeout)))
        if jobs:
            results.update(self._fetch_all(jobs, now))
        if self._stop.is_set():
            return
        maintenance = self._last_maintenance is None or now - self._last_maintenance >= _MAINTENANCE_EVERY
        conn.execute("BEGIN IMMEDIATE")
        try:
            for s in enabled:
                self._store(store, s, results[s.id], now)
            if maintenance:
                maintenance = self._maintain(now)
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        if maintenance:
            self._last_maintenance = now
        if not self._stop.is_set():
            self._alerts(now)
        self._renew_certs(now)

    def _alerts(self, now: int) -> None:
        """Own short transaction after the commit: an error only costs the evaluation, not the server data."""
        conn = self._conn
        try:
            conn.execute("BEGIN IMMEDIATE")  # inside try: a lock timeout only costs this evaluation
            alerting.run(conn, now, self._cert_expiries(now))
            conn.commit()
        except Exception as e:
            if conn.in_transaction:
                conn.rollback()
            log.error("Alert evaluation failed (%s)", type(e).__name__)  # text could contain values
        except BaseException:
            if conn.in_transaction:
                conn.rollback()
            raise

    def _cert_expiries(self, now: int) -> dict[str, int]:
        """The manager's own certificates, read again at most every _CERTS_EVERY seconds (not every cycle)."""
        if self._pki is None:
            return {}
        if self._certs is None or now - self._certs[0] >= _CERTS_EVERY:
            https = self._settings.role == "manager" and self._settings.tls == "on"
            try:
                self._certs = (now, self._pki.expiries(https))
            except Exception as e:  # never stops the evaluation
                log.warning("Manager certificates cannot be read (%s)", type(e).__name__)
                self._certs = (now, {})
        return self._certs[1]

    def _renew_certs(self, now: int) -> None:
        """After the cycle's commit: the network never runs while the DB write lock is held."""
        if self._pki is None or self._stop.is_set():
            return
        from .pairing import PairingError, renew  # pairing imports this module
        at = datetime.fromtimestamp(now, timezone.utc)
        if self._ensured_at is None or now - self._ensured_at >= _RENEW_RETRY:
            self._ensured_at = now
            self._certs = None  # read again after a possible renewal
            try:  # renews the client certificate; client_context() rebuilds the context itself afterwards
                self._pki.ensure(at)
            except Exception as e:
                # RuntimeError carries fixed texts without secrets (P4-R5), everything else only the type
                log.error("Manager client certificate cannot be renewed (%s)",
                          str(e) if type(e) is RuntimeError else type(e).__name__)
        if self._settings.role == "manager" and self._settings.tls == "on" and (
                self._https_at is None or now - self._https_at >= _HTTPS_EVERY):
            self._https_at = now
            self._certs = None
            self._renew_https(at)
        due = self._conn.execute(
            "SELECT id, name, url FROM servers WHERE security='mtls' AND cert_not_after < ? "
            "AND (cert_renew_tried IS NULL OR cert_renew_tried <= ?) ORDER BY id",
            (now + _RENEW_BEFORE, now - _RENEW_RETRY)).fetchall()
        done = []
        for sid, name, url in due:  # one after another: there are few servers
            if self._stop.is_set():
                break
            try:
                client = self._client_factory(url, "", {}, self._settings.poll_timeout_seconds,
                                              ssl_context=self._pki.client_context())
                done.append((sid, name, renew(client, url, self._pki, at), None))
                log.info("Certificate for %s renewed", name)
                continue
            except (AgentError, PairingError) as e:
                msg = e.message
            except (SecretError, OSError, ValueError):
                msg = "Manager certificates not readable"
            except Exception as e:  # an unexpected response shape must not drag other servers down
                msg = f"unexpected error ({type(e).__name__})"
            log.warning("Certificate for %s could not be renewed: %s", name, msg)
            done.append((sid, name, None, msg))
        if not done:
            return
        conn = self._conn
        conn.execute("BEGIN IMMEDIATE")
        try:
            for sid, name, not_after, msg in done:
                if not_after is None:  # the old certificate stays in force
                    conn.execute("UPDATE servers SET cert_renew_tried=? WHERE id=?", (now, sid))
                    audit.record(conn, "system", "agent_cert.renewal_failed", target=name, details={"reason": msg}, now=now)
                else:
                    conn.execute("UPDATE servers SET cert_not_after=?, cert_renew_tried=NULL WHERE id=?", (not_after, sid))
                    audit.record(conn, "system", "agent_cert.renewed", target=name,
                                 details={"until": iso(datetime.fromtimestamp(not_after, timezone.utc))}, now=now)
            conn.commit()
        except BaseException:
            conn.rollback()
            raise

    def _renew_https(self, at: datetime) -> None:
        try:
            if not self._pki.ensure_https(self._settings.manager_hostnames, at):
                return
        except Exception as e:
            log.error("Manager HTTPS certificate cannot be renewed (%s)", type(e).__name__)
            return
        try:  # never log the output; it could contain paths or configuration
            r = subprocess.run(["nginx", "-s", "reload"], timeout=10, check=False, capture_output=True)
            err = f"exit code {r.returncode}" if r.returncode else None
        except (OSError, subprocess.SubprocessError) as e:
            err = type(e).__name__
        if err:
            log.warning("nginx -s reload failed (%s)", err)
        else:
            log.info("Manager HTTPS certificate renewed, nginx reloaded")

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def _run_one_cycle(self) -> None:
        t0 = time.monotonic()
        try:
            self.poll_once(int(time.time()))
        except Exception:  # safety net: the polling thread must never die
            log.exception("Poll cycle failed")
        self.stats.cycle(time.monotonic() - t0)

    def _loop(self) -> None:
        try:
            while True:
                self._run_one_cycle()
                if self._stop.wait(self._settings.collect_interval_seconds):
                    break
        finally:
            self.close()  # the connection belongs to this thread

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="moni-poller", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)
