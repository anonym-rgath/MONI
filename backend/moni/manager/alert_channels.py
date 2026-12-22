"""Notification channels (webhook, email, push services): storage and delivery. Secrets live only encrypted in the DB."""
import hashlib
import hmac
import http.client
import json
import logging
import smtplib
import socket
import sqlite3
import ssl
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from urllib.parse import urlsplit

from .. import netguard
from . import push
from ..auth.users import Conflict, normalize_email
from ..secretbox import SecretBox
from ..timeutil import iso
from .poller import _NoRedirect
from .servers import _check_name, _visible_ascii

log = logging.getLogger("moni.manager.alert_channels")

# No proxy from the environment, no redirects (P2-R6): the URL can contain a token
class _Budget:
    """Sockets of one request; when the overall deadline expires they are closed and blocked reads end."""
    def __init__(self):
        self.socks, self.expired, self._lock = [], False, threading.Lock()

    def add(self, sock) -> None:
        with self._lock:
            self.socks.append(sock)
            if self.expired:
                self._kill(sock)

    def expire(self) -> None:
        with self._lock:
            self.expired = True
            for s in self.socks:
                self._kill(s)

    @staticmethod
    def _kill(sock) -> None:
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def _connect_tcp(budget, address, timeout, source_address=None):
    """Like socket.create_connection, but every socket is in the budget before connecting; after expiry no further attempt.
    shortcut: getaddrinfo (DNS) cannot be aborted, the overall deadline only applies afterwards; resolver timeout if needed."""
    err = OSError("no address")
    for fam, typ, proto, _, sa in socket.getaddrinfo(address[0], address[1], type=socket.SOCK_STREAM):
        if budget.expired:
            raise TimeoutError
        try:
            netguard.check(sa[0])
        except netguard.Blocked as e:
            err = e
            continue
        sock = socket.socket(fam, typ, proto)
        sock.settimeout(timeout)
        budget.add(sock)  # already expired: closed immediately, connect fails
        try:
            if source_address:
                sock.bind(source_address)
            sock.connect(sa)
            return sock
        except OSError as e:
            err = e
            sock.close()
    raise err


def _conn(base, budget):
    class C(base):
        def connect(self):
            self.sock = _connect_tcp(budget, (self.host, self.port), self.timeout, self.source_address)
            if base is http.client.HTTPSConnection:  # the TLS handshake belongs in the budget; context and check unchanged
                self.sock = self._context.wrap_socket(self.sock, server_hostname=self.host,
                                                      do_handshake_on_connect=False)
                budget.add(self.sock)
                self.sock.do_handshake()
    return C


class _HTTP(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_conn(http.client.HTTPConnection, req.budget), req)


class _HTTPS(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_conn(http.client.HTTPSConnection, req.budget), req, context=self._context)


_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect, _HTTP, _HTTPS)
_SEVERITIES = ("warning", "critical")
_SEV_TAG = {"warning": "[WARNING]", "critical": "[CRITICAL]"}
_EVENT_WORD = {"firing": "fired", "resolved": "resolved", "changed": "severity changed",
               "reminder": "still active", "missing": "no longer reported", "flapping": "flapping",
               "test": "test message"}


class SendError(Exception):
    """Fixed text without response contents, URLs or credentials."""


# The only delivery error texts that go outside (API, last_error). The text comes from this table,
# never from the exception itself; so even a future error without a fixed text cannot leak anything.
_SEND_TEXTS = {t: t for t in ("Webhook unreachable", "Service unreachable", "SMTP sign-in failed", "SMTP server unreachable",
                              "SMTP server rejects the message", "TLS verification failed",
                              "SMTP server does not support SMTPUTF8",
                              "SMTP server offers no suitable authentication method",
                              *(f"{w} responds with HTTP {n}" for w in ("Webhook", "Service") for n in range(100, 600)))}
KINDS = ("webhook", "email", *push.KINDS)
# API field -> key in the encrypted secret
_SECRET_FIELDS = (("url", "url"), ("hmac", "hmac_secret"), ("password", "password"), ("token", "token"),
                  ("topic", "topic"), ("user_key", "user_key"))


def error_text(e: SendError) -> str:
    return _SEND_TEXTS.get(str(e), "Delivery failed")


@dataclass(frozen=True)
class Channel:
    """Deliberately without secrets (URL, HMAC, password), so repr() and API output are safe."""
    id: int
    name: str
    kind: str
    config: dict
    min_severity: str
    enabled: bool
    created_at: int
    secret_set: bool  # HMAC secret or SMTP password stored (push services: always their own secrets)
    url_hint: str | None  # webhook and push services: where messages go, without secrets


# ---------- validation ----------

