"""Throttling of failed sign-ins per IP (D8), in memory only."""
import ipaddress
import threading

from fastapi import Request

from .deps import client_ip

MAX_IPS = 10_000


class LoginThrottle:
    def __init__(self, max_failures: int = 20, window: int = 900):
        self._max = max_failures
        self._window = window
        self._hits: dict[str, list[int]] = {}  # IP -> times of failed attempts; order = last failed attempt
        self._lock = threading.Lock()

    def _recent(self, hits: list[int], now: int) -> list[int]:
        return [t for t in hits if now - t < self._window]

    def retry_after(self, ip: str, now: int) -> int | None:
        with self._lock:
            hits = self._recent(self._hits.get(ip, []), now)
        if len(hits) < self._max:
            return None
        return max(1, hits[-self._max] + self._window - now)  # until the oldest counting failed attempt expires

    def fail(self, ip: str, now: int) -> None:
        with self._lock:
            hits = [*self._recent(self._hits.pop(ip, []), now), now][-self._max:]  # never counts more
            # first expired entries (they are at the front), then drop the oldest
            while self._hits and now - self._hits[next(iter(self._hits))][-1] >= self._window:
                del self._hits[next(iter(self._hits))]
            while len(self._hits) >= MAX_IPS:
                del self._hits[next(iter(self._hits))]
            self._hits[ip] = hits


def throttle_key(request: Request) -> str:
    """IP for throttling; IPv6 shortened to the /64 prefix (P3-R2), otherwise an attacker simply changes the address."""
    ip = client_ip(request) or ""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if a.version == 4:
        return ip
    if a.ipv4_mapped:
        return str(a.ipv4_mapped)
    return f"{ipaddress.IPv6Address(int(a) >> 64 << 64)}/64"
