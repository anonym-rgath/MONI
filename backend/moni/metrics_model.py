"""Shared metric model: snapshot -> number series with labels (agent /metrics and manager storage)."""
from dataclasses import dataclass

from moni.timeutil import parse_iso

_SCRIPT_STATUS = {"ok": 0, "warning": 1, "critical": 2, "unknown": 3}

HELP = {
    "moni_host_cpu_usage_percent": "Host CPU usage in percent",
    "moni_host_load1": "Load average 1 minute", "moni_host_load5": "Load average 5 minutes",
    "moni_host_load15": "Load average 15 minutes",
    "moni_host_memory_total_bytes": "Total memory in bytes",
    "moni_host_memory_used_bytes": "Used memory in bytes",
    "moni_host_memory_usage_percent": "Memory usage in percent",
    "moni_host_swap_used_bytes": "Used swap in bytes",
    "moni_host_uptime_seconds": "Host uptime in seconds",
    "moni_host_processes": "Number of processes on the host",
    "moni_host_updates_pending": "Package updates the host has not installed yet",
    "moni_host_updates_security": "Pending package updates from a security source",
    "moni_host_reboot_required": "1 if the host asks for a restart after an update",
    "moni_host_temperature_celsius": "Temperature per zone in degrees Celsius",
    "moni_filesystem_size_bytes": "File system size in bytes",
    "moni_filesystem_used_bytes": "Used file system space in bytes",
    "moni_filesystem_usage_percent": "File system usage in percent",
    "moni_filesystem_inodes_usage_percent": "Used inodes of the file system in percent",
    "moni_disk_read_bytes": "Bytes read per disk (cumulative)",
    "moni_disk_write_bytes": "Bytes written per disk (cumulative)",
    "moni_disk_busy_percent": "Share of time the disk was busy in percent",
    "moni_service_up": "1 if the watched service is running",
    "moni_process_count": "Number of processes with the watched name",
    "moni_script_status": "Result of a custom check script: 0 OK, 1 warning, 2 critical, 3 unknown",
    "moni_network_receive_bytes": "Received bytes per interface (cumulative)",
    "moni_network_transmit_bytes": "Transmitted bytes per interface (cumulative)",
    "moni_network_receive_packets": "Received packets per interface (cumulative)",
    "moni_network_transmit_packets": "Transmitted packets per interface (cumulative)",
    "moni_network_receive_errors": "Receive errors per interface (cumulative)",
    "moni_network_transmit_errors": "Transmit errors per interface (cumulative)",
    "moni_network_receive_drops": "Packets dropped on receive per interface (cumulative)",
    "moni_network_transmit_drops": "Packets dropped on transmit per interface (cumulative)",
    "moni_container_network_receive_bytes": "Bytes received by the container (cumulative)",
    "moni_container_network_transmit_bytes": "Bytes transmitted by the container (cumulative)",
    "moni_tcp_connections": "Host TCP connections per state",
    "moni_container_tcp_connections": "Container TCP connections per state",
    "moni_container_up": "1 if the container is running",
    "moni_container_cpu_usage_percent": "Container CPU usage in percent",
    "moni_container_memory_usage_bytes": "Container memory usage in bytes",
    "moni_container_restarts": "Number of container restarts",
    "moni_container_healthy": "1 if the container health check reports healthy",
    "moni_docker_up": "1 if the Docker API is reachable",
    "moni_snapshot_timestamp_seconds": "Snapshot time (Unix seconds)",
}


@dataclass(frozen=True)
class Sample:
    name: str
    labels: tuple[tuple[str, str], ...]
    value: float


