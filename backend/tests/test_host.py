import os

from moni.collect import host


def write(path, content):
    path = str(path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(content)


def test_cpu_times_and_percent(tmp_path):
    write(tmp_path / "stat", "cpu  100 0 100 700 0 0 0 0 0 0\n")
    assert host.read_cpu_times(str(tmp_path)) == (700, 900)
    assert host.cpu_percent((700, 900), (1400, 1800)) == 22.2
    assert host.cpu_percent(None, (1400, 1800)) is None
    assert host.cpu_percent((700, 900), (700, 900)) is None


def test_cpu_info_without_cpufreq_is_none(tmp_path):
    info = host.read_cpu_info(str(tmp_path))
    assert info["frequency_mhz"] is None and info["cores"] >= 1


def test_memory_bytes(tmp_path):
    write(tmp_path / "meminfo", "MemTotal: 8000000 kB\nMemAvailable: 6000000 kB\n"
                                "SwapTotal: 1000000 kB\nSwapFree: 800000 kB\n")
    m = host.read_memory(str(tmp_path))
    assert m["total_bytes"] == 8_192_000_000 and m["available_bytes"] == 6_144_000_000
    assert m["used_bytes"] == 2_048_000_000 and m["usage_percent"] == 25.0
    assert m["swap_total_bytes"] == 1_024_000_000 and m["swap_used_bytes"] == 204_800_000
    assert m["swap_percent"] == 20.0 and m["available"] is True


def test_memory_missing_is_none(tmp_path):
    m = host.read_memory(str(tmp_path))
    assert m["available"] is False and m["total_bytes"] is None and m["usage_percent"] is None


def test_load_uptime_processes(tmp_path):
    write(tmp_path / "loadavg", "0.50 0.75 1.00 1/234 5678\n")
    write(tmp_path / "uptime", "7200.55 100.0\n")
    (tmp_path / "1").mkdir(); (tmp_path / "42").mkdir(); (tmp_path / "self").mkdir()
    assert host.read_load(str(tmp_path)) == {"load1": 0.5, "load5": 0.75, "load15": 1.0, "available": True}
    assert host.read_uptime_seconds(str(tmp_path)) == 7200.55
    assert host.read_process_count(str(tmp_path)) == 2


def test_temperatures_all_zones(tmp_path):
    for i, (typ, milli) in enumerate([("cpu-thermal", "52500"), ("gpu", "61000")]):
        write(tmp_path / f"class/thermal/thermal_zone{i}/type", typ)
        write(tmp_path / f"class/thermal/thermal_zone{i}/temp", milli)
    t = host.read_temperatures(str(tmp_path))
    assert t["max_celsius"] == 61.0 and t["available"] is True
    assert {"id": "thermal_zone0", "name": "cpu-thermal", "celsius": 52.5} in t["zones"]


def test_temperatures_none(tmp_path):
    assert host.read_temperatures(str(tmp_path)) == {"max_celsius": None, "zones": [], "available": False}


def test_net_counters_filters_virtual(tmp_path):
    write(tmp_path / "1/net/dev",
          "Inter-|   Receive  |  Transmit\n face |bytes packets|bytes\n"
          "    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n"
          "  eth0: 5000 10 0 0 0 0 0 0 3000 8 0 0 0 0 0 0\n"
          "vethab: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n"
          "docker0: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n")
    assert host.read_net_counters(str(tmp_path)) == {"eth0": {
        "rx_bytes": 5000, "rx_packets": 10, "rx_errors": 0, "rx_dropped": 0,
        "tx_bytes": 3000, "tx_packets": 8, "tx_errors": 0, "tx_dropped": 0}}


def test_net_counters_liest_pakete_fehler_verwerfungen(tmp_path):
    write(tmp_path / "1/net/dev", "h1\nh2\n  eth0: 100 10 1 2 0 0 0 0 200 20 3 4 0 0 0 0\n")
    assert host.read_net_counters(str(tmp_path)) == {"eth0": {
        "rx_bytes": 100, "rx_packets": 10, "rx_errors": 1, "rx_dropped": 2,
        "tx_bytes": 200, "tx_packets": 20, "tx_errors": 3, "tx_dropped": 4}}


def test_net_counters_ueberspringt_kurze_zeile(tmp_path):
    write(tmp_path / "1/net/dev", "h1\nh2\n  eth1: 1 2 3\n  eth0: 100 10 1 2 0 0 0 0 200 20 3 4 0 0 0 0\n")
    assert list(host.read_net_counters(str(tmp_path))) == ["eth0"]


def test_filesystems_filters_and_dedupes(tmp_path, monkeypatch):
    write(tmp_path / "1/mounts",
          "/dev/root / ext4 rw 0 0\nproc /proc proc rw 0 0\ntmpfs /run tmpfs rw 0 0\n"
          "/dev/sda1 /mnt/data ext4 rw 0 0\n"
          "overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0\n"
          "/dev/root /home ext4 rw 0 0\n"
          "/dev/vda2 /oldroot erofs ro 0 0\n")
    class St: f_blocks, f_bfree, f_bavail, f_frsize, f_files, f_ffree = 1000, 400, 300, 4096, 200, 50
    seen = []
    monkeypatch.setattr(host.os, "statvfs", lambda p: seen.append(p) or St)
    fs = host.read_filesystems(str(tmp_path), "/host/root")
    assert [f["mountpoint"] for f in fs] == ["/", "/mnt/data"]
    assert seen == ["/host/root/", "/host/root/mnt/data"]
    assert fs[0] == {"mountpoint": "/", "device": "/dev/root", "fstype": "ext4",
                          "total_bytes": 4_096_000, "used_bytes": 2_457_600,
                          "free_bytes": 1_228_800, "usage_percent": 66.7,
                          "inodes_total": 200, "inodes_used": 150, "inodes_usage_percent": 75.0}


def test_filesystem_without_inode_limit(tmp_path, monkeypatch):
    write(tmp_path / "1/mounts", "/dev/sda1 / btrfs rw 0 0\n")
    class St: f_blocks, f_bfree, f_bavail, f_frsize, f_files, f_ffree = 1000, 400, 300, 4096, 0, 0
    monkeypatch.setattr(host.os, "statvfs", lambda p: St)
    fs = host.read_filesystems(str(tmp_path), "/")
    assert (fs[0]["inodes_total"], fs[0]["inodes_usage_percent"]) == (None, None)


def test_disk_counters_whole_disks_only(tmp_path):
    write(tmp_path / "proc/diskstats",
          "   8       0 sda 100 0 2000 50 200 0 4000 80 0 120 130 0 0 0 0\n"
          "   8       1 sda1 90 0 1800 40 150 0 3000 70 0 100 110 0 0 0 0\n"
          "   7       0 loop0 1 0 8 0 0 0 0 0 0 1 1 0 0 0 0\n"
          " 259       0 nvme0n1 10 0 16 1 20 0 32 2 0 7 3 0 0 0 0\n")
    for d in ("sda", "loop0", "nvme0n1"):
        (tmp_path / "sys/block" / d).mkdir(parents=True)
    got = host.read_disk_counters(str(tmp_path / "proc"), str(tmp_path / "sys"))
    assert got == {"sda": {"read_bytes": 2000 * 512, "write_bytes": 4000 * 512, "busy_ms": 120},
                   "nvme0n1": {"read_bytes": 16 * 512, "write_bytes": 32 * 512, "busy_ms": 7}}
    assert host.read_disk_counters(str(tmp_path / "missing"), str(tmp_path / "sys")) is None


def test_services_from_the_cgroup_tree(tmp_path):
    root = tmp_path / "fs/cgroup/system.slice"
    write(root / "nginx.service/cgroup.events", "populated 1\nfrozen 0\n")
    write(root / "backup.service/cgroup.events", "populated 0\nfrozen 0\n")
    write(root / "system-getty.slice/getty@tty1.service/cgroup.events", "populated 1\n")
    got = host.read_services(str(tmp_path), ("nginx", "backup.service", "getty@tty1", "missing"))
    assert got == [{"name": "nginx", "running": True}, {"name": "backup.service", "running": False},
                   {"name": "getty@tty1", "running": True}, {"name": "missing", "running": False}]
    assert host.read_services(str(tmp_path / "none"), ("nginx",)) is None
    assert host.read_services(str(tmp_path / "none"), ()) == []


def test_service_names_with_dots_get_the_service_suffix():
    assert host.unit_name("worker@a.example") == "worker@a.example.service"
    assert host.unit_name("nginx") == "nginx.service"
    assert host.unit_name("backup.timer") == "backup.timer"
    assert host.unit_name("data.mount") == "data.mount"


def test_services_in_custom_slices(tmp_path):
    cg = tmp_path / "fs/cgroup"
    (cg / "system.slice").mkdir(parents=True)
    write(cg / "workload.slice/nginx.service/cgroup.events", "populated 1\n")
    write(cg / "workload.slice/workload-web.slice/worker@a.example.service/cgroup.events", "populated 1\n")
    got = host.read_services(str(tmp_path), ("nginx", "worker@a.example"))
    assert got == [{"name": "nginx", "running": True}, {"name": "worker@a.example", "running": True}]


def test_services_on_cgroup_v1(tmp_path):
    write(tmp_path / "fs/cgroup/systemd/system.slice/nginx.service/tasks", "42\n")
    assert host.read_services(str(tmp_path), ("nginx",)) == [{"name": "nginx", "running": True}]


def test_watched_processes_by_comm(tmp_path):
    for pid, comm in ((1, "systemd"), (20, "postgres"), (21, "postgres"), (30, "averyveryverylongname")):
        write(tmp_path / str(pid) / "comm", comm + "\n")
    got = host.read_watched_processes(str(tmp_path), ("postgres", "averyveryverylongname-x", "redis"))
    assert got == [{"name": "postgres", "count": 2}, {"name": "averyveryverylongname-x", "count": 0},
                   {"name": "redis", "count": 0}]


def test_filesystems_unreadable_mounts_is_none(tmp_path):
    assert host.read_filesystems(str(tmp_path), "/") is None


def _tcp(tmp_path, tcp, tcp6=None):
    write(tmp_path / "1/net/tcp", "hdr\n" + "".join(f"   0: 0100007F:0035 00000000:0000 {st} 0:0 0:0 0 0\n" for st in tcp))
    if tcp6 is not None:
        write(tmp_path / "1/net/tcp6", "hdr\n" + "".join(f"   0: 0:0 0:0 {st} 0:0 0:0 0 0\n" for st in tcp6))


def test_tcp_states_zaehlt_zustaende(tmp_path):
    _tcp(tmp_path, ["01", "01", "0A", "06"], ["0A", "08", "02"])
    assert host.read_tcp_states(str(tmp_path), 1) == {
        "established": 2, "listen": 2, "time_wait": 1, "close_wait": 1, "other": 1}


def test_tcp_states_nur_tcp4_lesbar(tmp_path):
    _tcp(tmp_path, ["01", "0A"])
    assert host.read_tcp_states(str(tmp_path), 1) == {
        "established": 1, "listen": 1, "time_wait": 0, "close_wait": 0, "other": 0}


def test_tcp_states_nicht_lesbar(tmp_path):
    assert host.read_tcp_states(str(tmp_path), 1) is None


def test_tcp_states_gibt_keine_adressen_zurueck(tmp_path):
    _tcp(tmp_path, ["01"])
    r = host.read_tcp_states(str(tmp_path), 1)
    assert set(r) == {"established", "listen", "time_wait", "close_wait", "other"}
    assert all(type(v) is int for v in r.values())
