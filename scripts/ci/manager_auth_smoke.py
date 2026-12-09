#!/usr/bin/env python3
"""Sign-in smoke test against a running manager: manager_auth_smoke.py BASE_URL SETUP_TOKEN [STATE_FILE].

Shared helpers in _moni.py (the manager certificate is not verified, CI only). STATE_FILE (0600) gets
all recovery codes (one per line, one per follow-up test, see take_recovery). Never prints password, secret, codes,
cookies or CSRF.
"""
from __future__ import annotations

import sys

from _moni import Client, fail as _fail, expect as _expect, setup_admin, write_secret_file


def fail(step: str, detail: str = "") -> None:
    _fail("sign-in", step, detail)


def expect(step: str, got: int, want: int) -> None:
    _expect("Anmeldung", step, got, want)


def main(base: str, token: str, state_file: str | None) -> None:
    c = Client(base)
    st, body = c.call("GET", "/api/v1/setup")
    expect("setup abfragen", st, 200)
    if body.get("required") is not True:
        fail("query setup", "required is not true")
    st, _ = c.call("POST", "/api/v1/setup", {"setup_token": "setup_falsch", "email": "x@example.org", "name": "x", "password": "x"})
    expect("setup with a wrong token", st, 403)
    codes = setup_admin(c, "Anmeldung", token)
    if state_file:
        write_secret_file(state_file, "".join(c + "\n" for c in codes))
    st, sess = c.call("GET", "/api/v1/auth/session")
    expect("session after totp", st, 200)
    if sess.get("stage") != "full":
        fail("session after totp", "stage is not full")
    st, _ = c.call("GET", "/api/v1/servers")
    expect("read servers with cookie", st, 200)
    st, _ = c.call("POST", "/api/v1/servers", {"name": "x", "url": "http://127.0.0.1:1", "token": "x"})
    expect("servers anlegen ohne CSRF", st, 403)
    old = c.cookie
    st, _ = c.call("POST", "/api/v1/auth/logout", None, csrf=sess.get("csrf_token"))
    expect("logout", st, 204)
    c.cookie = old  # the old cookie must be dead on the server
    st, _ = c.call("GET", "/api/v1/auth/session")
    expect("session after logout", st, 401)
    print("OK sign-in")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        fail("usage", "manager_auth_smoke.py BASE_URL SETUP_TOKEN [STATE_FILE]")
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) == 4 else None)