def _check_webhook_url(url) -> None:
    if not isinstance(url, str) or not url or len(url) > 2048 or not _visible_ascii(url):
        raise ValueError("URL is invalid (visible ASCII only, no spaces, at most 2048 characters)")
    try:
        u = urlsplit(url)
        host = u.hostname
        u.port  # noqa: B018 - checks the port
    except ValueError:
        raise ValueError("URL is invalid") from None
    if u.scheme not in ("http", "https") or not host:
        raise ValueError("URL must start with http:// or https:// and contain a host")
    if "@" in u.netloc:
        raise ValueError("URL must not contain credentials")
    if "#" in url:
        raise ValueError("URL must not contain a fragment (#)")


def _check_secret(value, what: str) -> None:
    if not isinstance(value, str) or not value or len(value) > 256 or not _visible_ascii(value, allow_space=True):
        raise ValueError(f"{what} is invalid (1 to 256 characters, visible ASCII)")


def _email_config(v: dict) -> dict:
    host, port = v.get("host"), v.get("port")
    if not isinstance(host, str) or not host or len(host) > 253 or not _visible_ascii(host):
        raise ValueError("SMTP host is invalid")
    if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
        raise ValueError("SMTP port must be between 1 and 65535")
    if v.get("security") not in ("starttls", "tls"):
        raise ValueError("Encryption must be starttls or tls")
    to = v.get("to")
    if not isinstance(to, list) or not 1 <= len(to) <= 10:
        raise ValueError("1 to 10 recipients are required")
    username = v.get("username")
    if username is not None:
        _check_secret(username, "Username")
    return {"host": host, "port": port, "security": v["security"], "username": username,
            "from_addr": normalize_email(v.get("from_addr")), "to": [normalize_email(a) for a in to]}


# ---------- storage ----------

