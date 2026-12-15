"""Shared helpers of the CI smoke tests (standard library only).

The cookie is "Secure" and is therefore sent by hand as a header. Nothing here prints password, secret,
codes, cookies or CSRF. FOR CI ONLY: the manager certificate (self-signed, CA known only after the start)
is not verified.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import ssl
import struct
import sys
import time
import urllib.error
import urllib.request

HMAC_SECRET = "ci-hmac-secret-5f2c"  # fixed CI value of the webhook channel; CI checks that it is not in the log
PASSWORD = "ci-smoke-Password-2026"  # fixed CI value; CI checks that it is not in the log
EMAIL = "ci-admin@example.org"

_CTX = ssl._create_unverified_context()  # CI only, see the module docstring


def fail(label: str, step: str, detail: str = "") -> None:
    print(f"FAIL {label}: {step}{' (' + detail + ')' if detail else ''}")
    sys.exit(1)


def expect(label: str, step: str, got: int, want: int) -> None:
    if got != want:
        fail(label, step, f"HTTP {got}, expected {want}")


class Client:
    def __init__(self, base: str):
        self.base, self.cookie = base.rstrip("/"), None

    def call(self, method: str, path: str, body: dict | None = None, csrf: str | None = None) -> tuple[int, dict]:
        headers = {"Content-Type": "application/json"}
        if self.cookie:
            headers["Cookie"] = f"moni_session={self.cookie}"
        if csrf:
            headers["X-CSRF-Token"] = csrf
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            r = urllib.request.urlopen(req, timeout=15, context=_CTX)
        except urllib.error.HTTPError as e:
            r = e
        for h in r.headers.get_all("Set-Cookie") or []:
            if h.startswith("moni_session="):
                v = h.split(";", 1)[0].split("=", 1)[1]
                self.cookie = v or None  # empty = deleted
        raw = r.read()
        try:
            return r.status, json.loads(raw) if raw else {}
        except ValueError:
            return r.status, {}


def totp(secret_b32: str, step: int) -> str:
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    mac = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    o = mac[-1] & 15
    return f"{(struct.unpack('>I', mac[o:o + 4])[0] & 0x7FFFFFFF) % 10**6:06d}"


def setup_admin(c: Client, label: str, token: str) -> list[str]:
    """Creates the CI admin with TOTP and returns the recovery codes (never print them)."""
    account = {"email": EMAIL, "name": "CI", "password": PASSWORD}
    st, _ = c.call("POST", "/api/v1/setup", {"setup_token": token, **account})
    expect(label, "setup with the real token", st, 201)
    st, body = c.call("GET", "/api/v1/auth/session")
    expect(label, "session after setup", st, 200)
    st, body = c.call("POST", "/api/v1/auth/totp/setup", {}, csrf=body.get("csrf_token"))
    expect(label, "totp einrichten", st, 200)
    code = totp(body["secret"], int(time.time()) // 30)
    st, sess = c.call("GET", "/api/v1/auth/session")
    st, body = c.call("POST", "/api/v1/auth/totp/confirm", {"code": code}, csrf=sess.get("csrf_token"))
    expect(label, "confirm totp", st, 200)
    return body["recovery_codes"]


def login_with_recovery(c: Client, label: str, recovery_code: str) -> str:
    """Sign in with the fixed password and a recovery code (no waiting for the TOTP time step needed).

    Returns the CSRF token of the full session."""
    st, _ = c.call("POST", "/api/v1/auth/login", {"email": EMAIL, "password": PASSWORD})
    expect(label, "login", st, 200)
    st, sess = c.call("GET", "/api/v1/auth/session")
    expect(label, "session before mfa", st, 200)
    st, _ = c.call("POST", "/api/v1/auth/login/mfa", {"code": recovery_code}, csrf=sess["csrf_token"])
    expect(label, "login mfa", st, 200)
    st, sess = c.call("GET", "/api/v1/auth/session")
    expect(label, "session after login", st, 200)
    return sess["csrf_token"]


def verify(headers: dict, body: bytes, now: float | None = None) -> str | None:
    """Checks HMAC and timestamp of a webhook (recomputed without Moni code). Returns an error text, None if valid."""
    h = {k.lower(): v for k, v in headers.items()}
    try:
        ts = int(h["x-moni-timestamp"])
        sig = h["x-moni-signature"]
    except (KeyError, ValueError):
        return "signature or timestamp header missing"
    want = "sha256=" + hmac.new(HMAC_SECRET.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, want):
        return "HMAC signature invalid"
    if abs((time.time() if now is None else now) - ts) > 300:
        return "timestamp outside 300 s"
    return None


def take_recovery(path: str) -> str:
    """Takes the first recovery code from the file (single use) and writes the rest back."""
    with open(path) as f:
        codes = f.read().split()
    if not codes:
        fail("sign-in", "no recovery codes left in " + os.path.basename(path))
    write_secret_file(path, "".join(c + "\n" for c in codes[1:]))
    return codes[0]


def write_secret_file(path: str, text: str) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        os.fchmod(fd, 0o600)  # also for an existing file with other permissions
        f.write(text)
