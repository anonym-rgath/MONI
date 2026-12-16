"""Read-only host measurement from /proc, /sys and /etc. No function ever raises."""
import glob
import logging
import os
import socket

log = logging.getLogger(__name__)

# Read-only images (squashfs, erofs) are full by design and would trigger a false storage alert.
PSEUDO_FS = frozenset({
    "proc", "sysfs", "tmpfs", "devtmpfs", "devpts", "overlay", "cgroup", "cgroup2",
    "mqueue", "nsfs", "squashfs", "erofs", "tracefs", "debugfs", "securityfs", "pstore", "bpf",
    "autofs", "fusectl", "configfs", "binfmt_misc", "hugetlbfs", "rpc_pipefs", "ramfs",
})
SKIP_MOUNT_PREFIXES = ("/proc", "/sys", "/dev", "/run", "/var/lib/docker", "/snap")
_VIRTUAL_IFACES = ("veth", "br-")


def _read(path: str) -> str | None:
    try:
        with open(path) as f:
            return f.read()
    except (OSError, ValueError) as e:
        log.debug("Reading %s failed: %s", path, e)
        return None


def _pct(part: float, whole: float) -> float | None:
    return round(part / whole * 100, 1) if whole > 0 else None


def read_cpu_times(proc: str) -> tuple[int, int] | None:
    text = _read(f"{proc}/stat")
    try:
        v = [int(x) for x in text.splitlines()[0].split()[1:9]]
        if len(v) < 8:
            return None
        return v[3] + v[4], sum(v)
    except (AttributeError, IndexError, ValueError):
        log.warning("%s/stat not readable", proc)
        return None


def cpu_percent(prev: tuple[int, int] | None, cur: tuple[int, int] | None) -> float | None:
    if prev is None or cur is None:
        return None
    total = cur[1] - prev[1]
    if total <= 0:
        return None
    return round((1 - (cur[0] - prev[0]) / total) * 100, 1)


def read_cpu_info(sys: str) -> dict:
    mhz = None
    text = _read(f"{sys}/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq")
    try:
        mhz = int(text) // 1000 if text is not None else None
    except ValueError:
        pass
    return {"cores": os.cpu_count() or 1, "frequency_mhz": mhz}


def _meminfo(proc: str) -> dict[str, int]:
    out = {}
    for line in (_read(f"{proc}/meminfo") or "").splitlines():
        try:
            key, val = line.split(":", 1)
            out[key] = int(val.split()[0]) * 1024
        except (ValueError, IndexError):
            continue
    return out


def read_memory(proc: str) -> dict:
    m = _meminfo(proc)
    empty = {"total_bytes": None, "used_bytes": None, "available_bytes": None,
             "usage_percent": None, "swap_total_bytes": None, "swap_used_bytes": None,
             "swap_percent": None, "available": False}
    if "MemTotal" not in m or "MemAvailable" not in m:
        return empty
    total, avail = m["MemTotal"], m["MemAvailable"]
    used = total - avail
    r = {"total_bytes": total, "used_bytes": used, "available_bytes": avail,
         "usage_percent": _pct(used, total), "swap_total_bytes": None,
         "swap_used_bytes": None, "swap_percent": None, "available": True}
    if "SwapTotal" in m and "SwapFree" in m:
        r["swap_total_bytes"] = m["SwapTotal"]
        r["swap_used_bytes"] = m["SwapTotal"] - m["SwapFree"]
        r["swap_percent"] = _pct(r["swap_used_bytes"], m["SwapTotal"])
    return r


def read_load(proc: str) -> dict:
    text = _read(f"{proc}/loadavg")
    try:
        a, b, c = (float(x) for x in text.split()[:3])
        return {"load1": a, "load5": b, "load15": c, "available": True}
    except (AttributeError, ValueError):
        return {"load1": None, "load5": None, "load15": None, "available": False}


def read_uptime_seconds(proc: str) -> float | None:
    text = _read(f"{proc}/uptime")
    try:
        return float(text.split()[0])
    except (AttributeError, IndexError, ValueError):
        return None


def read_process_count(proc: str) -> int | None:
    try:
        return sum(1 for n in os.listdir(proc) if n.isdigit())
    except OSError as e:
        log.warning("Processes in %s not readable: %s", proc, e)
        return None


