"""Agent-initiated connection: send measurements to the manager instead of waiting to be polled.

Only with MONI_PUSH_URL and MONI_PUSH_TOKEN (the manager shows the token once when the server is added with
"Agent connects to the manager"). Each round sends every point the manager has not confirmed yet, from the agent's own
buffer, so an outage of the manager or the network leaves no gap as long as the buffer reaches back far enough.

Never the token in the log.
"""
import asyncio
import base64
import binascii
import http.client
import json
import logging
import ssl
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from moni.config import Settings
from moni.timeutil import parse_iso

log = logging.getLogger("moni.agent.push")
PATH = "/api/v1/ingest"
TIMEOUT = 30.0
MAX_POINTS = 200  # the manager accepts 500
MAX_BYTES = 768 * 1024  # nginx in front of the manager accepts 1 MiB
INFO_EVERY = 300
RETRY_MAX = 600.0
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def context(settings: Settings) -> ssl.SSLContext:
    """System CAs plus the manager CA if given (the manager's own HTTPS certificate is signed by it)."""
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    if settings.push_ca:
        ctx.load_verify_locations(cadata=base64.b64decode(settings.push_ca, validate=True).decode("ascii"))
    return ctx


def batch(points: list[dict]) -> tuple[bytes, int]:
    """JSON array of the oldest points that fit one request; returns (body of the list, number of points)."""
    parts, size = [], 2
    for p in points[:MAX_POINTS]:
        enc = json.dumps(p, separators=(",", ":")).encode()
        if parts and size + len(enc) + 1 > MAX_BYTES:
            break
        parts.append(enc)
        size += len(enc) + 1
    return b"[" + b",".join(parts) + b"]", len(parts)


class Pusher:
    def __init__(self, settings: Settings, collector, info, ctx: ssl.SSLContext, clock=time.monotonic, updater=None):
        self._settings = settings
        self._collector = collector
        self._info = info  # callable that returns the same dict as GET /api/v1/info
        self._ctx = ctx
        self._clock = clock
        self._updater = updater  # learns the manager's version from its answers (verified TLS, our push token)
        self.confirmed: datetime | None = None  # newest point the manager has, None = not asked yet
        self._asked = False
        self._info_at: float | None = None
        self._problem: str | None = None  # last logged problem, so the log does not repeat it every round

    def _post(self, body: bytes) -> tuple[int | None, dict, str | None]:
        u = urlsplit(self._settings.push_url)
        conn = http.client.HTTPSConnection(u.hostname, u.port or 443, context=self._ctx, timeout=TIMEOUT)
        try:
            conn.request("POST", PATH, body=body, headers={
                "Authorization": f"Bearer {self._settings.push_token}", "Content-Type": "application/json",
                "Accept": "application/json"})
            r = conn.getresponse()
            status, retry_after, raw = r.status, r.getheader("Retry-After"), r.read(64 * 1024)
        except ssl.SSLCertVerificationError:
            return None, {}, "the manager's certificate is not trusted (check MONI_PUSH_URL and MONI_PUSH_CA)"
        except (OSError, http.client.HTTPException):
            return None, {}, "manager not reachable"
        finally:
            conn.close()
        try:
            answer = json.loads(raw)
        except ValueError:
            answer = None
        answer = answer if isinstance(answer, dict) else {}
        answer["_retry_after"] = retry_after
        return status, answer, None

    def _report(self, level: int, text: str) -> None:
        if text != self._problem:
            log.log(level, "Sending to the manager: %s", text)
            self._problem = text

    def once(self) -> float:
        """One request; returns the seconds until the next one. Blocking, runs in a worker thread."""
        interval = float(self._settings.collect_interval_seconds)
        if not self._asked:  # first ask the manager how far it is, then send exactly what it lacks
            points, n = b"[]", 0
            pending: list[dict] = []
        else:
            pending = self._collector.history(self.confirmed or _EPOCH)[0]
            if not pending:
                return interval
            points, n = batch(pending)
        now = self._clock()
        info = None
        if self._asked and (self._info_at is None or now - self._info_at >= INFO_EVERY):
            info = self._info()
        body = b'{"points":' + points + b',"info":' + json.dumps(info).encode() + b"}"
        status, answer, error = self._post(body)
        if status is None:
            self._report(logging.WARNING, error)
            return min(max(interval, 15.0) * 2, RETRY_MAX)
        detail = answer.get("detail") if isinstance(answer.get("detail"), str) else f"HTTP {status}"
        if status == 200:
            if self._updater is not None and isinstance(answer.get("manager_version"), str):
                self._updater.note(answer["manager_version"])
            if info is not None:
                self._info_at = now
            # the newer of stored and received-but-not-yet-stored: unstored points the manager lost (restart) are no
            # longer counted as received, so they go out again
            marks = []
            for k in ("last_ts", "received_ts"):
                try:
                    marks.append(parse_iso(answer[k]))
                except (KeyError, TypeError, ValueError):
                    pass
            self.confirmed = max(marks) if marks else None
            self._asked = True
            if self._problem is not None:
                log.info("Sending to the manager works again")
                self._problem = None
            return 0.0 if n and n < len(pending) else interval  # a backlog goes out without waiting
        if status == 413 and n == 1:  # a single point larger than the proxy accepts: skip it, never stall on it
            self.confirmed = parse_iso(pending[0]["timestamp"])
            self._report(logging.WARNING, "one measurement was too large for the manager and is skipped")
            return 0.0
        if status == 401:
            self._report(logging.ERROR, "push token refused (check MONI_PUSH_TOKEN, or renew it in the manager)")
            return RETRY_MAX
        if status == 429:
            try:
                return min(max(float(answer.get("_retry_after") or interval), 1.0), RETRY_MAX)
            except ValueError:
                return RETRY_MAX
        self._report(logging.WARNING, detail[:200] if detail.isprintable() else f"HTTP {status}")
        return min(max(interval, 15.0) * 4, RETRY_MAX)


async def run(pusher: Pusher, first_delay: float = 2.0) -> None:
    await asyncio.sleep(first_delay)
    while True:
        try:
            wait = await asyncio.to_thread(pusher.once)
        except Exception as e:  # an unexpected error must not end sending for good
            log.error("Sending to the manager failed unexpectedly (%s)", type(e).__name__)
            wait = RETRY_MAX / 4
        await asyncio.sleep(wait)


def start(settings: Settings, collector, info, updater=None) -> asyncio.Task | None:
    if settings.role != "agent" or not settings.push_url:
        return None
    try:
        ctx = context(settings)
    except (ValueError, binascii.Error, ssl.SSLError):
        log.error("MONI_PUSH_CA is not a valid certificate; the agent does not send to the manager")
        return None
    log.info("Sending measurements to the manager at %s", settings.push_url)
    return asyncio.get_running_loop().create_task(run(Pusher(settings, collector, info, ctx, updater=updater)))
