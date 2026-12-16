import ipaddress
import logging
import math
import ntpath
import os
import posixpath
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from moni.collect.host import read_hostname

log = logging.getLogger(__name__)


def _num(conv, what, env, name, default):
    try:
        return conv(env.get(name, default))
    except ValueError:
        raise ValueError(f"{name} must be {what}") from None


def _int(env, name, default):
    return _num(int, "an integer", env, name, default)


def _float(env, name, default):
    return _num(float, "a number", env, name, default)


def _flag(raw: str, name: str) -> bool:
    v = raw.strip().lower()
    if v not in ("", "0", "1", "true", "false"):
        raise ValueError(f"{name} must be 0, 1, true or false")
    return v in ("1", "true")


_HOST_RE = re.compile(r"[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?")


def _check_host(host: str) -> None:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not _HOST_RE.fullmatch(host):
            raise ValueError("MONI_BIND_HOST must be an IP address or a host name") from None


_ENROLL_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")  # secrets.token_urlsafe(32), see manager/enroll.py
_BASE64 = re.compile(r"[A-Za-z0-9+/=]{1,16384}")


def _enroll_token(raw: str) -> str:
    if raw and not _ENROLL_TOKEN.fullmatch(raw):
        raise ValueError("MONI_ENROLL_TOKEN has an invalid format")  # never the value itself
    return raw


def _enroll_ca(raw: str, name: str = "MONI_ENROLL_CA") -> str:
    if raw and not _BASE64.fullmatch(raw):
        raise ValueError(f"{name} must be a base64-encoded PEM certificate")
    return raw


_PUSH_TOKEN = re.compile(r"moni_push_[A-Za-z0-9_-]{43}")  # manager/servers.py new_push_token


def _push_token(raw: str) -> str:
    if raw and not _PUSH_TOKEN.fullmatch(raw):
        raise ValueError("MONI_PUSH_TOKEN has an invalid format")  # never the value itself
    return raw


def _list(raw: str) -> list[str]:
    return [x.strip() for x in raw.split(",") if x.strip()]


def _proxies(raw: str) -> tuple[str, ...]:
    """IPs and CIDRs (D8); normalized as networks because uvicorn parses networks strictly."""
    out = []
    for x in _list(raw):
        try:
            out.append(str(ipaddress.ip_network(x, strict=False)))
        except ValueError:
            raise ValueError(f"MONI_TRUSTED_PROXIES contains an invalid address: {x}") from None
    return tuple(out)


def _host_name(x: str) -> str | None:
    """IP address or DNS name in the form that also appears in the certificate; otherwise None."""
    try:
        return str(ipaddress.ip_address(x))
    except ValueError:
        ok = len(x) <= 253 and _HOST_RE.fullmatch(x)
        return x.lower() if ok else None


def _manager_hostnames(raw: str, host_etc: str) -> tuple[str, ...]:
    """SANs of the HTTPS certificate (D7); default <hostname>, localhost, 127.0.0.1."""
    names = _list(raw)
    if not names:  # an unusable system host name drops out of the default instead of blocking the start
        return tuple(dict.fromkeys(n for n in (_host_name(read_hostname(host_etc)), "localhost", "127.0.0.1") if n))
    out = []
    for x in names:
        if (n := _host_name(x)) is None:
            raise ValueError(f"MONI_MANAGER_HOSTNAMES contains an invalid name: {x}")
        out.append(n)
    return tuple(dict.fromkeys(out))


_WATCH_NAME = re.compile(r"[A-Za-z0-9@._:+-]{1,128}")
WATCH_MAX = 50


def _names(raw: str, name: str) -> tuple[str, ...]:
    """Comma-separated names to watch; letters, digits and @._:+- only (they end up in labels and paths)."""
    out = tuple(dict.fromkeys(x.strip() for x in raw.split(",") if x.strip()))
    if len(out) > WATCH_MAX:
        raise ValueError(f"{name}: at most {WATCH_MAX} names")
    for x in out:
        if not _WATCH_NAME.fullmatch(x) or x in (".", ".."):
            raise ValueError(f"{name} contains an invalid name: {x[:40]}")
    return out


