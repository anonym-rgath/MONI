# Service checks

Besides what the agents measure on their hosts, the manager checks services from the outside: a website, a port, a
host or a DNS name. A check fails when the service does not answer as expected, even while the server behind it runs
fine. Admins manage checks in the interface (**Checks**) or through the API (`/api/v1/checks`, see
[API](api.md#service-checks)); viewers see them.

## Kinds

| Kind | Target | Succeeds when | Options |
|---|---|---|---|
| `http` | URL with `http://` or `https://` | the response arrives in time with an expected status and, if set, contains the keyword | `expected_status` (default `200-399`, ranges and lists such as `200,204`), `keyword` (searched in the first MiB of the body), `verify_tls` (default on), `follow_redirects` (default on, at most 5) |
| `tcp` | `host:port`, IPv6 as `[address]:port` | the connection opens (with `tls`: the TLS handshake succeeds) | `tls` (default off), `verify_tls` (default on) |
| `ping` | host name or IP address | at least one of three ICMP echo requests is answered | none |
| `dns` | name to resolve | the DNS server answers with at least one record of the type and, if set, the expected value | `record_type` (`A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS`; default `A`), `server` (IP address; default the first `nameserver` of the manager host), `expected` (compared without case and trailing dot; MX by host name) |

For `https://` URLs and `tcp` with `tls` the manager also reads the expiry of the certificate, even with
`verify_tls` off. With redirects it is the certificate of the configured address, not of the redirect target. TLS
checks require TLS 1.2 or newer; an older server fails with "TLS handshake failed".

Every check has an **interval** (30 to 3600 seconds, default 60) and a **timeout** (1 to 60 seconds, default 10,
shorter than the interval). The response time covers the whole exchange: for HTTP from the connection to the end of
the response including redirects, for TCP the connection and handshake, for ping the mean of the answered requests,
for DNS the query. At most 200 checks per manager.

A check is **shown and alerted on a server**: by default the manager's own server, optionally any other one (for
example the host that serves the website). Its alerts then belong to that server and follow that server's muting.
The check itself always runs on the manager, whatever the state of that server.

## Alerts

The manager offers three metrics per check, with the labels `check` (name) and `kind`:

| Metric | Meaning |
|---|---|
| `moni_check_up` | 1 if the last run succeeded, otherwise 0 |
| `moni_check_response_seconds` | response time of the last successful run in seconds |
| `moni_check_cert_days_left` | days until the certificate of the target expires (`https://` and `tcp` with TLS) |

Three default rules use them ([Alerts](alerts.md#default-rules)): **Check failed** (critical after 60 seconds, so
one failed run alone does not alert with the default interval), **Check slow** (above 2 / 5 seconds for 5 minutes)
and **Check certificate expiring** (under 21 / 7 days). A disabled or deleted check drops out silently; an open alert
is resolved without a message. Changing the target, kind, options or timeout clears the last result and runs the
check again within a few seconds.

## History and availability

Every run stores up, response time and certificate expiry in the time series of the manager's own server (label
`check_id`), with the usual retention ([Installation](installation.md#variables)). The list shows the share of
successful runs over 24 hours and 30 days; `GET /api/v1/checks/{id}/history` returns the points.

## Network and permissions

- Every connection goes through the same guard as webhooks and agents: link-local addresses and cloud metadata are
  always blocked, private networks only with `MONI_ALLOW_PRIVATE_TARGETS=0`. A blocked target fails with
  "Target blocked". The system resolver of the manager host (Docker: its embedded DNS) is always allowed; a DNS
  server entered in a check is a target like any other.
- **Ping** uses unprivileged ICMP sockets, so the container needs no capability. Linux allows them for the groups in
  `net.ipv4.ping_group_range`; Docker 20.10 and newer opens that range in every container. If ping is not permitted,
  the check fails with "Ping not permitted on the manager host (net.ipv4.ping_group_range)"; set the sysctl for the
  manager container (`sysctls: net.ipv4.ping_group_range: "0 2147483647"`) or use a `tcp` check instead.
- No proxy from the environment, no custom headers and no credentials in URLs (the API rejects them). Error texts
  are fixed sentences ("Timeout", "Connection refused", "Unexpected status 503", "Keyword not found"); response
  contents never reach the API, the log or a notification.
- The audit log records `check.created`, `check.updated` and `check.deleted`; the target appears only as hidden,
  since a URL can carry a token in its query ([Operations](operations.md#audit-log)).
