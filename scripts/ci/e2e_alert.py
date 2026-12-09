#!/usr/bin/env python3
"""E2E alert test: e2e_alert.py MANAGER_URL STATE_FILE LISTEN_PORT AGENT_NAME --stop-cmd CMD --start-cmd CMD

Really fires the default rule "Server unreachable" (D9): stop the agent -> webhook "firing", start the agent ->
webhook "resolved" with reason null; afterwards the agent delivers data again without a new pairing. The agent must
already be paired (name AGENT_NAME). CMD runs without a shell (shlex.split). --start-cmd runs on every failure anyway.

Environment: HOOK_HOST / HOOK_BIND as in alert_smoke.py. Signs in with the next recovery code from STATE_FILE.
Never prints secret, password, codes or cookies.
"""
from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from _moni import HMAC_SECRET, Client, expect as _expect, fail as _fail, login_with_recovery, take_recovery, verify

LABEL = "E2E alert"
RULE = "Server unreachable"
METRIC = "moni_host_memory_usage_percent"
events: list[dict] = []  # {"payload": dict, "sig_err": str | None}, filled by the receiver thread


def fail(step: str, detail: str = "") -> None:
    _fail(LABEL, step, detail)


def expect(step: str, got: int, want: int) -> None:
    _expect(LABEL, step, got, want)


class Hook(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try:
            payload = json.loads(body)
        except ValueError:
            payload = {}
        events.append({"payload": payload if isinstance(payload, dict) else {}, "sig_err": verify(dict(self.headers.items()), body)})
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args) -> None:
        pass


def find_event(evs: list[dict], event: str, rule: str, server: str) -> dict | None:
    """First matching webhook (event, rule, server), otherwise None. The caller checks the signature."""
    for e in evs:
        p = e["payload"]
        if p.get("event") == event and p.get("rule") == rule and p.get("server") == server:
            return e
    return None


def clean_resolve(payload: dict) -> bool:
    """resolved without a special reason: the key reason must be present and null."""
    return "reason" in payload and payload["reason"] is None


def sig_errors(evs: list[dict]) -> list[str]:
    return [e["sig_err"] for e in evs if e["sig_err"]]


def wait_for(label: str, seconds: int, check, interval: float = 2):
    """Calls check() until the deadline, returns the first result that is not None/False."""
    end = time.time() + seconds
    while True:
        r = check()
        if r:
            return r
        if time.time() > end:
            fail(f"waiting for {label}", f"no answer in {seconds} s")
        time.sleep(interval)


def run(cmd: str) -> None:
    subprocess.run(shlex.split(cmd), check=True)


def main(base: str, state_file: str, port: int, agent: str, stop_cmd: str, start_cmd: str) -> None:
    host = os.environ.get("HOOK_HOST") or fail("environment", "HOOK_HOST missing")
    bind = os.environ.get("HOOK_BIND") or host
    if bind in ("0.0.0.0", "::", ""):
        fail("environment", "HOOK_BIND must not be all interfaces")
    srv = HTTPServer((bind, port), Hook)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    stopped = False
    try:
        c = Client(base)
        csrf = login_with_recovery(c, LABEL, take_recovery(state_file))
        st, _ = c.call("POST", "/api/v1/alert-channels", {"name": "ci-e2e", "kind": "webhook", "url": f"http://{host}:{port}/hook",
                                                          "hmac_secret": HMAC_SECRET, "min_severity": "warning"}, csrf=csrf)
        expect("kanal anlegen", st, 201)

        def server() -> dict | None:
            st, servers = c.call("GET", "/api/v1/servers")
            expect("servers lesen", st, 200)
            return next((s for s in servers if s["name"] == agent), None)

        def points(sid: int) -> int:
            st, hist = c.call("GET", f"/api/v1/servers/{sid}/history?metric={METRIC}")
            expect("verlauf lesen", st, 200)
            return sum(len(x["points"]) for x in hist["series"])

        srv_row = wait_for("Server", 30, server)
        sid = srv_row["id"]
        wait_for("Status ok", 90, lambda: (server() or {}).get("status") == "ok")
        before = wait_for("2 Verlaufspunkte", 90, lambda: points(sid) if points(sid) >= 2 else None)

        stopped = True
        run(stop_cmd)
        fired = wait_for("Webhook firing", 120, lambda: find_event(events, "firing", RULE, agent))
        if fired["sig_err"]:
            fail("check webhook firing", fired["sig_err"])

        run(start_cmd)
        stopped = False
        resolved = wait_for("Webhook resolved", 120, lambda: find_event(events, "resolved", RULE, agent))
        if resolved["sig_err"]:
            fail("check webhook resolved", resolved["sig_err"])
        if not clean_resolve(resolved["payload"]):
            fail("check webhook resolved", "reason missing or not null")
        wait_for("Status ok nach Neustart", 120, lambda: (server() or {}).get("status") == "ok")
        after = points(sid)
        if after < before:
            fail("history after restart", f"{after} points, before {before}")

        st, hist = c.call("GET", f"/api/v1/alerts/history?server_id={sid}")
        expect("alarmverlauf lesen", st, 200)
        seen = {e["event"] for e in hist["entries"] if e["rule_name"] == RULE}
        if not {"firing", "resolved"} <= seen:
            fail("alert history", f"events {sorted(seen)}")
        if sig_errors(events):  # every received webhook, not only firing/resolved
            fail("check webhooks", f"{len(sig_errors(events))} request(s) with an invalid signature: {sorted(set(sig_errors(events)))}")
        print("OK E2E alert")
    finally:
        srv.shutdown()
        if stopped:  # failure between stop and start: start the agent again so the cleanup steps find it
            run(start_cmd)


def selftest() -> None:
    def ev(event, server="a", rule=RULE, err=None, **extra):
        return {"payload": {"event": event, "rule": rule, "server": server, **extra}, "sig_err": err}

    evs = [ev("firing", server="b"), ev("firing", rule="CPU-Auslastung"), ev("resolved"), ev("firing", err="x")]
    assert find_event(evs, "firing", RULE, "a")["sig_err"] == "x"  # match, the signature error stays visible
    assert find_event(evs, "resolved", RULE, "a") is evs[2]
    assert find_event(evs, "changed", RULE, "a") is None
    assert find_event(evs, "firing", RULE, "c") is None
    assert find_event([], "firing", RULE, "a") is None
    assert clean_resolve(ev("resolved", reason=None)["payload"])
    assert not clean_resolve(ev("resolved", reason="rule_deleted")["payload"])
    assert not clean_resolve(ev("resolved")["payload"])  # reason missing
    assert sig_errors(evs) == ["x"] and sig_errors([ev("firing")]) == []


if __name__ == "__main__":
    a = sys.argv[1:]
    if a == ["--selftest"]:
        selftest()
        print("OK self-test")
    elif len(a) == 8 and a[4] == "--stop-cmd" and a[6] == "--start-cmd":
        main(a[0], a[1], int(a[2]), a[3], a[5], a[7])
    else:
        fail("usage", "e2e_alert.py MANAGER_URL STATE_FILE LISTEN_PORT AGENT_NAME --stop-cmd CMD --start-cmd CMD")