def flatten(snapshot: dict) -> list[Sample]:
    """Tolerates missing blocks; None/non-numeric values are dropped, booleans become 1/0."""
    out: list[Sample] = []

    def add(metric, value, /, **labels):
        if not isinstance(value, (int, float)):  # None, missing or unusable
            return
        out.append(Sample(metric, tuple((k, str(v)) for k, v in labels.items()), int(value) if isinstance(value, bool) else value))

    h = snapshot.get("host") or {}
    add("moni_host_cpu_usage_percent", (h.get("cpu") or {}).get("usage_percent"))
    for k in ("load1", "load5", "load15"):
        add(f"moni_host_{k}", (h.get("load") or {}).get(k))
    mem = h.get("memory") or {}
    for k, n in (("total_bytes", "memory_total_bytes"), ("used_bytes", "memory_used_bytes"),
                 ("usage_percent", "memory_usage_percent"), ("swap_used_bytes", "swap_used_bytes")):
        add(f"moni_host_{n}", mem.get(k))
    add("moni_host_uptime_seconds", h.get("uptime_seconds"))
    add("moni_host_processes", h.get("process_count"))
    upd = h.get("updates") or {}
    add("moni_host_updates_pending", upd.get("pending"))
    add("moni_host_updates_security", upd.get("security"))
    add("moni_host_reboot_required", upd.get("reboot_required"))
    for z in (h.get("temperature") or {}).get("zones") or []:
        add("moni_host_temperature_celsius", z.get("celsius"), zone=z.get("name"), id=z.get("id"))
    for f in h.get("filesystems") or []:
        lab = {"mountpoint": f.get("mountpoint"), "device": f.get("device"), "fstype": f.get("fstype")}
        add("moni_filesystem_size_bytes", f.get("total_bytes"), **lab)
        add("moni_filesystem_used_bytes", f.get("used_bytes"), **lab)
        add("moni_filesystem_usage_percent", f.get("usage_percent"), **lab)
        add("moni_filesystem_inodes_usage_percent", f.get("inodes_usage_percent"), **lab)
    for d in h.get("disks") or []:
        add("moni_disk_read_bytes", d.get("read_bytes"), device=d.get("device"))
        add("moni_disk_write_bytes", d.get("write_bytes"), device=d.get("device"))
        add("moni_disk_busy_percent", d.get("busy_percent"), device=d.get("device"))
    for s in h.get("services") or []:
        add("moni_service_up", s.get("running"), service=s.get("name"))
    for p in h.get("watched_processes") or []:
        add("moni_process_count", p.get("count"), process=p.get("name"))
    for c in h.get("script_checks") or []:
        add("moni_script_status", _SCRIPT_STATUS.get(c.get("status")), script=c.get("name"))
    for n in h.get("network") or []:
        add("moni_network_receive_bytes", n.get("rx_bytes"), interface=n.get("interface"))
        add("moni_network_transmit_bytes", n.get("tx_bytes"), interface=n.get("interface"))
        for m, k in (("receive_packets", "rx_packets"), ("transmit_packets", "tx_packets"),
                     ("receive_errors", "rx_errors"), ("transmit_errors", "tx_errors"),
                     ("receive_drops", "rx_dropped"), ("transmit_drops", "tx_dropped")):
            add(f"moni_network_{m}", n.get(k), interface=n.get("interface"))
    for st, v in (h.get("tcp") or {}).items():
        add("moni_tcp_connections", v, state=st)
    for c in snapshot.get("containers") or []:
        name = c.get("name")
        add("moni_container_up", c.get("status") == "running",
            name=name, image=c.get("image"), status=c.get("status"))
        add("moni_container_cpu_usage_percent", c.get("cpu_percent"), name=name)
        add("moni_container_memory_usage_bytes", c.get("memory_usage_bytes"), name=name)
        add("moni_container_network_receive_bytes", c.get("rx_bytes"), name=name)
        add("moni_container_network_transmit_bytes", c.get("tx_bytes"), name=name)
        for st, v in (c.get("tcp") or {}).items():
            add("moni_container_tcp_connections", v, name=name, state=st)
        add("moni_container_restarts", c.get("restart_count"), name=name)
        if c.get("health") in ("healthy", "unhealthy"):
            add("moni_container_healthy", c["health"] == "healthy", name=name)
    reachable = (snapshot.get("docker") or {}).get("reachable")
    if reachable is not None:
        add("moni_docker_up", bool(reachable))
    add("moni_snapshot_timestamp_seconds", int(parse_iso(snapshot["timestamp"]).timestamp()))
    return out
