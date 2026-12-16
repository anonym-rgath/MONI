"""Self-registration of a freshly installed agent with the manager (manager/enroll.py).

Only with MONI_TLS=on, while the agent is unpaired and MONI_ENROLL_URL and MONI_ENROLL_TOKEN are set (the install
script from the manager writes them). The agent sends its pairing code without URL and its one-time token to the
manager; the manager then pairs it over the normal mTLS flow. Once paired, the variables are ignored.

Never the token or the pairing code in the log.
"""
import asyncio
import base64
import binascii
import http.client
import json
import logging
import ssl
from urllib.parse import urlsplit

from moni.config import Settings

log = logging.getLogger("moni.agent.enroll")
PATH = "/api/v1/agent-enrollments/claim"
FIRST_DELAY = 3.0  # the lifespan runs before uvicorn listens: the manager connects back to us during the claim
RETRY_MIN, RETRY_MAX = 15.0, 600.0
TIMEOUT = 60.0  # the manager pairs while we wait (up to 3 x its poll timeout)
DONE, RETRY, STOP = "done", "retry", "stop"


def _context(settings: Settings) -> ssl.SSLContext:
    """System CAs plus the manager CA from the install script (the manager's own HTTPS certificate is signed by it)."""
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    if settings.enroll_ca:
        ctx.load_verify_locations(cadata=base64.b64decode(settings.enroll_ca, validate=True).decode("ascii"))
    return ctx


def claim(settings: Settings, code: str, ctx: ssl.SSLContext) -> tuple[str, float | None]:
    """One attempt; returns (DONE|RETRY|STOP, wait in seconds or None). Blocking, runs in a worker thread."""
    u = urlsplit(settings.enroll_url)
    conn = http.client.HTTPSConnection(u.hostname, u.port or 443, context=ctx, timeout=TIMEOUT)
    try:
        conn.request("POST", PATH, body=json.dumps({"pairing_code": code}).encode(),
                     headers={"X-Moni-Enroll-Token": settings.enroll_token, "Content-Type": "application/json",
                              "Accept": "application/json"})
        r = conn.getresponse()
        status, retry_after, body = r.status, r.getheader("Retry-After"), r.read(64 * 1024)
    except ssl.SSLCertVerificationError:
        status = None
        log.warning("Registration with the manager failed: its certificate is not trusted (check MONI_ENROLL_URL)")
    except (OSError, http.client.HTTPException):
        status = None
        log.warning("Registration with the manager failed: manager not reachable")
    finally:
        conn.close()
    if status is None:
        return RETRY, None
    try:
        answer = json.loads(body)
        detail = answer.get("detail") if isinstance(answer, dict) else None
    except ValueError:
        detail = None
    detail = detail if isinstance(detail, str) and detail.isprintable() else f"HTTP {status}"
    if status == 201:
        log.info("Registered with the manager and paired")
        return DONE, None
    if status in (401, 404, 422):  # token used up or expired, name taken, URL refused: repeating does not help
        log.error("Registration with the manager refused: %s. Pair the agent by hand with its pairing code", detail[:200])
        return STOP, None
    log.warning("Registration with the manager not finished yet: %s", detail[:200])
    try:
        wait = float(retry_after) if retry_after else None
    except ValueError:
        wait = None
    return RETRY, wait


async def run(settings: Settings, tls, first_delay: float = FIRST_DELAY) -> None:
    try:
        ctx = _context(settings)
    except (ValueError, binascii.Error, ssl.SSLError):
        log.error("MONI_ENROLL_CA is not a valid certificate; the agent does not register itself")
        return
    await asyncio.sleep(first_delay)
    delay = RETRY_MIN
    while not tls.paired:
        code = tls.pairing_code("")  # in the event loop thread, like everything on TlsState
        if code is None:
            return
        result, wait = await asyncio.to_thread(claim, settings, code, ctx)
        if result != RETRY or tls.paired:
            return
        await asyncio.sleep(min(max(wait or delay, 1.0), RETRY_MAX))
        delay = min(delay * 2, RETRY_MAX)


def start(settings: Settings, tls) -> asyncio.Task | None:
    """Starts the registration in the running event loop, or returns None if there is nothing to do."""
    if settings.role != "agent" or settings.tls != "on" or tls is None or not settings.enroll_url:
        return None
    if tls.paired:
        log.info("Agent is already paired; MONI_ENROLL_URL and MONI_ENROLL_TOKEN are ignored")
        return None
    log.info("Registering with the manager at %s", settings.enroll_url)
    return asyncio.get_running_loop().create_task(run(settings, tls))
