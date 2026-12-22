"""Collector: raw measurement, pure derivation (derive) and ring buffer."""
import logging
import sys
import threading
from collections import deque
from datetime import datetime

from moni.collect import host as hostmod
from moni.collect.docker import DockerClient, collect_containers
from moni.collect.scripts import ScriptRunner
from moni.collect.updates import UpdateReader
from moni.config import Settings
from moni.timeutil import iso, utcnow

SCHEMA_VERSION = 1
log = logging.getLogger("moni.collector")


_updates: dict[str, UpdateReader] = {}


def read_updates(root: str) -> dict:
    reader = _updates.get(root)
    if reader is None:
        reader = _updates[root] = UpdateReader(root)
    return reader.read()


def read_host(settings: Settings) -> dict:
    """Raw host measurement of the platform the agent runs on (Linux: /proc and /sys, Windows: psutil)."""
    if sys.platform == "win32":
        from moni.collect import host_windows
        return host_windows.read_host(services=settings.watch_services, processes=settings.watch_processes)
    proc = settings.host_proc
    return {
        "cpu_times": hostmod.read_cpu_times(proc),
        "net": hostmod.read_net_counters(proc),
        "disks": hostmod.read_disk_counters(proc, settings.host_sys),
        "host": {
            "hostname": hostmod.read_hostname(settings.host_etc),
            "os": hostmod.read_os(settings.host_etc),
            "uptime_seconds": hostmod.read_uptime_seconds(proc),
            "process_count": hostmod.read_process_count(proc),
            "cpu_info": hostmod.read_cpu_info(settings.host_sys),
            "memory": hostmod.read_memory(proc),
            "load": hostmod.read_load(proc),
            "filesystems": hostmod.read_filesystems(proc, settings.host_root),
            "temperature": hostmod.read_temperatures(settings.host_sys),
            "tcp": hostmod.read_tcp_states(proc, 1),
            "services": hostmod.read_services(settings.host_sys, settings.watch_services),
            "watched_processes": hostmod.read_watched_processes(proc, settings.watch_processes),
            "updates": read_updates(settings.host_root),
        },
        "unsupported": frozenset(),
    }


def read_raw(settings: Settings, client: DockerClient | None, cpu_prev: dict | None = None) -> dict:
    """cpu_prev: container CPU counters of the previous call, updated in place (see collect_containers).
    client None: Docker is switched off (DOCKER_API_BASE=off), the snapshot then has no Docker part and no warning."""
    raw = read_host(settings)
    if client is None:
        containers, docker_status, warnings = [], None, []
    else:
        containers, docker_status, warnings = collect_containers(client, settings, raw["host"]["memory"]["total_bytes"],
                                                                 cpu_prev)
    return {"taken_at": utcnow(), **raw, "containers": containers, "docker": docker_status, "warnings": warnings}


def _rate(prev: int | None, cur: int | None, elapsed: float) -> float | None:
    if prev is None or cur is None or elapsed <= 0 or cur < prev:
        return None
    return round((cur - prev) / elapsed, 1)


