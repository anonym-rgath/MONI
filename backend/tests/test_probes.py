import datetime as dt
import socket
import ssl
import struct
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from moni import netguard
from moni.manager import probes


def _http(routes: dict):
    """routes: path -> (status, headers, body)."""
    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            status, headers, body = routes.get(self.path, (404, {}, b"no"))
            self.send_response(status)
            for k, v in headers.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass
    httpd = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_port}"


@pytest.fixture
def web():
    httpd, base = _http({"/": (200, {}, b"hello moni"), "/down": (503, {}, b"down"),
                         "/moved": (302, {"Location": "/"}, b""), "/loop": (302, {"Location": "/loop"}, b"")})
    yield base
    httpd.shutdown()


def test_http_ok_with_keyword(web):
    r = probes.run("http", web + "/", {"keyword": "moni"}, 5)
    assert r.ok and r.error is None and r.seconds is not None and r.cert_not_after is None


def test_http_keyword_missing(web):
    r = probes.run("http", web + "/", {"keyword": "absent"}, 5)
    assert not r.ok and r.error == "Keyword not found"


def test_http_status_and_expected_status(web):
    assert probes.run("http", web + "/down", {}, 5).error == "Unexpected status 503"
    assert probes.run("http", web + "/down", {"expected_status": "200,503"}, 5).ok


def test_http_redirects(web):
    assert probes.run("http", web + "/moved", {}, 5).ok
    assert probes.run("http", web + "/moved", {"follow_redirects": False, "expected_status": "200"}, 5).error == \
        "Unexpected status 302"
    assert probes.run("http", web + "/loop", {}, 5).error == "Too many redirects"


def test_http_refused_and_unresolvable():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    assert probes.run("http", f"http://127.0.0.1:{port}/", {}, 2).error == "Connection refused"
    assert probes.run("http", "http://does-not-exist.invalid/", {}, 2).error == "Name not resolved"


def test_netguard_applies(web, monkeypatch):
    monkeypatch.setattr(netguard, "allow_private", False)
    assert probes.run("http", web + "/", {}, 2).error == "Target blocked"
    assert probes.run("tcp", web.removeprefix("http://"), {}, 2).error == "Target blocked"
    assert probes.run("ping", "127.0.0.1", {}, 2).error == "Target blocked"
    assert probes.run("dns", "example.org", {"server": "127.0.0.1"}, 2).error == "Target blocked"


def test_tcp_open_port(web):
    r = probes.run("tcp", web.removeprefix("http://"), {}, 2)
    assert r.ok and r.cert_not_after is None


@pytest.fixture
def tls_server(tmp_path):
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    until = dt.datetime(2040, 1, 1, tzinfo=dt.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(1).not_valid_before(dt.datetime(2020, 1, 1, tzinfo=dt.timezone.utc)).not_valid_after(until)
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]), False)
            .sign(key, hashes.SHA256()))
    (tmp_path / "c.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (tmp_path / "k.pem").write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                       serialization.NoEncryption()))
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(tmp_path / "c.pem", tmp_path / "k.pem")
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen()

    def serve():
        while True:
            try:
                c, _ = srv.accept()
            except OSError:
                return
            try:
                s = ctx.wrap_socket(c, server_side=True)
                s.settimeout(2)
                if s.recv(4096).startswith(b"GET"):  # HTTPS: an HTTP/1.0 answer, which closes the connection
                    s.sendall(b"HTTP/1.0 200 OK\r\nConnection: close\r\n\r\nok")
                s.close()
            except (ssl.SSLError, OSError):
                c.close()
    threading.Thread(target=serve, daemon=True).start()
    yield srv.getsockname()[1], int(until.timestamp())
    srv.close()


def test_tcp_tls_reads_expiry_and_verifies(tls_server):
    port, until = tls_server
    r = probes.run("tcp", f"localhost:{port}", {"tls": True, "verify_tls": False}, 3)
    assert r.ok and r.cert_not_after == until
    assert probes.run("tcp", f"localhost:{port}", {"tls": True}, 3).error == "TLS certificate invalid"


def test_https_reads_expiry_with_closing_response(tls_server):
    port, until = tls_server
    r = probes.run("http", f"https://localhost:{port}/", {"verify_tls": False}, 3)
    assert r.ok and r.cert_not_after == until


def test_split_host_port():
    assert probes.split_host_port("[::1]:53") == ("::1", 53)
    for bad in ("host", "host:0x", "a@b:1", "h:1/x"):
        with pytest.raises(ValueError):
            probes.split_host_port(bad)


def test_ping_without_permission_is_explained(monkeypatch):
    def deny(*a, **k):
        raise PermissionError
    monkeypatch.setattr(probes.socket, "socket", deny)
    assert probes.run("ping", "127.0.0.1", {}, 1).error.startswith("Ping not permitted")


def test_ping_localhost_when_allowed():
    try:
        socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_ICMP).close()
    except PermissionError:
        pytest.skip("ICMP datagram sockets not allowed here")
    r = probes.run("ping", "127.0.0.1", {}, 3)
    assert r.ok and r.seconds is not None


