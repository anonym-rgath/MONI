"""Network probes for service checks: HTTP(S), TCP (optionally TLS), ping and DNS. No DB access.

Every probe returns a Result with a fixed English error text: never response contents, header values or URLs, since
the text ends up in the API, notifications and the log. Every outgoing connection goes through netguard.
"""
import http.client
import ipaddress
import os
import secrets
import socket
import ssl
import struct
import time
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

from cryptography import x509

from .. import __version__, netguard

_MAX_BODY = 1024 * 1024  # the keyword is searched in the first MiB
_MAX_REDIRECTS = 5
_PINGS = 3
_REDIRECTS = (301, 302, 303, 307, 308)


@dataclass(frozen=True)
class Result:
    ok: bool
    seconds: float | None  # response time; None if nothing answered
    error: str | None = None
    cert_not_after: int | None = None  # Unix seconds, for TLS targets


class ProbeError(Exception):
    """Carries a fixed text for Result.error."""


def error_text(e: BaseException) -> str:
    """Maps exceptions to fixed texts (order matters: the ssl and netguard errors are OSErrors too)."""
    if isinstance(e, ProbeError):
        return str(e)
    if isinstance(e, netguard.Blocked):
        return "Target blocked"
    if isinstance(e, socket.gaierror):
        return "Name not resolved"
    if isinstance(e, ssl.SSLCertVerificationError):
        return "TLS certificate invalid"
    if isinstance(e, ssl.SSLError):
        return "TLS handshake failed"
    if isinstance(e, (TimeoutError, socket.timeout)):
        return "Timeout"
    if isinstance(e, ConnectionRefusedError):
        return "Connection refused"
    if isinstance(e, http.client.HTTPException):
        return "Invalid HTTP response"
    return "Unreachable"


def _tls_context(verify: bool) -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    if not verify:  # still reads the certificate for its expiry date
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _not_after(sock) -> int | None:
    try:
        der = sock.getpeercert(binary_form=True)
        return int(x509.load_der_x509_certificate(der).not_valid_after_utc.timestamp()) if der else None
    except (ValueError, AttributeError):
        return None


def _left(deadline: float) -> float:
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError
    return left


# --- HTTP ---------------------------------------------------------------------------------------------------------

def status_matches(spec: str, status: int) -> bool:
    for part in spec.split(","):
        lo, _, hi = part.strip().partition("-")
        if int(lo) <= status <= int(hi or lo):
            return True
    return False


def _http_conn(url: str, timeout: float, verify: bool) -> tuple[http.client.HTTPConnection, str]:
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ProbeError("Redirect to an unsupported address")
    if u.scheme == "https":
        c = http.client.HTTPSConnection(u.hostname, u.port, timeout=timeout, context=_tls_context(verify))
    else:
        c = http.client.HTTPConnection(u.hostname, u.port, timeout=timeout)
    c._create_connection = netguard.create_connection  # every resolved address is checked (N5)
    return c, (u.path or "/") + (f"?{u.query}" if u.query else "")


def http_probe(url: str, cfg: dict, timeout: float) -> Result:
    start = time.monotonic()
    deadline = start + timeout
    cert = None
    for hop in range(_MAX_REDIRECTS + 1):
        conn, path = _http_conn(url, _left(deadline), cfg.get("verify_tls", True))
        try:
            conn.request("GET", path, headers={"User-Agent": f"moni/{__version__}", "Accept": "*/*",
                                               "Accept-Encoding": "identity", "Connection": "close"})
            if hop == 0 and conn.sock is not None and url.startswith("https:"):
                # the certificate of the configured address, not of a redirect target; read before getresponse(),
                # which drops the socket on "Connection: close" and HTTP/1.0 responses
                cert = _not_after(conn.sock)
            resp = conn.getresponse()
            loc = resp.getheader("Location")
            if cfg.get("follow_redirects", True) and resp.status in _REDIRECTS and loc:
                url = urljoin(url, loc)
                continue
            body = b""
            if cfg.get("keyword"):
                while len(body) < _MAX_BODY and (chunk := resp.read1(65536)):
                    body += chunk
                    _left(deadline)
        finally:
            conn.close()
        seconds = round(time.monotonic() - start, 4)
        if not status_matches(cfg.get("expected_status", "200-399"), resp.status):
            return Result(False, seconds, f"Unexpected status {resp.status}", cert)
        if cfg.get("keyword") and cfg["keyword"].encode() not in body:
            return Result(False, seconds, "Keyword not found", cert)
        return Result(True, seconds, None, cert)
    raise ProbeError("Too many redirects")


