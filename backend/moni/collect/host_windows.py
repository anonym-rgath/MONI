"""Read-only host measurement on Windows through psutil. No function ever raises.

Same shape as the Linux measurement (collect/host.py). Windows has no load average and psutil reads no temperatures
there: both stay "not available" and are left out of the warnings (see UNSUPPORTED). Every function takes the psutil
module as an argument, so the tests can run on Linux with a fake.
"""
import logging
import os
import socket
import time

log = logging.getLogger(__name__)

UNSUPPORTED = frozenset({"load", "temperature"})
_TCP_STATES = {"ESTABLISHED": "established", "LISTEN": "listen", "TIME_WAIT": "time_wait", "CLOSE_WAIT": "close_wait"}


def _pct(part: float, whole: float) -> float | None:
    return round(part / whole * 100, 1) if whole > 0 else None


def read_cpu_times(ps) -> tuple[float, float] | None:
    """(idle, total) in seconds, like read_cpu_times on Linux; cpu_percent() from host.py computes the share."""
    try:
        t = ps.cpu_times()
        return t.idle, t.user + t.system + t.idle + getattr(t, "interrupt", 0.0) + getattr(t, "dpc", 0.0)
    except Exception as e:
        log.warning("CPU times not readable: %s", e)
        return None


def read_cpu_info(ps) -> dict:
    mhz = None
    try:
        f = ps.cpu_freq()
        mhz = int(f.current) if f and f.current else None
    except Exception as e:
        log.debug("CPU frequency not readable: %s", e)
    return {"cores": os.cpu_count() or 1, "frequency_mhz": mhz}


def read_memory(ps) -> dict:
    empty = {"total_bytes": None, "used_bytes": None, "available_bytes": None,
             "usage_percent": None, "swap_total_bytes": None, "swap_used_bytes": None,
             "swap_percent": None, "available": False}
    try:
        v = ps.virtual_memory()
    except Exception as e:
        log.warning("Memory not readable: %s", e)
        return empty
    used = v.total - v.available
    r = {"total_bytes": v.total, "used_bytes": used, "available_bytes": v.available,
         "usage_percent": _pct(used, v.total), "swap_total_bytes": None,
         "swap_used_bytes": None, "swap_percent": None, "available": True}
    try:  # the page file
        s = ps.swap_memory()
        r["swap_total_bytes"], r["swap_used_bytes"] = s.total, s.used
        r["swap_percent"] = _pct(s.used, s.total)
    except Exception as e:
        log.debug("Page file not readable: %s", e)
    return r


def read_uptime_seconds(ps) -> float | None:
    try:
        return round(max(0.0, time.time() - ps.boot_time()), 1)
    except Exception:
        return None


def read_process_count(ps) -> int | None:
    try:
        return len(ps.pids())
    except Exception as e:
        log.warning("Processes not readable: %s", e)
        return None


def read_net_counters(ps) -> dict[str, dict[str, int]] | None:
    """Physical and virtual adapters that are up or have traffic; the loopback is left out like lo on Linux."""
    try:
        counters = ps.net_io_counters(pernic=True)
        stats = ps.net_if_stats()
    except Exception as e:
        log.warning("Network not readable: %s", e)
        return None
    out = {}
    for name, n in counters.items():
        st = stats.get(name)
        if name.lower().startswith("loopback") or not ((st and st.isup) or n.bytes_recv or n.bytes_sent):
            continue
        out[name] = {"rx_bytes": n.bytes_recv, "rx_packets": n.packets_recv, "rx_errors": n.errin, "rx_dropped": n.dropin,
                     "tx_bytes": n.bytes_sent, "tx_packets": n.packets_sent, "tx_errors": n.errout, "tx_dropped": n.dropout}
    return out


def read_tcp_states(ps) -> dict[str, int] | None:
    """Counts TCP connections (IPv4 + IPv6) by state; addresses are never read further."""
    try:
        conns = ps.net_connections(kind="tcp")
    except Exception as e:
        log.warning("TCP connections not readable: %s", e)
        return None
    out = dict.fromkeys(("established", "listen", "time_wait", "close_wait", "other"), 0)
    for c in conns:
        out[_TCP_STATES.get(c.status, "other")] += 1
    return out


def read_filesystems(ps) -> list[dict] | None:
    """Local drives with a file system; CD/DVD drives and drives without a medium are left out."""
    try:
        parts = ps.disk_partitions(all=False)
    except Exception as e:
        log.warning("Drives not readable: %s", e)
        return None
    result = []
    for p in parts:
        if not p.fstype or "cdrom" in p.opts.split(","):
            continue
        try:
            u = ps.disk_usage(p.mountpoint)
        except Exception as e:  # e.g. a locked BitLocker drive
            log.debug("Usage of %s not readable: %s", p.mountpoint, e)
            continue
        result.append({"mountpoint": p.mountpoint, "device": p.device, "fstype": p.fstype,
                       "total_bytes": u.total, "used_bytes": u.used, "free_bytes": u.free,
                       "usage_percent": _pct(u.used, u.used + u.free),
                       "inodes_total": None, "inodes_used": None, "inodes_usage_percent": None})  # NTFS: no limit
    return result