def _public_url(raw: str, name: str = "MONI_PUBLIC_URL") -> str:
    url = raw.removesuffix("/")
    if not url:
        return ""
    err = f"{name} must be https://host[:port]"
    try:
        p = urlsplit(url)
        port = p.port  # ValueError for a broken or too large port
        _check_host(p.hostname or "")
    except ValueError:
        raise ValueError(err) from None
    # only scheme and host[:port]: no path, no query, no fragment, no credentials
    if url != f"https://{p.netloc}" or "@" in p.netloc or p.netloc.endswith(":") or port == 0:
        raise ValueError(err)
    return url


_WINDOWS = sys.platform == "win32"


def _default_data_dir(env: Mapping[str, str]) -> str:
    """Container: the volume /data. Windows agent: below ProgramData, which only administrators and SYSTEM may write."""
    if _WINDOWS:
        return os.path.join(env.get("ProgramData", r"C:\ProgramData"), "Moni", "agent")
    return "/data"


def _default_checks_dir(env: Mapping[str, str]) -> str:
    """Windows agent: the folder install.ps1 creates (only administrators and SYSTEM write). Linux: off unless the
    Compose file mounts a folder and sets MONI_CHECKS_DIR."""
    if _WINDOWS:
        return os.path.join(env.get("ProgramData", r"C:\ProgramData"), "Moni", "checks")
    return ""