# --- TCP ----------------------------------------------------------------------------------------------------------

def split_host_port(target: str) -> tuple[str, int]:
    """host:port or [IPv6]:port; ValueError if the form or the port is wrong."""
    u = urlsplit("//" + target)
    if not u.hostname or u.port is None or u.path or u.query or u.fragment or u.username is not None:
        raise ValueError
    return u.hostname, u.port


def tcp_probe(target: str, cfg: dict, timeout: float) -> Result:
    host, port = split_host_port(target)
    start = time.monotonic()
    sock = netguard.create_connection((host, port), timeout)
    try:
        cert = None
        if cfg.get("tls"):
            sock = _tls_context(cfg.get("verify_tls", True)).wrap_socket(sock, server_hostname=host)
            cert = _not_after(sock)
        return Result(True, round(time.monotonic() - start, 4), None, cert)
    finally:
        sock.close()


# --- Ping ---------------------------------------------------------------------------------------------------------

def _checksum(data: bytes) -> int:
    if len(data) % 2:
        data += b"\0"
    s = sum(struct.unpack(f"!{len(data) // 2}H", data))
    s = (s >> 16) + (s & 0xFFFF)
    s += s >> 16
    return ~s & 0xFFFF


def _resolve(host: str, kind=socket.SOCK_DGRAM) -> tuple[int, str]:
    for fam, *_, sa in socket.getaddrinfo(host, None, type=kind):
        if fam in (socket.AF_INET, socket.AF_INET6):
            netguard.check(sa[0])
            return fam, sa[0]
    raise ProbeError("Name not resolved")


def ping_probe(target: str, cfg: dict, timeout: float) -> Result:
    """Unprivileged ICMP echo (SOCK_DGRAM): needs no capability, only net.ipv4.ping_group_range (Docker allows it)."""
    fam, addr = _resolve(target)
    v6 = fam == socket.AF_INET6
    try:
        sock = socket.socket(fam, socket.SOCK_DGRAM, socket.IPPROTO_ICMPV6 if v6 else socket.IPPROTO_ICMP)
    except PermissionError:
        raise ProbeError("Ping not permitted on the manager host (net.ipv4.ping_group_range)") from None
    request, reply = (128, 129) if v6 else (8, 0)
    times = []
    try:
        per = timeout / _PINGS
        for seq in range(1, _PINGS + 1):
            payload = secrets.token_bytes(16)
            hdr = struct.pack("!BBHHH", request, 0, 0, 0, seq)  # the kernel sets the ID on ping sockets
            pkt = struct.pack("!BBHHH", request, 0, _checksum(hdr + payload), 0, seq) + payload
            sent = time.monotonic()
            sock.sendto(pkt, (addr, 0))
            deadline = sent + per
            while (left := deadline - time.monotonic()) > 0:
                sock.settimeout(left)
                try:
                    data, _ = sock.recvfrom(2048)
                except (TimeoutError, socket.timeout):
                    break
                if len(data) >= 8 and data[0] == reply and struct.unpack("!H", data[6:8])[0] == seq \
                        and data[8:] == payload:
                    times.append(time.monotonic() - sent)
                    break
    finally:
        sock.close()
    if not times:
        return Result(False, None, "No reply")
    return Result(True, round(sum(times) / len(times), 4))


# --- DNS ----------------------------------------------------------------------------------------------------------

RECORD_TYPES = {"A": 1, "NS": 2, "CNAME": 5, "MX": 15, "TXT": 16, "AAAA": 28}
_RCODES = {1: "format error", 2: "server failure", 4: "not implemented", 5: "refused"}


def system_resolver(path: str = "/etc/resolv.conf") -> str:
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                parts = line.split()
                if len(parts) >= 2 and parts[0] == "nameserver":
                    ipaddress.ip_address(parts[1].split("%", 1)[0])
                    return parts[1]
    except (OSError, ValueError):
        pass
    raise ProbeError("No DNS server configured on the manager host")


def _query(name: str, qtype: int) -> tuple[int, bytes]:
    qid = int.from_bytes(os.urandom(2), "big")
    q = b"".join(bytes([len(p)]) + p.encode("idna") for p in name.rstrip(".").split(".")) + b"\0"
    return qid, struct.pack("!HHHHHH", qid, 0x0100, 1, 0, 0, 0) + q + struct.pack("!HH", qtype, 1)