def read_disk_counters(ps) -> dict[str, dict[str, int]] | None:
    """Per physical disk; busy time as the sum of read and write time (capped at 100 % in derive)."""
    try:
        disks = ps.disk_io_counters(perdisk=True) or {}
    except Exception as e:
        log.warning("Disk counters not readable: %s", e)
        return None
    return {name: {"read_bytes": d.read_bytes, "write_bytes": d.write_bytes,
                   "busy_ms": getattr(d, "busy_time", None) or (d.read_time + d.write_time)}
            for name, d in disks.items()}


def read_services(ps, names: tuple[str, ...]) -> list[dict] | None:
    """Windows services by service name (not the display name); an unknown service counts as not running."""
    out = []
    for name in names:
        try:
            running = ps.win_service_get(name).status() == "running"
        except Exception as e:  # psutil.NoSuchProcess for an unknown service
            log.debug("Service %s not readable: %s", name, e)
            running = False
        out.append({"name": name, "running": running})
    return out


def read_watched_processes(ps, names: tuple[str, ...]) -> list[dict] | None:
    """Number of processes per name, compared without case and without ".exe"."""
    if not names:
        return []
    key = lambda n: n.lower().removesuffix(".exe")  # noqa: E731
    counts = dict.fromkeys(names, 0)
    wanted = {key(n): n for n in names}
    try:
        for p in ps.process_iter(["name"]):
            n = wanted.get(key(p.info.get("name") or ""))
            if n is not None:
                counts[n] += 1
    except Exception as e:
        log.warning("Processes not readable: %s", e)
        return None
    return [{"name": n, "count": c} for n, c in counts.items()]


def _registry_version() -> dict:
    import winreg
    out = {}
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") as k:
        for name in ("ProductName", "DisplayVersion", "CurrentBuild"):
            try:
                out[name] = str(winreg.QueryValueEx(k, name)[0])
            except OSError:
                pass
    return out


def os_name(values: dict) -> str | None:
    """E.g. "Windows Server 2022 Standard (21H2)". Windows 11 still calls itself Windows 10 in ProductName;
    the build number (from 22000) tells them apart."""
    name = values.get("ProductName")
    if not name:
        return None
    build = values.get("CurrentBuild", "")
    if name.startswith("Windows 10") and build.isdigit() and int(build) >= 22000:
        name = "Windows 11" + name.removeprefix("Windows 10")
    version = values.get("DisplayVersion")
    return f"{name} ({version})" if version else name


def read_os() -> dict:
    try:
        name = os_name(_registry_version())
    except Exception as e:
        log.debug("Windows version not readable: %s", e)
        name = None
    return {"family": "windows", "name": name}


_REBOOT_KEYS = (r"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired",
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending")


def read_updates(reg=None) -> dict:
    """Windows Update and servicing leave these keys while a restart is outstanding. Pending updates are not
    counted: asking Windows Update takes minutes and needs the network."""
    try:
        if reg is None:
            import winreg as reg
        found = False
        for path in _REBOOT_KEYS:
            try:
                reg.CloseKey(reg.OpenKey(reg.HKEY_LOCAL_MACHINE, path))
                found = True
            except FileNotFoundError:
                continue
        return {"pending": None, "security": None, "reboot_required": found}
    except Exception as e:
        log.debug("Restart flag not readable: %s", e)
        return {"pending": None, "security": None, "reboot_required": None}


def read_host(ps=None, services: tuple[str, ...] = (), processes: tuple[str, ...] = ()) -> dict:
    """Raw measurement in the shape that collector.derive expects."""
    if ps is None:
        import psutil as ps
    memory = read_memory(ps)
    return {
        "cpu_times": read_cpu_times(ps),
        "net": read_net_counters(ps),
        "disks": read_disk_counters(ps),
        "host": {
            "hostname": socket.gethostname(),
            "os": read_os(),
            "uptime_seconds": read_uptime_seconds(ps),
            "process_count": read_process_count(ps),
            "cpu_info": read_cpu_info(ps),
            "memory": memory,
            "load": {"load1": None, "load5": None, "load15": None, "available": False},
            "filesystems": read_filesystems(ps),
            "temperature": {"max_celsius": None, "zones": [], "available": False},
            "tcp": read_tcp_states(ps),
            "services": read_services(ps, services),
            "watched_processes": read_watched_processes(ps, processes),
            "updates": read_updates(),
        },
        "unsupported": UNSUPPORTED,
    }