def _answer(query: bytes, records: list[tuple[int, bytes]], rcode=0, tc=False) -> bytes:
    qid = query[:2]
    end = query.index(b"\0", 12) + 5
    flags = 0x8180 | rcode | (0x0200 if tc else 0)
    out = qid + struct.pack("!HHHHH", flags, 1, len(records), 0, 0) + query[12:end]
    for rtype, rdata in records:
        out += b"\xc0\x0c" + struct.pack("!HHIH", rtype, 1, 60, len(rdata)) + rdata
    return out


@pytest.fixture
def dns_server():
    """UDP and TCP DNS on 127.0.0.1 with a free port; the probe is pointed at it through _exchange's port."""
    answers = {}
    for _ in range(50):  # a free UDP port can still be taken for TCP: try again with another one
        udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        udp.bind(("127.0.0.1", 0))
        port = udp.getsockname()[1]
        tcp = socket.socket()
        try:
            tcp.bind(("127.0.0.1", port))
            break
        except OSError:
            udp.close()
            tcp.close()
    else:
        pytest.fail("No port free for both UDP and TCP")
    tcp.listen()

    def serve_udp():
        while True:
            try:
                q, addr = udp.recvfrom(512)
            except OSError:
                return
            udp.sendto(answers["udp"](q), addr)

    def serve_tcp():
        while True:
            try:
                c, _ = tcp.accept()
            except OSError:
                return
            n = struct.unpack("!H", c.recv(2))[0]
            q = c.recv(n)
            a = answers["tcp"](q)
            c.sendall(struct.pack("!H", len(a)) + a)
            c.close()
    threading.Thread(target=serve_udp, daemon=True).start()
    threading.Thread(target=serve_tcp, daemon=True).start()
    yield port, answers
    udp.close()
    tcp.close()


@pytest.fixture
def dns(dns_server, monkeypatch):
    port, answers = dns_server
    real_sendto, real_conn = socket.socket.sendto, socket.create_connection

    class S(socket.socket):
        def sendto(self, data, addr):
            return real_sendto(self, data, (addr[0], port) if addr[1] == 53 else addr)
    monkeypatch.setattr(probes.socket, "socket", S)
    monkeypatch.setattr(probes.socket, "create_connection",
                        lambda a, t: real_conn((a[0], port) if a[1] == 53 else a, t))
    return answers


def test_dns_a_record_and_expected(dns):
    dns["udp"] = lambda q: _answer(q, [(1, socket.inet_aton("192.0.2.7"))])
    assert probes.run("dns", "example.org", {"server": "127.0.0.1"}, 2).ok
    assert probes.run("dns", "example.org", {"server": "127.0.0.1", "expected": "192.0.2.7"}, 2).ok
    assert probes.run("dns", "example.org", {"server": "127.0.0.1", "expected": "192.0.2.8"}, 2).error == \
        "Expected value not found"


def test_dns_nxdomain_and_empty(dns):
    dns["udp"] = lambda q: _answer(q, [], rcode=3)
    assert probes.run("dns", "example.org", {"server": "127.0.0.1"}, 2).error == "Name does not exist"
    dns["udp"] = lambda q: _answer(q, [])
    assert probes.run("dns", "example.org", {"server": "127.0.0.1"}, 2).error == "No records of this type"
    dns["udp"] = lambda q: _answer(q, [], rcode=2)
    assert probes.run("dns", "example.org", {"server": "127.0.0.1"}, 2).error == "DNS server error (server failure)"


def test_dns_mx_and_txt_and_truncation(dns):
    mx = struct.pack("!H", 10) + b"\x04mail\xc0\x0c"
    dns["udp"] = lambda q: _answer(q, [(15, mx)])
    assert probes.run("dns", "example.org", {"server": "127.0.0.1", "record_type": "MX",
                                             "expected": "mail.example.org."}, 2).ok
    dns["udp"] = lambda q: _answer(q, [], tc=True)
    dns["tcp"] = lambda q: _answer(q, [(16, b"\x05hello\x04moni")])
    assert probes.run("dns", "example.org", {"server": "127.0.0.1", "record_type": "TXT",
                                             "expected": "hellomoni"}, 2).ok


def test_dns_timeout(dns):
    dns["udp"] = lambda q: b"garbage-not-a-dns-answer"
    assert probes.run("dns", "example.org", {"server": "127.0.0.1"}, 1).error == "Timeout"


def test_system_resolver(tmp_path):
    p = tmp_path / "resolv.conf"
    p.write_text("# x\nsearch example.org\nnameserver 192.0.2.53\n")
    assert probes.system_resolver(str(p)) == "192.0.2.53"
    p.write_text("search example.org\n")
    with pytest.raises(probes.ProbeError):
        probes.system_resolver(str(p))


def test_errors_never_carry_details():
    class Weird(Exception):
        pass
    assert probes.error_text(Weird("https://secret@example.org")) == "Unreachable"