class ChannelStore:
    def __init__(self, conn: sqlite3.Connection, box: SecretBox):
        self._conn = conn
        self._box = box

    @contextmanager
    def _tx(self):
        """Commits only if the transaction was started here; otherwise the caller decides (P2-R1)."""
        if self._conn.in_transaction:
            yield
            return
        self._conn.execute("BEGIN IMMEDIATE")
        with self._conn:
            yield

    def secrets(self, channel_id: int) -> dict:
        r = self._conn.execute("SELECT secret_enc FROM alert_channels WHERE id=?", (channel_id,)).fetchone()
        return json.loads(self._box.decrypt(r["secret_enc"])) if r and r["secret_enc"] else {}

    def _channel(self, r: sqlite3.Row) -> Channel:
        sec = json.loads(self._box.decrypt(r["secret_enc"])) if r["secret_enc"] else {}
        hint, config = None, json.loads(r["config"])
        if r["kind"] == "webhook" and sec.get("url"):
            u = urlsplit(sec["url"])
            hint = f"{u.scheme}://{u.netloc}" + ("/…" if u.path.strip("/") or u.query else "")
        elif r["kind"] in push.KINDS:
            hint = push.hint(r["kind"], config, sec)
        return Channel(r["id"], r["name"], r["kind"], config, r["min_severity"], bool(r["enabled"]),
                       r["created_at"], "hmac" in sec or "password" in sec, hint)

    def list(self) -> list[Channel]:
        return [self._channel(r) for r in self._conn.execute("SELECT * FROM alert_channels ORDER BY id")]

    def get(self, channel_id: int) -> Channel | None:
        r = self._conn.execute("SELECT * FROM alert_channels WHERE id=?", (channel_id,)).fetchone()
        return self._channel(r) if r else None

    def _build(self, v: dict, sec: dict) -> tuple:
        """Checks the merged values and returns (name, config, secret_enc, min_severity, enabled)."""
        _check_name(v.get("name"))
        keep = {"webhook": ("url", "hmac"), "email": ("password",)}.get(v["kind"]) or push.SECRETS[v["kind"]]
        sec = {k: x for k, x in sec.items() if k in keep}  # never store secrets of the other channel kind
        if v.get("min_severity") not in _SEVERITIES:
            raise ValueError("Minimum severity must be warning or critical")
        if not isinstance(v.get("enabled"), bool):
            raise ValueError("enabled must be true or false")
        if v["kind"] == "webhook":
            _check_webhook_url(sec.get("url"))
            if "hmac" in sec:
                _check_secret(sec["hmac"], "HMAC secret")
            config = {}
        elif v["kind"] in push.KINDS:
            config = push.settings(v["kind"], v)
            push.check_secrets(v["kind"], sec, _check_webhook_url)
        else:
            config = _email_config(v)
            if "password" in sec:
                _check_secret(sec["password"], "Password")
        return v["name"], json.dumps(config), self._box.encrypt(json.dumps(sec)) if sec else None, \
            v["min_severity"], int(v["enabled"])

    def create(self, data: dict, now: int) -> Channel:
        kind = data.get("kind")
        if kind not in KINDS:
            raise ValueError("Channel kind must be one of " + ", ".join(KINDS))
        v = {"min_severity": "warning", "enabled": True, "username": None, **data}
        if kind == "email" and "port" not in v:
            v["port"] = 465 if v.get("security") == "tls" else 587
        if kind == "email" and "security" not in v:
            v["security"] = "starttls"
        sec = {k: data[s] for k, s in _SECRET_FIELDS if data.get(s) is not None}
        row = self._build(v, sec)
        if sec.get("url", "").startswith("http://"):
            log.warning("Webhook channel %s uses unencrypted http", row[0])  # never log the URL
        dup = False
        try:
            with self._tx():
                cur = self._conn.execute(
                    "INSERT INTO alert_channels (name, kind, config, secret_enc, min_severity, enabled, created_at) "
                    "VALUES (?,?,?,?,?,?,?)", (row[0], kind, row[1], row[2], row[3], row[4], now))
        except sqlite3.IntegrityError as e:
            if "UNIQUE" not in str(e):
                raise
            dup = True
        if dup:
            raise Conflict("Channel name is already taken")
        return self.get(cur.lastrowid)

    def update(self, channel_id: int, data: dict) -> Channel | None:
        dup = False
        try:
            with self._tx():
                r = self._conn.execute("SELECT * FROM alert_channels WHERE id=?", (channel_id,)).fetchone()
                if r is None:
                    return None
                if data.get("kind", r["kind"]) != r["kind"]:
                    raise ValueError("Channel kind cannot be changed")
                old_cfg = json.loads(r["config"])
                v = {"name": r["name"], "kind": r["kind"], "min_severity": r["min_severity"],
                     "enabled": bool(r["enabled"]), **old_cfg, **data}
                sec = json.loads(self._box.decrypt(r["secret_enc"])) if r["secret_enc"] else {}
                for key, s in _SECRET_FIELDS:
                    if s in data:  # None removes the secret, a missing key keeps it
                        sec.pop(key, None)
                        if data[s] is not None:
                            sec[key] = data[s]
                if r["kind"] == "email" and "password" in sec and v["host"] != old_cfg["host"] and data.get("password") is None:
                    raise ValueError("Password missing")
                row = self._build(v, sec)
                if "url" in data and sec.get("url", "").startswith("http://"):
                    log.warning("Webhook channel %s uses unencrypted http", row[0])
                self._conn.execute("UPDATE alert_channels SET name=?, config=?, secret_enc=?, min_severity=?, enabled=? "
                                   "WHERE id=?", (*row, channel_id))
        except sqlite3.IntegrityError as e:
            if "UNIQUE" not in str(e):
                raise
            dup = True
        if dup:
            raise Conflict("Channel name is already taken")
        return self.get(channel_id)

    def delete(self, channel_id: int) -> bool:
        with self._tx():
            return self._conn.execute("DELETE FROM alert_channels WHERE id=?", (channel_id,)).rowcount > 0

    def reencrypt_all(self) -> int:
        n = 0
        with self._tx():
            for r in self._conn.execute("SELECT id, secret_enc FROM alert_channels WHERE secret_enc IS NOT NULL").fetchall():
                self._conn.execute("UPDATE alert_channels SET secret_enc=? WHERE id=?",
                                   (self._box.rotate(r["secret_enc"]), r["id"]))
                n += 1
        return n


# ---------- message ----------

def _num(x) -> str:
    return f"{x:.10g}"


def payload(event: dict, manager_name: str) -> dict:
    """Schema v1. `event` has the column names of alert_events; labels come from `key` (P5-R5)."""
    labels = json.loads(event["key"]) if event.get("key") else {}
    value, thr = event.get("value"), event.get("threshold")
    text = f"{_SEV_TAG.get(event['severity'], '[' + str(event['severity']).upper() + ']')} {event['rule_name']} on {event['server_name']}"
    if labels:
        text += " (" + ", ".join(f"{k}={v}" for k, v in labels.items()) + ")"
    if value is not None:
        text += f": {_num(value)}"
    if thr is not None:
        text += f" (threshold {_num(thr)})"
    text += f" – {_EVENT_WORD[event['event']]}"
    if event.get("reason"):
        text += f" ({event['reason']})"
    return {"version": 1, "event": event["event"], "severity": event["severity"], "rule": event["rule_name"],
            "server": event["server_name"], "labels": labels, "value": value, "threshold": thr,
            "reason": event.get("reason"), "at": iso(datetime.fromtimestamp(event["ts"], timezone.utc)),
            "manager": manager_name, "text": text}


# ---------- delivery ----------

