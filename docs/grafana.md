# Grafana

Moni has its own interface and does not need Grafana. If you already run Prometheus and Grafana, for example to put
several hosts in one chart or to compare time ranges, they can read the same metrics: every agent serves them in
Prometheus format, the manager its own. Moni stays the place for alerts; Grafana only shows.

## Prometheus

Prometheus scrapes each agent at `/metrics` and the manager at `/api/v1/metrics`, with a token of scope `read` and the
manager's CA. The scrape configuration, the token commands and the list of metrics are in the
[API documentation](api.md#metrics-and-readiness).

What Prometheus does **not** see:

- Agents that [connect to the manager](installation.md#agent-connects-to-the-manager) have no open port, so
  Prometheus cannot scrape them. Use Moni's own charts for those hosts.
- [Service checks](checks.md) run in the manager and are stored there; `/api/v1/metrics` carries only the manager's
  own metrics (polling, database size, `moni_manager_server_up`).
- History before Prometheus started scraping. Moni keeps its own history (see [Installation](installation.md#variables)
  for the retention).

Scrape every 15 to 60 seconds: agents measure every 15 seconds by default (`MONI_COLLECT_INTERVAL`), more often
returns the same values. Counters marked "cumulative" (network, disk) need `rate()`.

## Example dashboard

[`grafana/moni-hosts.json`](grafana/moni-hosts.json) is a starting point with CPU, memory, load, file systems,
network, container CPU and memory, stopped containers, watched services and check scripts, and the servers the
manager reaches. Import it in Grafana under **Dashboards, New, Import** and choose your Prometheus data source. The
**Host** selection filters by the `instance` label Prometheus sets from `targets`.

Panels on metrics an agent does not send stay empty: temperatures on virtual machines, containers without Docker,
services and scripts without `MONI_WATCH_SERVICES` or a checks folder.

## Alerts in Grafana

Keep alerting in Moni: it knows about maintenance windows, dependencies between servers, muting and acknowledging,
which Grafana does not. Two systems alerting on the same metrics send every problem twice.