def _name(msg: bytes, i: int) -> tuple[str, int]:
    """Reads a (compressed) domain name; returns the name and the offset after it."""
    labels, end, jumps = [], None, 0
    while True:
        n = msg[i]
        if n & 0xC0 == 0xC0:
            if jumps > 20:
                raise ValueError
            end, i, jumps = end or i + 2, ((n & 0x3F) << 8) | msg[i + 1], jumps + 1
            continue
        i += 1
        if n == 0:
            return ".".join(labels), end or i
        labels.append(msg[i:i + n].decode("ascii", "replace"))
        i += n


def parse_answer(msg: bytes, qid: int, qtype: int) -> tuple[int, list[str], bool]:
    """Returns rcode, the values of the matching records and the truncated flag."""
    rid, flags, qd, an, _, _ = struct.unpack("!HHHHHH", msg[:12])
    if rid != qid or not flags & 0x8000:
        raise ValueError
    i = 12
    for _ in range(qd):
        i = _name(msg, i)[1] + 4
    out = []
    for _ in range(an):
        i = _name(msg, i)[1]
        rtype, _, _, rdlen = struct.unpack("!HHIH", msg[i:i + 10])
        i += 10
        rd = msg[i:i + rdlen]
        if rtype == qtype:
            if rtype == 1:
                out.append(socket.inet_ntop(socket.AF_INET, rd))
            elif rtype == 28:
                out.append(socket.inet_ntop(socket.AF_INET6, rd))
            elif rtype in (2, 5):
                out.append(_name(msg, i)[0])
            elif rtype == 15:
                out.append(_name(msg, i + 2)[0])
            elif rtype == 16:
                parts, j = [], 0
                while j < len(rd):
                    parts.append(rd[j + 1:j + 1 + rd[j]].decode("utf-8", "replace"))
                    j += 1 + rd[j]
                out.append("".join(parts))
        i += rdlen
    return flags & 0x000F, out, bool(flags & 0x0200)


def _exchange(server: str, query: bytes, qid: int, qtype: int, deadline: float) -> tuple[int, list[str]]:
    fam = socket.AF_INET6 if ":" in server else socket.AF_INET
    with socket.socket(fam, socket.SOCK_DGRAM) as s:
        s.settimeout(_left(deadline))
        s.sendto(query, (server, 53))
        while True:
            s.settimeout(_left(deadline))
            msg, _ = s.recvfrom(4096)
            try:
                rcode, values, truncated = parse_answer(msg, qid, qtype)
                break
            except (ValueError, IndexError, struct.error):
                continue  # not our answer or broken: keep waiting until the deadline
    if truncated:  # too large for UDP: ask again over TCP
        with socket.create_connection((server, 53), _left(deadline)) as s:
            s.sendall(struct.pack("!H", len(query)) + query)
            buf = b""
            while len(buf) < 2 or len(buf) < 2 + struct.unpack("!H", buf[:2])[0]:
                s.settimeout(_left(deadline))
                chunk = s.recv(65536)
                if not chunk:
                    raise ProbeError("Invalid DNS response")
                buf += chunk
        try:
            rcode, values, _ = parse_answer(buf[2:], qid, qtype)
        except (ValueError, IndexError, struct.error):
            raise ProbeError("Invalid DNS response") from None
    return rcode, values


def _norm(v: str) -> str:
    return v.strip().rstrip(".").lower()


def dns_probe(name: str, cfg: dict, timeout: float) -> Result:
    qtype = RECORD_TYPES[cfg.get("record_type", "A")]
    server = cfg.get("server")
    if server:
        netguard.check(server)  # the system resolver is the host's own setting, a server entered here is a target
    else:
        server = system_resolver()
    start = time.monotonic()
    qid, query = _query(name, qtype)
    rcode, values = _exchange(server, query, qid, qtype, start + timeout)
    seconds = round(time.monotonic() - start, 4)
    if rcode == 3:
        return Result(False, seconds, "Name does not exist")
    if rcode:
        return Result(False, seconds, f"DNS server error ({_RCODES.get(rcode, rcode)})")
    if not values:
        return Result(False, seconds, "No records of this type")
    expected = cfg.get("expected")
    if expected and _norm(expected) not in {_norm(v) for v in values}:
        return Result(False, seconds, "Expected value not found")
    return Result(True, seconds)


PROBES = {"http": http_probe, "tcp": tcp_probe, "ping": ping_probe, "dns": dns_probe}


def run(kind: str, target: str, cfg: dict, timeout: float) -> Result:
    """Never raises: every failure becomes a failed Result with a fixed text."""
    try:
        return PROBES[kind](target, cfg, timeout)
    except Exception as e:
        return Result(False, None, error_text(e))
