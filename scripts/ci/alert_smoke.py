#!/usr/bin/env python3
"""Alert channel smoke test: alert_smoke.py MANAGER_URL STATE_FILE LISTEN_PORT.

Creates a webhook channel, triggers the test send and checks that the manager container sends a real
webhook with a valid HMAC signature (recomputed independently, without Moni code).

Environment:
  HOOK_HOST  address of the runner from the manager container's point of view (required). In CI the gateway of
             the manager's Docker network.
  HOOK_BIND  bind address of the receiver, default: HOOK_HOST. The receiver never binds 0.0.0.0.
             Locally with Docker Desktop: HOOK_HOST=host.docker.internal HOOK_BIND=127.0.0.1

Signs in like pair_smoke.py with the next recovery code from STATE_FILE (it is taken out). Never prints secret,
password, codes or cookies.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from _moni import HMAC_SECRET as SECRET, Client, expect as _expect, fail as _fail, login_with_recovery, take_recovery, verify

received: list[tuple[dict, bytes]] = []
got = threading.Event()


def fail(step: str, detail: str = "") -> None:
    _fail("alert channel", step, detail)


def expect(step: str, got_: int, want: int) -> None:
    _expect("alert channel", step, got_, want)


class Hook(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        received.append((dict(self.headers.items()), body))
        self.send_response(204)
        self.end_headers()
        got.set()

    def log_message(self, *args) -> None:  # no access log
        pass


def main(base: str, state_file: str, port: int) -> None:
    host = os.environ.get("HOOK_HOST") or fail("environment", "HOOK_HOST missing")
    bind = os.environ.get("HOOK_BIND") or host
    if bind in ("0.0.0.0", "::", ""):
        fail("environment", "HOOK_BIND must not be all interfaces")
    recovery = take_recovery(state_file)
    srv = HTTPServer((bind, port), Hook)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    c = Client(base)
    csrf = login_with_recovery(c, "alert channel", recovery)
    st, ch = c.call("POST", "/api/v1/alert-channels", {"name": "ci", "kind": "webhook", "url": f"http://{host}:{port}/hook",
                                                       "hmac_secret": SECRET}, csrf=csrf)
    expect("create channel", st, 201)
    st, res = c.call("POST", f"/api/v1/alert-channels/{ch['id']}/test", csrf=csrf)
    expect("test-versand", st, 200)
    if res.get("ok") is not True:
        fail("test send", f"ok={res.get('ok')}, error={res.get('error')}")
    if not got.wait(10):
        fail("waiting for webhook", "no request in 10 s")
    err = verify(*received[0])
    if err:
        fail("check webhook", err)
    if json.loads(received[0][1]).get("event") != "test":
        fail("check webhook", "event != test")
    srv.shutdown()
    # Remove the channel again: its endpoint is dead after the test and must not cause failed deliveries later
    st, _ = c.call("DELETE", f"/api/v1/alert-channels/{ch['id']}", csrf=csrf)
    expect("delete channel", st, 204)
    print("OK alert channel")


def selftest() -> None:
    body = json.dumps({"event": "test"}).encode()
    ts = int(time.time())
    sig = "sha256=" + hmac.new(SECRET.encode(), f"{ts}.".encode() + body, hashlib.sha256).hexdigest()
    h = {"X-Moni-Timestamp": str(ts), "X-Moni-Signature": sig}
    assert verify(h, body) is None
    assert verify(h, body + b" ") == "HMAC signature invalid"
    assert verify(h, body, now=ts + 301) == "timestamp outside 300 s"
    assert verify({}, body) is not None


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "--selftest":
        selftest()
        print("OK self-test")
    elif len(sys.argv) != 4:
        fail("usage", "alert_smoke.py MANAGER_URL STATE_FILE LISTEN_PORT")
    else:
        main(sys.argv[1], sys.argv[2], int(sys.argv[3]))
