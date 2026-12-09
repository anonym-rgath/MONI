# Alerts

The manager evaluates alert rules against the collected metrics and notifies through channels (webhook, email).
Admins manage rules, channels and settings in the interface (**Alerts**) or through the API (`/api/v1/alert-rules`,
`/api/v1/alert-channels`, `/api/v1/alert-settings`). There are no environment variables for this.

## Rules

A rule consists of:

- **metric** and **comparison** (`>`, `>=`, `<`, `<=`),
- thresholds for **warning** and **critical** (at least one; the warning threshold comes before the critical one),
- **duration** (`for_seconds`, 0 to 86400): the value must violate the threshold this long before the rule fires,
- function `value` (current value) or `increase` (increase in a window of 60 to 86400 seconds),
- optionally labels to split by (e.g. per file system or container) and one server (otherwise all).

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

"Unreachable" means: the manager failed to reach the agent several times when polling.

Installations from before 3.0 keep their German rule names where a rule was renamed or a rule with the English name
already exists (see [Upgrade](upgrade.md)).

## States and reminders

A rule per server (and per label) is **fired** or **resolved**. The manager notifies on both. If the severity changes
(warning to critical), another message follows ("severity changed"). As long as an alert stays open, the manager
reminds after the configured time ("still active"). Set the reminder time in the interface (field "Remind every …
minutes while an alert is open", API `PUT /api/v1/alert-settings` with `remind_minutes`; default 240 minutes, 0 to
10080; 0 turns reminders off). The interface and `GET /api/v1/alerts` or `/api/v1/alerts/history` show open alerts
and the history.

## Muting

For maintenance windows mute a server until a point in time (interface, or `PUT /api/v1/servers/{id}/mute` with
`{"until": "<ISO 8601 time>"}`, unmute with `DELETE`). Meanwhile no reminders go out; events land in the history
marked as muted.

## Channels

Every channel has a name, a minimum severity (`warning` or `critical`) and can be checked with **Send test message** (`POST
/api/v1/alert-channels/{id}/test`). Secrets (webhook URL, HMAC secret, SMTP password) are stored encrypted with the
master key and never shown again.

### Webhook

Moni sends `POST` with `Content-Type: application/json` to the URL (`http` or `https`, without credentials and
fragment; no redirects, no proxy from the environment; total deadline 10 seconds). This works with n8n, ntfy, Slack,
Teams and your own receivers. A tip: if a token is part of the URL, the URL is the secret.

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

`event` is `firing`, `resolved`, `changed`, `reminder` or `test`. `severity` is `warning` or `critical`. `value`,
`threshold` and `reason` can be `null`. `text` is a ready-made summary for chat receivers.

**HMAC signature (optional).** If you set an HMAC secret on the channel, Moni signs the body and sends two headers:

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
