"""Inventory of all writing routes: every new route is automatically checked for role, CSRF and authentication."""
import re

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from starlette.routing import Route

from conftest import TEST_PASSWORD
from moni.auth.sessions import COOKIE

WRITE = {"POST", "PUT", "PATCH", "DELETE"}
# flows reachable before sign-in; every exception is listed here explicitly
PRE_AUTH = {
    ("POST", "/api/v1/setup"),
    ("POST", "/api/v1/auth/login"),
    ("POST", "/api/v1/auth/login/mfa"),
    ("POST", "/api/v1/auth/totp/setup"),
    ("POST", "/api/v1/auth/totp/confirm"),
    ("POST", "/api/v1/auth/totp/skip"),
    ("POST", "/api/v1/auth/logout"),
    ("GET", "/api/v1/auth/oidc/start"),
    ("GET", "/api/v1/auth/oidc/callback/{pid}"),
    ("POST", "/api/v1/agent-enrollments/claim"),  # the new agent with its one-time token (enroll_api.py)
    ("POST", "/api/v1/ingest"),  # agents that connect to the manager, with their push token (ingest.py)
}
BODIES = {
    ("PUT", "/api/v1/two-factor-policy"): {"required": True},
    ("POST", "/api/v1/servers"): {"name": "a", "url": "https://a", "token": "t"},
    ("PATCH", "/api/v1/servers/{server_id}"): {"enabled": False},
    ("POST", "/api/v1/account/password"): {"current_password": "wrong-wrong-1", "new_password": "Brand-new-password-42"},
    ("POST", "/api/v1/account/recovery-codes"): {"code": "123456"},
    ("POST", "/api/v1/users"): {"email": "new@example.org", "role": "viewer", "password": TEST_PASSWORD},
    ("PATCH", "/api/v1/users/{user_id}"): {"name": "x"},
    ("POST", "/api/v1/users/{user_id}/password"): {"password": "A-brand-new-Password"},
    ("POST", "/api/v1/tokens"): {"name": "t"},
    ("PUT", "/api/v1/auth/oidc/public-url"): {"public_url": "https://moni.example.org"},
    ("PUT", "/api/v1/auth/oidc/providers/{pid}"): {"issuer": "https://idp.example.org", "client_id": "moni"},
    ("POST", "/api/v1/alert-rules"): {"name": "r", "metric": "moni_host_cpu_usage_percent", "op": ">", "critical": 90},
    ("PATCH", "/api/v1/alert-rules/{rule_id}"): {"enabled": False},
    ("POST", "/api/v1/alert-channels"): {"name": "c", "kind": "webhook", "url": "https://example.org/h"},
    ("PATCH", "/api/v1/alert-channels/{channel_id}"): {"enabled": False},
    ("PUT", "/api/v1/servers/{server_id}/mute"): {"until": "2999-01-01T00:00:00Z"},
    ("PUT", "/api/v1/alert-settings"): {"remind_minutes": 60},
    ("POST", "/api/v1/agent-enrollments"): {"name": "n", "url": "https://n.example.org:9810", "os": "linux",
                                            "manager_url": "https://moni.example.org"},
}
NO_ROLE = "Permission denied"
NO_CSRF = "CSRF token missing or invalid"


def _walk(routes, prefix=""):
    # since fastapi 0.137 app.routes is a tree of included routers (internal class with original_router).
    # unknown nodes fail loudly, so no route silently drops out of the inventory after a fastapi update.
    for r in routes:
        if isinstance(r, APIRoute):
            yield from ((m, prefix + r.path) for m in sorted(r.methods))
        elif hasattr(r, "original_router"):
            yield from _walk(r.original_router.routes, prefix + r.include_context.prefix)
        elif isinstance(r, Route) and r.include_in_schema is False:
            continue  # /docs, /openapi.json and co. from FastAPI itself
        else:
            raise AssertionError(f"Unknown route type in the inventory: {r!r}")


def _routes(app):
    return list(_walk(app.routes))


def test_inventory_matches_openapi(mgr_app):
    documented = {(m.upper(), p) for p, ops in mgr_app.openapi()["paths"].items() for m in ops}
    assert documented <= set(_routes(mgr_app))  # the inventory sees at least everything that is documented


def _url(path):
    return re.sub(r"\{(\w+)\}", lambda m: "google" if m[1] == "pid" else "999999", path)


def test_pre_auth_allowlist_is_current(mgr_app):
    assert PRE_AUTH <= set(_routes(mgr_app))  # outdated exceptions stand out


@pytest.mark.parametrize("case", ["viewer_with_csrf", "admin_without_csrf", "anonymous"])
def test_every_write_route_checks_role_csrf_and_login(mgr_app, make_user, login_cookie, case):
    if case == "anonymous":
        client, headers = TestClient(mgr_app, base_url="https://testserver"), {}
    else:
        cookie, csrf = login_cookie(make_user("viewer" if case == "viewer_with_csrf" else "admin"))
        client = TestClient(mgr_app, base_url="https://testserver")
        client.cookies.set(COOKIE, cookie)
        headers = {"X-CSRF-Token": csrf} if case == "viewer_with_csrf" else {}
    checked = []
    for method, path in _routes(mgr_app):
        if method not in WRITE or (method, path) in PRE_AUTH:
            continue
        r = client.request(method, _url(path), json=BODIES.get((method, path)), headers=headers)
        got = (r.status_code, r.json().get("detail"))
        if case == "anonymous":
            assert got == (401, "Not signed in"), (method, path)
        elif case == "admin_without_csrf":
            assert got == (403, NO_CSRF), (method, path)
        elif path.startswith("/api/v1/account/"):  # account routes also apply to viewers
            assert r.status_code != 403, (method, path, got)
        else:
            assert got == (403, NO_ROLE), (method, path)
        checked.append((method, path))
    assert len(checked) >= 16  # the inventory really takes effect


@pytest.mark.parametrize("path", ["/api/v1/users", "/api/v1/tokens", "/api/v1/audit", "/api/v1/auth/oidc/providers",
                                  "/api/v1/alert-channels", "/api/v1/alert-settings",
                                  "/api/v1/servers/{id}/agent-tokens", "/api/v1/agent-enrollments"])
def test_viewer_cannot_read_admin_lists(mgr_client, make_user, login_cookie, path):
    path = path.replace("{id}", "999999")
    mgr_client.cookies.set(COOKIE, login_cookie(make_user("viewer"))[0])
    r = mgr_client.get(path)
    assert (r.status_code, r.json()["detail"]) == (403, NO_ROLE)


# public read routes without sign-in; every exception is listed here explicitly
PUBLIC_GET = {"/api/v1/health", "/api/v1/ready"}


def test_public_ready_route_is_deliberate(mgr_app, mgr_client):
    assert ("GET", "/api/v1/ready") in _routes(mgr_app)
    assert mgr_client.get("/api/v1/ready").status_code != 401
    assert mgr_client.get("/api/v1/metrics").status_code == 401  # metrics stay protected
