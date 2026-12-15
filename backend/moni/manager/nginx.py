"""nginx configuration of the manager image, generated from the settings at container start (D7, D8)."""
import ipaddress
import re
from pathlib import Path

from moni.config import Settings

CONF_PATH = Path("/tmp/moni-nginx/moni.conf")  # the main nginx.conf includes /tmp/moni-nginx/*.conf (Dockerfile)
_CIDR = re.compile(r"[0-9A-Fa-f:.]+/[0-9]{1,3}")
_HOST = re.compile(r"[a-z0-9]([a-z0-9.-]*[a-z0-9])?")

_PROXY = """\
        proxy_pass http://127.0.0.1:8001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
"""

# no add_header here: it would drop the security headers inherited from the server block
_GZIP = """\
        gzip on;
        gzip_vary on;
        gzip_proxied any;
        gzip_comp_level 5;
        gzip_min_length 1024;
"""

_BODY = """\
    server_name localhost;
    access_log /dev/stdout moni;
    error_log /dev/stderr warn;
    client_max_body_size 1m;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; \
img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; \
form-action 'self'; require-trusted-types-for 'script'; trusted-types 'none'" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header X-Frame-Options "DENY" always;
    add_header Permissions-Policy "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), \
microphone=(), payment=(), usb=()" always;

    # BREACH: compression only where no secret (session, CSRF, token) is in the body; see _GZIP
    gzip off;

    location / {
        root /app/frontend/dist;
        try_files $uri $uri/ /index.html;
        expires -1;  # index.html always fresh, so it never points to assets of an older build
    }

    # file names carry a content hash: cache for a year, a new build has new names
    location /assets/ {
        root /app/frontend/dist;
        try_files $uri =404;
        expires 1y;
""" + _GZIP + """\
        gzip_types text/css application/javascript image/svg+xml;
    }

    location /api {
""" + _PROXY + """\
    }

    # pure measurement data, no secrets and no echoed input: safe to compress
    location ~ ^/api/v1/servers/[0-9]+/(history|availability|forecast)$ {
""" + _GZIP + """\
        gzip_types application/json;
""" + _PROXY + """\
    }

    # package 3: on a backend outage the request including the OIDC code would end up in the error_log
    location /api/v1/auth/oidc/callback/ {
        error_log /dev/stderr crit;
""" + _PROXY + """\
    }
}
"""

_HEAD = """\
# P3-R6: $uri instead of $request, so the OIDC code (query string) never ends up in the access log
log_format moni '$remote_addr [$time_iso8601] "$request_method $uri" $status $body_bytes_sent "$http_user_agent"';
# at http level, so every server inherits them: the file system is read-only, only /tmp is writable
client_body_temp_path /tmp/nginx-client-body;
proxy_temp_path /tmp/nginx-proxy;
fastcgi_temp_path /tmp/nginx-fastcgi;
uwsgi_temp_path /tmp/nginx-uwsgi;
scgi_temp_path /tmp/nginx-scgi;
"""

_TLS = """\
server {
    listen 443 ssl;
    ssl_certificate /data/tls/https.crt;
    ssl_certificate_key /data/tls/https.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    # N1: without includeSubDomains, so other services under subdomains are not affected
    add_header Strict-Transport-Security "max-age=31536000" always;
"""

# N4: only names from the certificate are redirected; a foreign Host header gets 400 instead of a redirect
_REDIRECT = """
server {{
    listen 80 default_server;
    access_log /dev/stdout moni;
    return 400;
}}

server {{
    listen 80;
    server_name {names};
    access_log /dev/stdout moni;
    return 301 https://$host{port}$request_uri;
}}
"""


def _server_name(name: str) -> str:
    try:
        ip = ipaddress.ip_address(name)
    except ValueError:
        if not _HOST.fullmatch(name):  # already checked in Settings; here against any injection into the configuration
            raise ValueError("Invalid entry in MONI_MANAGER_HOSTNAMES") from None
        return name
    return f"[{ip}]" if ip.version == 6 else str(ip)


def render(s: Settings) -> str:
    if s.tls == "on":
        assert isinstance(s.https_port, int)  # against any injection into the configuration
        names = " ".join(_server_name(n) for n in s.manager_hostnames)
        return _HEAD + _TLS + _BODY + _REDIRECT.format(names=names, port="" if s.https_port == 443 else f":{s.https_port}")
    realip = ""
    if s.trusted_proxies:  # only requests from these addresses may replace $remote_addr via X-Forwarded-For (D8)
        for cidr in s.trusted_proxies:
            if not _CIDR.fullmatch(cidr):  # already checked in Settings; here against any injection into the configuration
                raise ValueError("Invalid entry in MONI_TRUSTED_PROXIES")
            realip += f"    set_real_ip_from {cidr};\n"
        realip += "    real_ip_header X-Forwarded-For;\n    real_ip_recursive on;\n"
    return _HEAD + "server {\n    listen 80;\n" + realip + _BODY