def read_hostname(etc: str) -> str:
    text = _read(f"{etc}/hostname")
    return text.strip() if text and text.strip() else socket.gethostname()


def read_os(etc: str) -> dict:
    """PRETTY_NAME from os-release (e.g. "Debian GNU/Linux 13 (trixie)"); None if the file is not mounted."""
    name = None
    for line in (_read(f"{etc}/os-release") or "").splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip() == "PRETTY_NAME":
            name = value.strip().strip('"').strip("'") or None
            break
    return {"family": "linux", "name": name}


def read_temperatures(sys: str) -> dict:
    zones = []
    for zone in sorted(glob.glob(f"{sys}/class/thermal/thermal_zone*")):
        raw = _read(f"{zone}/temp")
        try:
            celsius = int(raw) / 1000
        except (TypeError, ValueError):
            continue
        name = (_read(f"{zone}/type") or os.path.basename(zone)).strip()
        zones.append({"id": os.path.basename(zone), "name": name, "celsius": celsius})
    return {"max_celsius": max((z["celsius"] for z in zones), default=None),
            "zones": zones, "available": bool(zones)}


def read_net_counters(proc: str) -> dict[str, dict[str, int]] | None:
    text = _read(f"{proc}/1/net/dev")
    if text is None:
        return None
    out = {}
    for line in text.splitlines()[2:]:
        name, sep, rest = line.partition(":")
        name = name.strip()
        if not sep or name in ("lo", "docker0") or name.startswith(_VIRTUAL_IFACES):
            continue
        try:
            f = rest.split()
            v = [int(x) for x in f[:12]]
            if len(v) < 12:
                continue
            out[name] = {"rx_bytes": v[0], "rx_packets": v[1], "rx_errors": v[2], "rx_dropped": v[3],
                         "tx_bytes": v[8], "tx_packets": v[9], "tx_errors": v[10], "tx_dropped": v[11]}
        except ValueError:
            continue
    return out


_TCP_STATES = {"01": "established", "0A": "listen", "06": "time_wait", "08": "close_wait"}


def read_tcp_states(proc: str, pid: int | str) -> dict[str, int] | None:
    """Counts TCP connections by state (tcp + tcp6); only the state column is read, never addresses."""
    out = dict.fromkeys(("established", "listen", "time_wait", "close_wait", "other"), 0)
    readable = False
    for name in ("tcp", "tcp6"):
        text = _read(f"{proc}/{pid}/net/{name}")
        if text is None:
            continue
        readable = True
        for line in text.splitlines()[1:]:
            f = line.split()
            if len(f) > 3:
                out[_TCP_STATES.get(f[3].upper(), "other")] += 1
    return out if readable else None


def _skipped(mountpoint: str) -> bool:
    return any(mountpoint == p or mountpoint.startswith(p + "/") for p in SKIP_MOUNT_PREFIXES)


def read_filesystems(proc: str, root: str) -> list[dict] | None:
    text = _read(f"{proc}/1/mounts")
    if text is None:
        return None
    result, seen_devices = [], set()
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        device, mountpoint, fstype = parts[0], parts[1].replace("\\040", " "), parts[2]
        if fstype in PSEUDO_FS or _skipped(mountpoint) or device in seen_devices:
            continue
        try:
            st = os.statvfs(os.path.join(root, mountpoint.lstrip("/")))
        except OSError as e:
            log.debug("statvfs for %s failed: %s", mountpoint, e)
            continue
        seen_devices.add(device)
        total = st.f_blocks * st.f_frsize
        used = (st.f_blocks - st.f_bfree) * st.f_frsize
        free = st.f_bavail * st.f_frsize
        # btrfs and some network file systems report no inode limit (0): then the share stays empty
        inodes_used = st.f_files - st.f_ffree if st.f_files > 0 else None
        result.append({"mountpoint": mountpoint, "device": device, "fstype": fstype,
                       "total_bytes": total, "used_bytes": used, "free_bytes": free,
                       "usage_percent": _pct(used, used + free),
                       "inodes_total": st.f_files or None, "inodes_used": inodes_used,
                       "inodes_usage_percent": _pct(inodes_used, st.f_files) if inodes_used is not None else None})
    return result


