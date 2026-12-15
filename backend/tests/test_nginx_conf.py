import dataclasses
import re

import pytest

from moni.config import Settings
from moni.manager import nginx
from moni.secretbox import generate_key


def _s(**env):
    return Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": generate_key(), **env})


def _servers(conf: str) -> list[str]:
    """The top-level `server { … }` blocks."""
    out, depth, start = [], 0, None
    for m in re.finditer(r"[{}]", conf):
        if m.group() == "{":
            if depth == 0:
                start = conf.rfind("server", 0, m.start())
            depth += 1
        else:
            depth -= 1
            if depth == 0:
                out.append(conf[start:m.end()])
    assert depth == 0
    return out


def _location(conf: str, path: str) -> str:
    m = re.search(r"location " + re.escape(path) + r" \{(.*?)\}", conf, re.S)
    assert m, path
    return m.group(1)


def test_render_tls_on_has_443_redirect_and_no_realip():
    conf = nginx.render(_s(MONI_TLS="on", MONI_TRUSTED_PROXIES="10.0.0.0/8"))  # proxies only apply with tls=off
    main, reject, redirect = _servers(conf)
    assert "listen 443 ssl;" in main and "listen 80" not in main
    assert 'add_header Strict-Transport-Security "max-age=31536000" always;' in main
    for line in ("ssl_certificate /data/tls/https.crt;", "ssl_certificate_key /data/tls/https.key;",
                 "ssl_protocols TLSv1.2 TLSv1.3;"):
        assert line in main
    assert "location /api {" in main and "location / {" in main
    assert [ln.strip() for ln in redirect.splitlines()[1:-1] if ln.strip() and "log" not in ln] == [
        "listen 80;", f"server_name {' '.join(_s().manager_hostnames)};",
        "return 301 https://$host:8443$request_uri;"]  # default: published port 8443 (D7)
    assert [ln.strip() for ln in reject.splitlines()[1:-1] if ln.strip() and "log" not in ln] == [
        "listen 80 default_server;", "return 400;"]
    assert "real_ip" not in conf and "set_real_ip_from" not in conf


def test_render_redirect_only_for_certificate_names():
    conf = nginx.render(_s(MONI_TLS="on", MONI_MANAGER_HOSTNAMES="moni.example.org, 192.0.2.7, 2001:db8::1"))
    assert "server_name moni.example.org 192.0.2.7 [2001:db8::1];" in _servers(conf)[2]
    assert "Strict-Transport-Security" not in nginx.render(_s(MONI_TLS="off"))


@pytest.mark.parametrize("bad", ["evil.example.org;\n    return 200", "a b", "x;"])
def test_render_rejects_injected_hostnames(bad):
    s = dataclasses.replace(_s(MONI_TLS="on"), manager_hostnames=("moni.example.org", bad))
    with pytest.raises(ValueError):
        nginx.render(s)


def test_render_tls_off_with_trusted_proxies_sets_realip():
    conf = nginx.render(_s(MONI_TLS="off", MONI_TRUSTED_PROXIES="10.0.0.0/8, 192.168.1.10, fd00::/8"))
    (main,) = _servers(conf)
    assert "listen 80;" in main and "443" not in conf and "ssl" not in conf and "return 301" not in conf
    lines = [ln.strip() for ln in main.splitlines()]
    assert [ln for ln in lines if "real_ip" in ln] == [
        "set_real_ip_from 10.0.0.0/8;", "set_real_ip_from 192.168.1.10/32;", "set_real_ip_from fd00::/8;",
        "real_ip_header X-Forwarded-For;", "real_ip_recursive on;"]
    # the backend gets the address determined by realip, never the chain sent by the client
    assert "proxy_set_header X-Forwarded-For $remote_addr;" in _location(conf, "/api")


def test_render_tls_off_without_proxies_has_no_realip():
    conf = nginx.render(_s(MONI_TLS="off"))
    assert "real_ip" not in conf and len(_servers(conf)) == 1


@pytest.mark.parametrize("tls", ["on", "off"])
def test_render_oidc_callback_error_log_crit(tls):
    conf = nginx.render(_s(MONI_TLS=tls))
    block = _location(conf, "/api/v1/auth/oidc/callback/")
    assert "error_log /dev/stderr crit;" in block
    assert "proxy_pass http://127.0.0.1:8001;" in block
    assert block.replace("error_log /dev/stderr crit;", "").split() == _location(conf, "/api").split()


# from the previous static nginx default in the Dockerfile, 1:1
_KEPT = [
    "# P3-R6: $uri instead of $request, so the OIDC code (query string) never ends up in the access log",
    """log_format moni '$remote_addr [$time_iso8601] "$request_method $uri" $status $body_bytes_sent "$http_user_agent"';""",
    "server_name localhost;",
    "access_log /dev/stdout moni;",
    "error_log /dev/stderr warn;",
    "client_max_body_size 1m;",
    "client_body_temp_path /tmp/nginx-client-body;",
    "proxy_temp_path /tmp/nginx-proxy;",
    "fastcgi_temp_path /tmp/nginx-fastcgi;",
    "uwsgi_temp_path /tmp/nginx-uwsgi;",
    "scgi_temp_path /tmp/nginx-scgi;",
    """add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; """
    """img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; """
    """form-action 'self'; require-trusted-types-for 'script'; trusted-types 'none'" always;""",
    'add_header X-Content-Type-Options "nosniff" always;',
    'add_header Referrer-Policy "no-referrer" always;',
    'add_header X-Frame-Options "DENY" always;',
    'add_header Permissions-Policy "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), '
    'microphone=(), payment=(), usb=()" always;',
]
_HTTP_LEVEL = ("client_body_temp_path", "proxy_temp_path", "fastcgi_temp_path", "uwsgi_temp_path", "scgi_temp_path")
_KEPT_ROOT = ["root /app/frontend/dist;", "try_files $uri $uri/ /index.html;",
              "expires -1;  # index.html always fresh, so it never points to assets of an older build"]