def derive(prev: dict | None, cur: dict) -> dict:
    """Pure function: builds the snapshot from two raw measurements (contract for all packages)."""
    elapsed = (cur["taken_at"] - prev["taken_at"]).total_seconds() if prev else 0
    h = cur["host"]
    warnings = list(cur["warnings"])

    usage = hostmod.cpu_percent(prev["cpu_times"], cur["cpu_times"]) if prev else None
    if prev is None:
        warnings.append("CPU load cannot be computed yet")

    prev_net = (prev or {}).get("net") or {}
    network = None
    if cur["net"] is not None:
        network = []
        for iface, n in cur["net"].items():
            before = prev_net.get(iface)
            network.append({
                "interface": iface, **n,
                "rx_bytes_per_second": _rate(before["rx_bytes"], n["rx_bytes"], elapsed) if before else None,
                "tx_bytes_per_second": _rate(before["tx_bytes"], n["tx_bytes"], elapsed) if before else None,
            })

    prev_disks = (prev or {}).get("disks") or {}
    disks = None
    if cur.get("disks") is not None:
        disks = []
        for name, d in sorted(cur["disks"].items()):
            before = prev_disks.get(name)
            busy = _rate(before["busy_ms"], d["busy_ms"], elapsed) if before else None
            disks.append({
                "device": name, **d,
                "read_bytes_per_second": _rate(before["read_bytes"], d["read_bytes"], elapsed) if before else None,
                "write_bytes_per_second": _rate(before["write_bytes"], d["write_bytes"], elapsed) if before else None,
                "busy_percent": None if busy is None else min(100.0, round(busy / 10, 1)),  # ms per second -> %
            })

    prev_c = {c["full_id"]: c for c in (prev or {}).get("containers", [])}
    containers = []
    for c in cur["containers"]:
        before = prev_c.get(c["full_id"])
        out = {k: v for k, v in c.items() if k != "full_id"}
        out["rx_bytes_per_second"] = _rate(before["rx_bytes"], c["rx_bytes"], elapsed) if before else None
        out["tx_bytes_per_second"] = _rate(before["tx_bytes"], c["tx_bytes"], elapsed) if before else None
        containers.append(out)

    unsupported = cur.get("unsupported", frozenset())  # does not exist on this platform: not a warning
    for key, ok, text in (("memory", h["memory"]["available"], "Host memory not readable"),
                          ("filesystems", h["filesystems"] is not None, "File systems not readable"),
                          ("network", cur["net"] is not None, "Network not readable"),
                          ("tcp", h["tcp"] is not None, "TCP connections not readable"),
                          ("disks", cur.get("disks") is not None, "Disk counters not readable"),
                          ("services", h.get("services") is not None, "Services not readable (cgroup tree missing)"),
                          ("watched_processes", h.get("watched_processes") is not None, "Watched processes not readable"),
                          ("load", h["load"]["available"], "Load average not readable"),
                          ("temperature", h["temperature"]["available"], "Temperature not readable")):
        if not ok and key not in unsupported:
            warnings.append(text)

    return {
        "schema_version": SCHEMA_VERSION, "timestamp": iso(cur["taken_at"]),
        "host": {
            "hostname": h["hostname"], "os": h.get("os"), "uptime_seconds": h["uptime_seconds"],
            "process_count": h["process_count"],
            "cpu": {"usage_percent": usage, "cores": h["cpu_info"]["cores"],
                    "frequency_mhz": h["cpu_info"]["frequency_mhz"], "available": usage is not None},
            "load": h["load"], "memory": h["memory"], "filesystems": h["filesystems"],
            "network": network, "tcp": h["tcp"], "temperature": h["temperature"], "disks": disks,
            "services": h.get("services"), "watched_processes": h.get("watched_processes"),
            "script_checks": cur.get("script_checks"), "updates": h.get("updates"),
        },
        "containers": containers, "docker": cur["docker"], "warnings": warnings,
    }


class Collector:
    def __init__(self, settings: Settings, client: DockerClient | None = None):
        self._settings = settings
        self._client = client if client is not None else (
            None if settings.docker_api_base == "off" else DockerClient(settings.docker_api_base))
        self._buffer: deque[tuple[datetime, dict]] = deque(
            maxlen=max(1, settings.buffer_seconds // settings.collect_interval_seconds))
        self._lock = threading.Lock()
        self._prev_raw: dict | None = None
        self._cpu_prev: dict = {}  # only the collector thread touches it
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._scripts = ScriptRunner(settings) if settings.checks_dir else None  # MONI_CHECKS_DIR

    def collect_once(self) -> dict:
        cur = read_raw(self._settings, self._client, self._cpu_prev)
        cur["script_checks"] = self._scripts.results() if self._scripts else None
        snap = derive(self._prev_raw, cur)
        self._prev_raw = cur
        with self._lock:
            self._buffer.append((cur["taken_at"].replace(microsecond=0), snap))  # like the emitted timestamp
        return snap

    def latest(self) -> dict | None:
        with self._lock:
            return self._buffer[-1][1] if self._buffer else None

    def history(self, since: datetime) -> tuple[list[dict], str | None]:
        with self._lock:
            items = list(self._buffer)
        oldest = items[0][1]["timestamp"] if items else None
        return [s for t, s in items if t > since], oldest

    def _run_one_cycle(self) -> None:
        try:
            self.collect_once()
        except Exception:  # safety net: the collector thread must never die
            log.exception("Measurement cycle failed")

    def _loop(self) -> None:
        while True:
            self._run_one_cycle()
            if self._stop.wait(self._settings.collect_interval_seconds):
                break

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="moni-collector", daemon=True)
        self._thread.start()
        if self._scripts:
            self._scripts.start()

    def stop(self) -> None:
        self._stop.set()
        if self._scripts:
            self._scripts.stop()
        if self._thread:
            self._thread.join(timeout=5)
