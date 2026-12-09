"""Targets of the manager's outgoing connections (agents, webhooks, OIDC, SMTP), checked when connecting (N5).

Every resolved address is checked right before connect, so a host name that points to a blocked address
does not get through either. Link-local and cloud metadata are always blocked; private networks only if
MONI_ALLOW_PRIVATE_TARGETS=0 (agents often run in home networks, so allowed by default).
"""
import http.client
import ipaddress
import logging
import socket
import urllib.request

log = logging.getLogger("moni.netguard")

_ALWAYS = tuple(ipaddress.ip_network(n) for n in ("169.254.0.0/16", "fe80::/10", "fd00:ec2::254/128"))
allow_private = True  # create_app sets the value from MONI_ALLOW_PRIVATE_TARGETS


class Blocked(OSError):
    """Target blocked; as an OSError it ends up in the existing "unreachable" branches."""


def check(addr: str) -> None:
    ip = ipaddress.ip_address(addr.split("%", 1)[0])  # IPv6 zone ID
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if any(ip in n for n in _ALWAYS) or (not allow_private and not ip.is_global):
        log.warning("Outgoing connection to %s blocked (MONI_ALLOW_PRIVATE_TARGETS, link-local/metadata)", ip)
        raise Blocked("Target blocked")


def create_connection(address, timeout, source_address=None):
    """Like socket.create_connection, but only to allowed addresses."""
    err: OSError = OSError("no address")
    for *_, sa in socket.getaddrinfo(address[0], address[1], type=socket.SOCK_STREAM):
        try:
            check(sa[0])
            return socket.create_connection(sa[:2], timeout, source_address)
        except OSError as e:
            err = e
    raise err


class _HTTPConnection(http.client.HTTPConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = create_connection


class _HTTPSConnection(http.client.HTTPSConnection):  # TLS with server_hostname=self.host as before
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = create_connection


class HTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_HTTPConnection, req)


class HTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_HTTPSConnection, req, context=self._context)
