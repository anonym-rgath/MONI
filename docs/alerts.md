# Alerts

The manager evaluates alert rules against the collected metrics and notifies through channels (webhook, email, push services).
Admins manage rules, channels and settings in the interface (**Alerts**) or through the API (`/api/v1/alert-rules`,
`/api/v1/alert-channels`, `/api/v1/alert-settings`). There are no environment variables for this.

## Rules

A rule consists of:

- **metric** and **comparison** (`>`, `>=`, `<`, `<=`),
- thresholds for **warning** and **critical** (at least one; the warning threshold comes before the critical one),
- **duration** (`for_seconds`, 0 to 86400): the value must violate the threshold this long before the rule fires,
- function `value` (current value) or `increase` (increase in a window of 60 to 86400 seconds),
- optionally labels to split by (e.g. per file system or container) and either one server or a
  [tag](#tags-and-dependencies) (`server_tag`; otherwise all servers),
- optionally **report once when it disappears** (`notify_missing`): if a label set that was there before (a container,
  a file system) is gone for the rule's duration, the manager sends one message "no longer reported" and forgets it.
  Without this option a vanished label set ends silently; an open alert is resolved with the reason `entfallen`.
  Nothing is reported while the data is not there at all: for container metrics while the Docker API does not
  answer, for other metrics while the agent reports none of them.

### Metrics computed by the manager

Besides the metrics the agents report (see `/metrics` of an agent), rules can use these. They support only the
current value (`func` `value`):

| Metric | Meaning |
|---|---|
| `moni_server_up` | 1 if the manager reaches the agent, otherwise 0 |
| `moni_filesystem_days_until_full` | days until the file system is full, from the trend of the last 14 days (the same forecast as in the interface); only file systems that grow and have at least two days of history; label `mountpoint` |
| `moni_cert_days_left` | days until a certificate expires; label `cert`: `agent` (mTLS certificate of a paired agent), and on the manager's own server `manager_ca`, `manager_client` and, with `MONI_TLS=on`, `manager_https`. Evaluated even while a server is unreachable |
| `moni_alert_delivery_failures` | notifications a channel gave up on in the last 24 hours, per channel (label `channel`), on the manager's own server; deliveries dropped because the channel was disabled do not count |
| `moni_check_up`, `moni_check_response_seconds`, `moni_check_cert_days_left` | result of the [service checks](checks.md#alerts) (labels `check` and `kind`), on the server a check is shown on; evaluated whatever the state of that server |

### Default rules

On the first start the manager creates these rules (warning/critical, duration). They can be changed or disabled.

| Rule | Condition | Duration |
|---|---|---|
| Server unreachable | server unreachable (critical) | immediately |
| CPU usage | > 75 % / 85 % | 5 min |
| Memory usage | > 75 % / 85 % | 5 min |
| File system full | > 75 % / 85 %, per mount point | 5 min |
| Temperature | > 65 °C / 75 °C | 2 min |
| Container stopped | container no longer runs, only if it ran before (critical), per name | 1 min |
| Container unhealthy | health check fails (warning), per name | 2 min |
| Restart loop | at least 3 restarts in 10 min (critical), per name | immediately |
| Network errors (receive/transmit) | at least 10 / 100 errors in 5 min, per interface | immediately |
| Dropped packets (receive/transmit) | at least 100 / 1000 dropped packets in 5 min, per interface | immediately |
| Docker API unreachable | the host's Docker API does not answer (critical) | 1 min |
| Disk full soon | forecast: full in < 14 / 3 days, per mount point | immediately |
| Certificate expiring | < 21 / 7 days left, per certificate | immediately |
| Alert delivery failed | a channel gave up on at least one message in 24 h (warning), per channel | immediately |
| Server restarted | uptime < 15 min (warning); resolves by itself | immediately |
| Check failed | a [service check](checks.md) fails (critical), per check | 1 min |
| Check slow | response time > 2 s / 5 s, per check | 5 min |
| Check certificate expiring | certificate of a check target: < 21 / 7 days left, per check | immediately |
| Inodes running out | > 80 % / 90 % of the inodes used, per mount point | 5 min |
| Disk busy | busy > 90 % of the time (warning), per disk | 10 min |
| Service stopped | a [watched service](installation.md#watching-services-and-processes) is not running (critical) | 1 min |
| Process not running | no process with a watched name (critical) | 1 min |
| Script check failed | a [check script](checks.md#script-checks) ends with warning (1) or critical (2) or gives no result (unknown, critical), per script | immediately |
| Security updates pending | at least one [package update](installation.md#package-updates-and-restart-required) from a security source is not installed (warning) | 1 day |
| Restart required | the host asks for a restart after an update (warning) | 1 day |

**Container stopped** and **File system full** also report a removed container or an unmounted file system once
("no longer reported"). The certificates renew themselves 30 days (manager client certificate: 60 days) before
they expire, so **Certificate expiring** only fires when the renewal keeps failing; the log names the cause.
**Alert delivery failed** goes to all channels, so set up a second channel if you rely on it.

"Unreachable" means: the manager failed to reach the agent several times when polling.

Existing installations get the rules from Disk full soon to Server restarted and the "no longer reported" option on the
two seed rules with migration 0010, the three check rules with migration 0012, the inode, disk, service and process
rules with migration 0015, **Script check failed** with migration 0017, **Security updates pending** and **Restart required** with migration 0018; rules you created yourself stay unchanged.
Installations from before 3.0 keep their German rule names where a rule was renamed or a rule with the English name
already exists (see [Upgrade](upgrade.md)).

## States and reminders

A rule per server (and per label) is **fired** or **resolved**. The manager notifies on both. If the severity changes
(warning to critical), another message follows ("severity changed"). With **report once when it disappears**, a
vanished container or file system gets one message "no longer reported" (severity warning, or the severity of the
open alert it ends). As long as an alert stays open, the manager
reminds after the configured time ("still active"). Set the reminder time in the interface (field "Remind every …
minutes while an alert is open", API `PUT /api/v1/alert-settings` with `remind_minutes`; default 240 minutes, 0 to
10080; 0 turns reminders off). The interface and `GET /api/v1/alerts` or `/api/v1/alerts/history` show open alerts
and the history.

## Flapping

An alert that keeps firing and resolving (a service that crashes and restarts, a value right at the threshold) is
**flapping**. From the third firing of the same alert (rule, server and label set) within an hour, moni sends one
message "flapping (started)" instead of every change. The changes still go to the history, marked `flapping`, and
**Alerts, Open** shows "Flapping for …". Once the alert has neither fired nor resolved for an hour, the flapping ends:
if the alert is open then, moni sends it once as fired; if it is resolved, the message is "flapping (stopped)".
Reminders pause while an alert flaps.

Set the limit next to the reminder (field "Flapping: firings per hour that pause messages", API `PUT
/api/v1/alert-settings` with `flap_firings`): 0 turns the detection off and releases alerts held back as flapping
(an open one is sent once), otherwise 2 to 20; default 3. A rule with a
duration ("for 5 min") already damps short spikes; flapping catches what the duration lets through.

## Acknowledging

An admin can **acknowledge** a firing alert under **Alerts, Open**, optionally with a comment of up to 200 characters
(`POST /api/v1/alerts/ack` with `{"rule_id", "server_id", "key", "comment"}`; `key` comes from `GET /api/v1/alerts`;
undo with `POST /api/v1/alerts/unack` without `comment`). An acknowledged alert stays open and visible with who
acknowledged it and when, but gets no reminders. The acknowledgement ends by itself when the alert resolves or gets
worse (warning to critical); then the manager notifies as usual. Acknowledging sends no message; it is recorded in the
audit log as `alert.acknowledged` and `alert.unacknowledged`.

## Muting and maintenance windows

While a server's alerts are **suppressed**, the manager keeps evaluating them and writes events to the history marked
as muted, but sends nothing. Once the suppression ends, an alert that is still open is notified once. `GET
/api/v1/alerts` shows `muted` and the reason in `suppressed_by`: `muted`, `maintenance` or `dependency`. There are
three reasons:

- **Muted by hand** until a point in time, at most 30 days (server detail, **Mute**, or `PUT
  /api/v1/servers/{id}/mute` with `{"until": "<ISO 8601 time>"}`, unmute with `DELETE`).
- **Recurring maintenance windows** (**Alerts, Maintenance**): on chosen weekdays from a start time (`HH:MM`) for 1 to
  1440 minutes (on the day of a daylight saving change the window still lasts that many real minutes), in a time
  zone of choice (default the browser's), for one server, all servers with a tag, or all
  servers. A window that crosses midnight counts for the weekday it starts on. At most 100 windows.
- **Dependencies:** a server that depends on another one (for example a NAS behind a router) is suppressed while the
  server it depends on, or one further up the chain, is unreachable. Only the alert of the router goes out.

## Tags and dependencies

On the page **Manage servers** (sidebar **Servers, Pair server**), **Edit** gives every server up to 10 **tags**
(letters, digits, `.`, `_`, `-`, up to 32 characters, stored in lower case) and an optional server it **depends on**.
Tags filter the overview and scope rules and maintenance windows. A rule with a tag applies only to servers that carry
it; an alert of such a rule ends silently with the reason `tag removed` when the tag goes away. Dependencies cannot form
a loop. API: `PATCH /api/v1/servers/{id}` with `{"tags": ["prod", "web"], "parent_id": 3}` (each field optional,
`parent_id: null` removes the dependency).

## Channels

Every channel has a name, a kind, a minimum severity (`warning` or `critical`) and can be checked with **Send test
message** (`POST /api/v1/alert-channels/{id}/test`). Kinds: `webhook`, `email` and the [push services](#push-services)
`ntfy`, `telegram`, `discord`, `slack`, `teams`, `pushover` and `gotify`. Secrets (webhook URL, HMAC secret, SMTP
password, tokens, ntfy topic, Pushover user key) are stored encrypted with the master key and never shown again; the
kind cannot be changed later.

### Webhook

moni sends `POST` with `Content-Type: application/json` to the URL (`http` or `https`, without credentials and
fragment; no redirects, no proxy from the environment; total deadline 10 seconds). Use it for n8n and your own
receivers; for chat and push apps the [push services](#push-services) format the message for you. A tip: if a token is part of the URL, the URL is the secret.

**Payload, schema v1:**

```json
{
  "version": 1,
  "event": "firing",
  "severity": "critical",
  "rule": "File system full",
  "server": "web1",
  "labels": {"mountpoint": "/"},
  "value": 91.2,
  "threshold": 85,
  "reason": null,
  "at": "2026-11-12T08:15:00Z",
  "manager": "monitor",
  "text": "[CRITICAL] File system full on web1 (mountpoint=/): 91.2 (threshold 85) – fired"
}
```

`event` is `firing`, `resolved`, `changed`, `reminder`, `missing` (no longer reported), `flapping` (with `reason`
`started` or `stopped`, see [Flapping](#flapping)) or `test`. `severity` is `warning` or `critical`. `value`,
`threshold` and `reason` can be `null`. `text` is a ready-made summary for chat receivers.

**HMAC signature (optional).** If you set an HMAC secret on the channel, moni signs the body and sends two headers:

- `X-Moni-Timestamp`: Unix time in seconds
- `X-Moni-Signature`: `sha256=` and the hex value of HMAC-SHA256 over `"<timestamp>."` plus the unchanged body
  (bytes); the key is the secret

Check the **raw** body, not re-serialized JSON, and reject old timestamps (protection against replay):

```python
import hashlib
import hmac
import time

SECRET = b"<HMAC-SECRET>"
MAX_AGE = 300  # seconds


def verify(raw_body: bytes, timestamp: str, signature: str) -> bool:
    if abs(time.time() - int(timestamp)) > MAX_AGE:
        return False
    expected = "sha256=" + hmac.new(SECRET, timestamp.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
```

### Email (SMTP)

An email channel needs host, port, encryption (`starttls` or `tls`; there is no unencrypted SMTP), sender, 1 to 10
recipients and optionally user name and password. The messages name the cause of an error (authentication,
reachability, rejection, TLS verification) without credentials; use **Send test message** before you rely on it.

### Push services

Push channels send one formatted message per event: a title such as `[CRITICAL] Check failed on web1 (check=Website)`
and a line with the event word, the manager and the time. Resolved and test messages count as good news (green, low
priority). Delivery works like the webhook: `POST` with JSON, no redirects, no proxy from the environment, total
deadline 10 seconds, every address checked by `MONI_ALLOW_PRIVATE_TARGETS`. Errors read "Service unreachable" or
"Service responds with HTTP 403", never with the URL or the token.

| Kind | Settings | Secrets | Notes |
|---|---|---|---|
| `ntfy` | `server_url` (default `https://ntfy.sh`) | `topic` (required), `token` (optional access token) | Priority 5 for critical, 4 for warning, 2 when resolved. On a public server the topic name is the only protection: pick a long, random one |
| `telegram` | `chat_id` (number or `@channelname`) | `token` (bot token from @BotFather) | Sent to `api.telegram.org`; add the bot to the chat first |
| `discord` | – | `url` (channel webhook) | An embed in red, orange or green; a title over 256 characters is shortened and repeated in full in the text |
| `slack` | – | `url` (incoming webhook) | Title plus a colored attachment |
| `teams` | – | `url` (Workflows webhook "When a Teams webhook request is received") | An Adaptive Card; the old Office 365 connectors are retired by Microsoft |
| `pushover` | – | `token` (application), `user_key` | Priority 1 for critical, otherwise 0; a title over 250 characters is shortened and repeated in full in the text |
| `gotify` | `server_url` | `token` (application token) | Priority 8 for critical, 5 for warning, 2 when resolved |

Through the API, settings and secrets are plain fields next to `name`, `kind`, `min_severity` and `enabled`, for
example `{"name": "Phone", "kind": "telegram", "token": "<TOKEN>", "chat_id": "123456"}`. On `PATCH`, a missing secret
keeps the stored one. The audit log shows `server_url` and `chat_id` with values and every secret only as hidden.