_NO_DISK = ("loop", "ram", "zram", "fd", "sr", "nbd")


def read_disk_counters(proc: str, sys: str) -> dict[str, dict[str, int]] | None:
    """Cumulative bytes read and written and milliseconds busy per whole disk (no partitions, loop or RAM disks)."""
    text = _read(f"{proc}/diskstats")
    if text is None:
        return None
    try:
        disks = set(os.listdir(f"{sys}/block"))
    except OSError:
        disks = None  # without /sys: every device that is not a partition by name
    out = {}
    for line in text.splitlines():
        f = line.split()
        if len(f) < 13:
            continue
        name = f[2]
        if name.startswith(_NO_DISK) or (disks is not None and name not in disks):
            continue
        if disks is None and name[-1].isdigit() and not name.startswith(("nvme", "mmcblk", "dm-", "md")):
            continue
        try:
            out[name] = {"read_bytes": int(f[5]) * 512, "write_bytes": int(f[9]) * 512, "busy_ms": int(f[12])}
        except ValueError:
            continue
    return out


_UNIT_TYPES = (".service", ".socket", ".timer", ".mount", ".automount", ".swap", ".path", ".scope", ".slice",
               ".target", ".device")


def unit_name(name: str) -> str:
    """systemd's own rule: a name without a unit-type suffix is a service (worker@a.example → .service)."""
    return name if name.endswith(_UNIT_TYPES) else f"{name}.service"


def _cgroup_units(root: str, depth: int = 4) -> dict[str, list[str]]:
    """Unit directories below the root, by name. Descends only into slices (system.slice, custom slices from
    Slice=, nested slices), so container scopes and the units' own sub-cgroups are not walked."""
    found: dict[str, list[str]] = {}
    level = [root]
    for _ in range(depth):
        nxt = []
        for d in level:
            try:
                entries = list(os.scandir(d))
            except OSError:
                continue
            for e in entries:
                if not e.is_dir(follow_symlinks=False):
                    continue
                found.setdefault(e.name, []).append(e.path)
                if e.name.endswith(".slice"):
                    nxt.append(e.path)
        level = nxt
    return found


def _cgroup_running(path: str) -> bool | None:
    events = _read(f"{path}/cgroup.events")
    if events is not None:  # cgroup v2: "populated 1" while a process runs in the unit or below
        return "populated 1" in events
    procs = _read(f"{path}/tasks") or _read(f"{path}/cgroup.procs")
    return bool(procs and procs.strip()) if procs is not None else None


def read_services(sys: str, names: tuple[str, ...]) -> list[dict] | None:
    """systemd units from the cgroup tree (read-only, no D-Bus): running while a process of the unit lives.
    A unit without a cgroup has never run or is stopped. None for every unit if the tree cannot be read."""
    if not names:
        return []
    # cgroup v2 (unified) or v1 with the named systemd hierarchy; the root must hold system.slice to count.
    roots = [r for r in (f"{sys}/fs/cgroup", f"{sys}/fs/cgroup/systemd") if os.path.isdir(f"{r}/system.slice")]
    if not roots:
        return None
    units: dict[str, list[str]] = {}
    for r in roots:
        for k, v in _cgroup_units(r).items():
            units.setdefault(k, []).extend(v)
    out = []
    for name in names:
        running = any(_cgroup_running(p) for p in units.get(unit_name(name), ()))
        out.append({"name": name, "running": running})
    return out


def read_watched_processes(proc: str, names: tuple[str, ...]) -> list[dict] | None:
    """Number of processes per watched name (the kernel's comm, at most 15 characters)."""
    if not names:
        return []
    counts = dict.fromkeys(names, 0)
    wanted = {n[:15]: n for n in names}
    try:
        pids = [n for n in os.listdir(proc) if n.isdigit()]
    except OSError as e:
        log.warning("Processes in %s not readable: %s", proc, e)
        return None
    for pid in pids:
        comm = (_read(f"{proc}/{pid}/comm") or "").strip()
        if comm in wanted:
            counts[wanted[comm]] += 1
    return [{"name": n, "count": c} for n, c in counts.items()]