_KEPT_API = ["proxy_pass http://127.0.0.1:8001;", "proxy_set_header Host $host;",
             "proxy_set_header X-Real-IP $remote_addr;", "proxy_set_header X-Forwarded-For $remote_addr;",
             "proxy_set_header X-Forwarded-Proto $scheme;", "proxy_read_timeout 30s;"]


@pytest.mark.parametrize("tls", ["on", "off"])
def test_render_keeps_security_headers_and_log_format(tls):
    conf = nginx.render(_s(MONI_TLS=tls))
    lines = {ln.strip() for ln in conf.splitlines()}
    main = _servers(conf)[0]
    for line in _KEPT:
        assert line in lines, line
        assert line.startswith(("#", "log_format", *_HTTP_LEVEL)) or line in main, line
    for line in _KEPT:  # at http level, so the redirect server inherits them too (read-only file system)
        if line.startswith(_HTTP_LEVEL):
            assert line + "\n" in conf.split("server {")[0], line
    assert [ln.strip() for ln in _location(conf, "/").splitlines() if ln.strip()] == _KEPT_ROOT
    assert [ln.strip() for ln in _location(conf, "/api").splitlines() if ln.strip()] == _KEPT_API


@pytest.mark.parametrize("bad", ["10.0.0.0/8;\n    return 200", "10.0.0.0/8 ", "evil", "10.0.0.0/8\n", "1.2.3.4/8/8"])
def test_render_rejects_injected_tokens(bad):
    s = dataclasses.replace(_s(MONI_TLS="off"), trusted_proxies=("10.0.0.0/8", bad))
    with pytest.raises(ValueError):
        nginx.render(s)


@pytest.mark.parametrize("port,target", [("8443", "https://$host:8443$request_uri"), ("443", "https://$host$request_uri"),
                                         ("9443", "https://$host:9443$request_uri")])
def test_render_redirect_uses_published_https_port(port, target):
    conf = nginx.render(_s(MONI_TLS="on", MONI_HTTPS_PORT=port))
    assert [ln.strip() for ln in _servers(conf)[2].splitlines() if "return" in ln] == [f"return 301 {target};"]


def test_render_rejects_non_int_port():
    s = dataclasses.replace(_s(MONI_TLS="on"), https_port="443;\n    return 200")
    with pytest.raises(AssertionError):
        nginx.render(s)


def test_csp_has_no_external_sources_and_no_unsafe_inline():
    conf = nginx.render(_s(MONI_TLS="off"))
    assert "googleapis" not in conf and "gstatic" not in conf and "'unsafe-inline'" not in conf
    assert "require-trusted-types-for 'script'" in conf and "trusted-types 'none'" in conf and "object-src 'none'" in conf
    assert "root /app/frontend/dist;" in conf


@pytest.mark.parametrize("tls", ["on", "off"])
def test_render_compresses_only_static_files_and_measurement_data(tls):
    main = _servers(nginx.render(_s(MONI_TLS=tls)))[0]
    # BREACH: off for the whole server, on only in blocks without secrets in the body
    head = main.split("\n    location")[0]
    assert "gzip off;" in head and "gzip on;" not in head
    blocks = re.findall(r"location ([^{]*)\{(.*?)\n    \}", main, re.S)
    compressed = {path.strip() for path, body in blocks if "gzip on;" in body}
    assert compressed == {"/assets/", r"~ ^/api/v1/servers/[0-9]+/(history|availability|forecast)$"}
    for path, body in blocks:  # add_header in a location would drop the inherited security headers
        assert "add_header" not in body, path


@pytest.mark.parametrize("path", ["/api/v1/servers/3/history", "/api/v1/servers/12/availability", "/api/v1/servers/1/forecast"])
def test_measurement_location_matches_only_measurement_paths(path):
    conf = nginx.render(_s(MONI_TLS="off"))
    pattern = re.search(r"location ~ (\S+) \{", conf).group(1)
    assert re.search(pattern, path)
    for other in ("/api/v1/servers/3", "/api/v1/servers/3/agent-tokens", "/api/v1/auth/session",
                  "/api/v1/servers/3/history/x", "/api/v1/servers/x/history"):
        assert not re.search(pattern, other), other


def test_assets_are_cached_and_not_rewritten_to_index():
    block = _location(nginx.render(_s(MONI_TLS="off")), "/assets/")
    assert "expires 1y;" in block and "try_files $uri =404;" in block and "root /app/frontend/dist;" in block


def test_measurement_location_proxies_like_api():
    conf = nginx.render(_s(MONI_TLS="off"))
    block = re.search(r"location ~ \S+ \{(.*?)\}", conf, re.S).group(1)
    assert [ln.strip() for ln in block.splitlines() if ln.strip() and "gzip" not in ln] == _KEPT_API