def sign(secret: str, ts: int, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()


def send_webhook(url: str, body: dict, hmac_secret: str | None, timeout: float = 10) -> None:
    raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    headers = {}
    if hmac_secret:
        ts = int(time.time())
        headers.update({"X-Moni-Timestamp": str(ts), "X-Moni-Signature": sign(hmac_secret, ts, raw)})
    post_json(url, raw, headers, timeout, "Webhook")


def post_json(url: str, raw: bytes, extra: dict, timeout: float = 10, who: str = "Service") -> None:
    """POST with an overall deadline; errors as fixed texts naming `who` (Webhook or Service), never the URL."""
    headers = {"Content-Type": "application/json", "User-Agent": "moni", **extra}
    err = None
    budget = _Budget()  # overall deadline for connection, headers and body; timeout alone applies per socket operation
    timer = threading.Timer(timeout, budget.expire)
    timer.daemon = True
    timer.start()
    try:
        req = urllib.request.Request(url, raw, headers, method="POST")
        req.budget = budget
        with _OPENER.open(req, timeout=timeout) as resp:
            left = 65536  # the response is only read and discarded
            while left > 0:
                chunk = resp.read1(min(left, 4096))
                if not chunk:
                    break
                left -= len(chunk)
            if budget.expired:  # an aborted body does not count as success
                raise TimeoutError
    except urllib.error.HTTPError as e:
        err = f"{who} responds with HTTP {e.code}"
        e.close()
    except Exception:  # URLError, timeout, connection abort, invalid response
        err = f"{who} unreachable"
    finally:
        timer.cancel()
    if err:
        raise SendError(err)  # outside of except: no __context__ with URL or response


class _SMTP(smtplib.SMTP):
    def _get_socket(self, host, port, timeout):
        return netguard.create_connection((host, port), timeout, self.source_address)


class _SMTPS(smtplib.SMTP_SSL, _SMTP):  # SMTP_SSL._get_socket calls super()._get_socket, i.e. _SMTP, and then wraps TLS
    pass


def send_email(cfg: dict, password: str | None, subject: str, text: str, timeout: float = 15) -> None:
    msg = EmailMessage()
    msg["From"], msg["To"] = cfg["from_addr"], ", ".join(cfg["to"])
    msg["Subject"] = " ".join(subject.split())  # no line breaks in the subject
    msg["Date"], msg["Message-ID"] = formatdate(localtime=False), make_msgid(domain=cfg["from_addr"].rpartition("@")[2])
    msg.set_content(text)
    ctx = ssl.create_default_context()
    local = cfg["from_addr"].rpartition("@")[2]  # otherwise smtplib calls getfqdn(), which blocks with slow DNS
    err, stage, smtp = None, "connect", None
    try:
        if cfg["security"] == "tls":
            smtp = _SMTPS(cfg["host"], cfg["port"], timeout=timeout, context=ctx, local_hostname=local)
        else:
            smtp = _SMTP(cfg["host"], cfg["port"], timeout=timeout, local_hostname=local)
            stage = "starttls"  # never plaintext: without STARTTLS the delivery aborts
            smtp.ehlo()
            smtp.starttls(context=ctx)
            smtp.ehlo()
        if cfg.get("username"):
            stage = "login"
            smtp.login(cfg["username"], password or "")
        stage = "send"
        smtp.send_message(msg)
        try:
            smtp.quit()
        except Exception:
            pass  # the message is accepted
    except ssl.SSLError:
        err = "TLS verification failed"
    except smtplib.SMTPNotSupportedError:
        err = {"login": "SMTP server offers no suitable authentication method",
               "send": "SMTP server does not support SMTPUTF8"}.get(stage, "TLS verification failed")
    except smtplib.SMTPAuthenticationError:
        err = "SMTP sign-in failed"
    except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPDataError):
        err = "SMTP server rejects the message"
    except smtplib.SMTPServerDisconnected:
        err = "SMTP server unreachable"
    except smtplib.SMTPException:  # during login: smtplib finds no suitable method
        err = "SMTP server offers no suitable authentication method" if stage == "login" else "SMTP server unreachable"
    except Exception:  # OSError, timeout
        err = "SMTP server unreachable"
    finally:
        if smtp is not None:
            try:
                smtp.close()
            except Exception:
                pass
    if err:
        raise SendError(err)


def deliver(channel: Channel, secrets: dict, event: dict, manager_name: str) -> None:
    body = payload(event, manager_name)
    if channel.kind == "webhook":
        send_webhook(secrets["url"], body, secrets.get("hmac"))
    elif channel.kind in push.KINDS:
        url, data, headers = push.request(channel.kind, channel.config, secrets, body)
        post_json(url, json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(), headers)
    else:
        send_email(channel.config, secrets.get("password"), body["text"].rsplit(" – ", 1)[0], body["text"])
