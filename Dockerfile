# Multi-stage build for Moni
# The frontend build runs on the build platform (the result is architecture-independent, faster for multi-arch).
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:7c6af15abe4e3de859690e7db171d0d711bf37d27528eddfe625b2fe89e097f8 AS frontend-builder

WORKDIR /app/frontend
# --ignore-scripts: no install scripts of the dependencies in the build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts
COPY frontend/ .
RUN npm run build

# Agent image: only the measuring service (no nginx, no frontend)
FROM python:3.14-slim@sha256:9aaa474097d094040649f2162a627c0049b408f52138d980916788d80f04802f AS agent

WORKDIR /app

# Fixes from Debian updates that are not yet in the base image (zlib1g, libzstd1: CVE-2026-124851; OpenSSL: CVE-2026-107494;
# glibc: CVE-2026-136270; login.defs, passwd: CVE-2026-150246);
# goes away with a newer digest
RUN apt-get update && apt-get install -y --no-install-recommends --only-upgrade libc6 libc-bin zlib1g libzstd1 libssl3t64 openssl openssl-provider-legacy login.defs passwd \
    && rm -rf /var/lib/apt/lists/*

# pip and setuptools are not needed at runtime; without them their bundled dependencies go away (Trivy)
COPY backend/requirements-docker.txt ./backend/
RUN pip install --no-cache-dir --require-hashes --no-deps -r backend/requirements-docker.txt \
    && pip uninstall -y pip setuptools

COPY backend/moni /app/moni

RUN addgroup --system app \
    && adduser --system --ingroup app --home /app app \
    && mkdir -p /data \
    && chown app:app /data

ENV MONI_DATA_DIR=/data PYTHONUNBUFFERED=1

USER app

EXPOSE 9810

# Only a sign of life: https without certificate verification (MONI_TLS=on), otherwise http (MONI_TLS=off).
# Pick the scheme from MONI_TLS: trying https first on a plain-http agent logs "Invalid HTTP request received" every run.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os, ssl, urllib.request as u; off = os.environ.get('MONI_TLS', 'on') == 'off'; u.urlopen(('http' if off else 'https') + '://127.0.0.1:9810/api/v1/health', timeout=3, context=None if off else ssl._create_unverified_context())"

CMD ["python", "-m", "moni"]

# Manager image: nginx (frontend + /api proxy) and manager backend under supervisord
FROM python:3.14-slim@sha256:9aaa474097d094040649f2162a627c0049b408f52138d980916788d80f04802f AS manager

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    nginx \
    supervisor \
    curl \
    libc6 \
    libc-bin \
    zlib1g \
    libzstd1 \
    libssl3t64 \
    openssl \
    openssl-provider-legacy \
    login.defs \
    passwd \
    && sed -i 's|^user .*|# user directive disabled for non-root runtime;|' /etc/nginx/nginx.conf \
    && sed -i 's|^pid .*|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
    && sed -i 's|^[[:space:]]*error_log .*|error_log /dev/stderr warn;|' /etc/nginx/nginx.conf \
    && sed -i 's|^[[:space:]]*access_log .*|    access_log /dev/stdout;|' /etc/nginx/nginx.conf \
    && sed -i 's|include /etc/nginx/sites-enabled/\*;|include /tmp/moni-nginx/*.conf;|' /etc/nginx/nginx.conf \
    && grep -q 'include /tmp/moni-nginx/\*.conf;' /etc/nginx/nginx.conf \
    && rm -f /etc/nginx/sites-enabled/default \
    && rm -rf /var/lib/apt/lists/*

# pip and setuptools are not needed at runtime; without them their bundled dependencies go away (Trivy)
COPY backend/requirements-docker.txt ./backend/
RUN pip install --no-cache-dir --require-hashes --no-deps -r backend/requirements-docker.txt \
    && pip uninstall -y pip setuptools

COPY backend/moni ./moni
# template for the agent install script that the manager offers for download (moni/manager/enroll.py)
COPY compose.agent.yaml ./moni/manager/installers/compose.agent.yaml

COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

RUN addgroup --system app \
    && adduser --system --ingroup app --home /app app \
    && mkdir -p /data \
    && chown app:app /data

# Supervisor config with logging
RUN echo '[supervisord] \n\
nodaemon=true \n\
logfile=/tmp/supervisord.log \n\
pidfile=/tmp/supervisord.pid \n\
childlogdir=/tmp \n\
\n\
[program:nginx] \n\
command=nginx -g "daemon off;" \n\
autostart=true \n\
autorestart=true \n\
stdout_logfile=/dev/stdout \n\
stdout_logfile_maxbytes=0 \n\
stderr_logfile=/dev/stderr \n\
stderr_logfile_maxbytes=0 \n\
\n\
[program:backend] \n\
command=python -m moni \n\
directory=/app \n\
environment=MONI_ROLE="manager",MONI_PORT="8001",MONI_DATA_DIR="/data",MONI_BIND_HOST="127.0.0.1",MONI_TRUST_LOCAL_PROXY="1" \n\
autostart=true \n\
autorestart=true \n\
stdout_logfile=/dev/stdout \n\
stdout_logfile_maxbytes=0 \n\
stderr_logfile=/dev/stderr \n\
stderr_logfile_maxbytes=0 \n\
' > /etc/supervisor/conf.d/supervisord.conf

RUN mkdir -p /var/log/supervisor

# Also for `docker compose exec … python -m moni.cli`: without MONI_ROLE the CLI would run in the agent role
ENV MONI_ROLE=manager MONI_DATA_DIR=/data PYTHONUNBUFFERED=1

USER app

EXPOSE 80 443

# One command for tls=on and off: -L follows the redirect from port 80; its target is the published port
# (MONI_HTTPS_PORT), but inside the container nginx listens on 443. Without a backend nginx returns 502 and the check fails.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsSkL --connect-to "127.0.0.1:${MONI_HTTPS_PORT:-8443}:127.0.0.1:443" http://127.0.0.1/api/v1/health

# The nginx configuration and HTTPS certificate are created at startup from the settings (moni/manager/nginx.py)
CMD ["sh", "-c", "python -m moni.cli tls init && exec /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf"]