@dataclass(frozen=True)
class Settings:
    role: str
    host_proc: str
    host_sys: str
    host_etc: str
    host_root: str
    docker_api_base: str
    docker_stats_timeout: float
    docker_inspect_timeout: float
    max_docker_workers: int
    collect_interval_seconds: int
    buffer_seconds: int
    data_dir: str
    tls: str
    port: int
    rate_limit_per_minute: int
    cors_origins: tuple[str, ...]
    secret_key: str = field(default="", repr=False)
    poll_timeout_seconds: float = 10.0
    retention_raw_hours: int = 48
    retention_minute_days: int = 30
    retention_hour_days: int = 365
    bind_host: str = "0.0.0.0"
    trust_local_proxy: bool = False
    allow_private_targets: bool = True  # N5: agents, webhooks, OIDC, SMTP in the private network; link-local never
    session_idle_minutes: int = 60
    session_max_hours: int = 12
    public_url: str = ""
    trusted_proxies: tuple[str, ...] = ()
    manager_hostnames: tuple[str, ...] = ("localhost", "127.0.0.1")
    api_docs: bool = False  # N3: /api/v1/docs and /api/v1/openapi.json only when explicitly requested
    https_port: int = 8443  # externally reachable HTTPS port of the manager, target of the redirect from port 80
    # agent only: self-registration with the manager after an installation from the manager's download (enroll.py)
    enroll_url: str = ""
    enroll_token: str = field(default="", repr=False)
    enroll_ca: str = field(default="", repr=False)
    # agent only: send measurements to the manager instead of being polled (agent/push.py)
    push_url: str = ""
    push_token: str = field(default="", repr=False)
    push_ca: str = field(default="", repr=False)
    # agent only, Windows only: install newer releases the manager announces (agent/autoupdate.py, windows/update.ps1)
    auto_update: bool = False
    # last lines of containers and services on demand (agent/logs.py); manager too, for its own host
    logs: bool = False
    # custom checks: scripts in a fixed folder of the host (collect/scripts.py); empty = off
    checks_dir: str = ""
    checks_interval_seconds: int = 60
    checks_timeout_seconds: int = 10
    # agent only: services (systemd units, Windows services) and process names to watch
    watch_services: tuple[str, ...] = ()
    watch_processes: tuple[str, ...] = ()

    @property
    def db_path(self) -> Path:
        return Path(self.data_dir) / "moni.db"

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "Settings":
        g = env.get
        s = cls(
            role=g("MONI_ROLE", "agent"),
            host_proc=g("HOST_PROC", "/proc"),
            host_sys=g("HOST_SYS", "/sys"),
            host_etc=g("HOST_ETC", "/etc"),
            host_root=g("HOST_ROOT", "/"),
            docker_api_base=g("DOCKER_API_BASE", "off" if _WINDOWS else "unix:///var/run/docker.sock"),
            docker_stats_timeout=_float(env, "DOCKER_STATS_TIMEOUT", "2.5"),
            docker_inspect_timeout=_float(env, "DOCKER_INSPECT_TIMEOUT", "1.0"),
            max_docker_workers=_int(env, "MAX_DOCKER_WORKERS", "8"),
            collect_interval_seconds=_int(env, "MONI_COLLECT_INTERVAL", "15"),
            buffer_seconds=_int(env, "MONI_BUFFER_SECONDS", "7200"),
            data_dir=g("MONI_DATA_DIR", _default_data_dir(env)),
            tls=g("MONI_TLS", "on"),
            port=_int(env, "MONI_PORT", "9810"),
            rate_limit_per_minute=_int(env, "MONI_RATE_LIMIT_PER_MINUTE", "120"),
            cors_origins=tuple(o.strip() for o in g("API_CORS_ORIGINS", "").split(",") if o.strip()),
            secret_key=g("MONI_SECRET_KEY", ""),
            poll_timeout_seconds=_float(env, "MONI_POLL_TIMEOUT", "10"),
            retention_raw_hours=_int(env, "MONI_RETENTION_RAW_HOURS", "48"),
            retention_minute_days=_int(env, "MONI_RETENTION_MINUTE_DAYS", "30"),
            retention_hour_days=_int(env, "MONI_RETENTION_HOUR_DAYS", "365"),
            bind_host=g("MONI_BIND_HOST", "0.0.0.0"),
            trust_local_proxy=_flag(g("MONI_TRUST_LOCAL_PROXY", ""), "MONI_TRUST_LOCAL_PROXY"),
            allow_private_targets=_flag(g("MONI_ALLOW_PRIVATE_TARGETS", "1"), "MONI_ALLOW_PRIVATE_TARGETS"),
            session_idle_minutes=_int(env, "MONI_SESSION_IDLE_MINUTES", "60"),
            session_max_hours=_int(env, "MONI_SESSION_MAX_HOURS", "12"),
            public_url=_public_url(g("MONI_PUBLIC_URL", "")),
            trusted_proxies=_proxies(g("MONI_TRUSTED_PROXIES", "")),
            https_port=_int(env, "MONI_HTTPS_PORT", "8443"),
            api_docs=_flag(g("MONI_API_DOCS", ""), "MONI_API_DOCS"),
            manager_hostnames=_manager_hostnames(g("MONI_MANAGER_HOSTNAMES", ""), g("HOST_ETC", "/etc")),
            enroll_url=_public_url(g("MONI_ENROLL_URL", ""), "MONI_ENROLL_URL"),
            enroll_token=_enroll_token(g("MONI_ENROLL_TOKEN", "").strip()),
            enroll_ca=_enroll_ca(g("MONI_ENROLL_CA", "").strip()),
            push_url=_public_url(g("MONI_PUSH_URL", ""), "MONI_PUSH_URL"),
            push_token=_push_token(g("MONI_PUSH_TOKEN", "").strip()),
            push_ca=_enroll_ca(g("MONI_PUSH_CA", "").strip(), "MONI_PUSH_CA"),
            auto_update=_flag(g("MONI_AUTO_UPDATE", ""), "MONI_AUTO_UPDATE"),
            logs=_flag(g("MONI_LOGS", ""), "MONI_LOGS"),
            checks_dir=g("MONI_CHECKS_DIR", "").strip() or _default_checks_dir(env),
            checks_interval_seconds=_int(env, "MONI_CHECKS_INTERVAL", "60"),
            checks_timeout_seconds=_int(env, "MONI_CHECKS_TIMEOUT", "10"),
            watch_services=_names(g("MONI_WATCH_SERVICES", ""), "MONI_WATCH_SERVICES"),
            watch_processes=_names(g("MONI_WATCH_PROCESSES", ""), "MONI_WATCH_PROCESSES"),
        )
        if s.role not in ("agent", "manager"):
            raise ValueError(f"MONI_ROLE must be agent or manager, not {s.role!r}")
        _check_host(s.bind_host)
        if s.tls not in ("on", "off"):
            raise ValueError("MONI_TLS must be on or off")
        if s.tls == "on" and s.trusted_proxies:
            log.warning("MONI_TRUSTED_PROXIES is ignored with MONI_TLS=on")
        if s.role == "manager" and s.tls == "off" and not s.trusted_proxies:
            log.warning("MONI_TLS=off without MONI_TRUSTED_PROXIES: Moni only sees the proxy's address, all clients share "
                        "one IP. An attacker can then lock sign-in for everyone. Enter the proxy's address")
        if s.collect_interval_seconds < 1:
            raise ValueError("MONI_COLLECT_INTERVAL must be >= 1")
        if s.buffer_seconds < s.collect_interval_seconds:
            raise ValueError("MONI_BUFFER_SECONDS must be >= MONI_COLLECT_INTERVAL")
        if not 1 <= s.port <= 65535:
            raise ValueError("MONI_PORT must be between 1 and 65535")
        if not 1 <= s.https_port <= 65535:
            raise ValueError("MONI_HTTPS_PORT must be between 1 and 65535")
        for name, v in [("MONI_RATE_LIMIT_PER_MINUTE", s.rate_limit_per_minute), ("MAX_DOCKER_WORKERS", s.max_docker_workers),
                        ("MONI_RETENTION_RAW_HOURS", s.retention_raw_hours),
                        ("MONI_RETENTION_MINUTE_DAYS", s.retention_minute_days),
                        ("MONI_RETENTION_HOUR_DAYS", s.retention_hour_days),
                        ("MONI_SESSION_IDLE_MINUTES", s.session_idle_minutes), ("MONI_SESSION_MAX_HOURS", s.session_max_hours)]:
            if v < 1:
                raise ValueError(f"{name} must be >= 1")
        for name, v in [("DOCKER_STATS_TIMEOUT", s.docker_stats_timeout), ("DOCKER_INSPECT_TIMEOUT", s.docker_inspect_timeout),
                        ("MONI_POLL_TIMEOUT", s.poll_timeout_seconds)]:
            if not (math.isfinite(v) and v > 0):  # nan/inf
                raise ValueError(f"{name} must be > 0")
        if not 10 <= s.checks_interval_seconds <= 3600:
            raise ValueError("MONI_CHECKS_INTERVAL must be between 10 and 3600")
        if not 1 <= s.checks_timeout_seconds <= min(300, s.checks_interval_seconds):
            raise ValueError("MONI_CHECKS_TIMEOUT must be between 1 and 300 and not above MONI_CHECKS_INTERVAL")
        if s.checks_dir and not (ntpath if _WINDOWS else posixpath).isabs(s.checks_dir):
            raise ValueError("MONI_CHECKS_DIR must be an absolute path")
        if bool(s.enroll_url) != bool(s.enroll_token):
            raise ValueError("MONI_ENROLL_URL and MONI_ENROLL_TOKEN must be set together")
        if bool(s.push_url) != bool(s.push_token):
            raise ValueError("MONI_PUSH_URL and MONI_PUSH_TOKEN must be set together")
        if s.role == "manager" and not s.secret_key:
            raise ValueError("MONI_SECRET_KEY missing – generate with: python -m moni.cli secret generate")
        return s
