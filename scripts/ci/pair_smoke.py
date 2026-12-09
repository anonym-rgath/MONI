#!/usr/bin/env python3
"""Pairing smoke test: pair_smoke.py MANAGER_URL PAIRING_CODE AGENT_URL STATE_FILE.

Pairs a real agent with the manager over mTLS and waits for status ok, security mtls and history points.
Signs in with the fixed CI credentials from _moni.py and the next recovery code that manager_auth_smoke.py
puts into STATE_FILE (single use, it is taken out) (robust against the TOTP time step, which is already used up
there after the sign-in). Never prints password, codes, cookies or CSRF.
"""
from __future__ import annotations

import sys
import time

from _moni import Client, expect as _expect, fail as _fail, login_with_recovery, take_recovery


def fail(step: str, detail: str = "") -> None:
    _fail("pairing", step, detail)


def expect(step: str, got: int, want: int) -> None:
    _expect("Kopplung", step, got, want)


def main(base: str, pairing_code: str, agent_url: str, state_file: str) -> None:
    recovery = take_recovery(state_file)
    c = Client(base)
    csrf = login_with_recovery(c, "Kopplung", recovery)
    st, server = c.call("POST", "/api/v1/servers", {"name": "ci-agent", "pairing_code": pairing_code, "url": agent_url}, csrf=csrf)
    expect("server koppeln", st, 201)
    sid = server["id"]
    deadline = time.time() + 60  # own deadline per step
    while True:
        st, servers = c.call("GET", "/api/v1/servers")
        expect("servers lesen", st, 200)
        cur = next((s for s in servers if s["id"] == sid), None)
        if cur and cur.get("status") == "ok" and cur.get("security") == "mtls":
            break
        if time.time() > deadline:
            fail("waiting for ok/mtls", f"status={cur and cur.get('status')}, security={cur and cur.get('security')}")
        time.sleep(2)
    deadline = time.time() + 60
    while True:
        st, hist = c.call("GET", f"/api/v1/servers/{sid}/history?metric=moni_host_memory_usage_percent")
        expect("verlauf lesen", st, 200)
        n = sum(len(x["points"]) for x in hist["series"])
        if n >= 2:
            break
        if time.time() > deadline:
            fail("waiting for history", f"{n} points")
        time.sleep(3)
    print("OK pairing")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        fail("usage", "pair_smoke.py MANAGER_URL PAIRING_CODE AGENT_URL STATE_FILE")
    main(*sys.argv[1:])
