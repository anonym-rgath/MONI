"""Windows measurement with a fake psutil: the same field shapes as on Linux, without a Windows machine."""
from types import SimpleNamespace as NS

import pytest

from moni import collector
from moni.collect import host, host_windows
from moni.config import Settings

GB = 1024**3


class FakePsutil:
    def __init__(self, idle=700.0, busy=200.0):
        self.idle, self.busy = idle, busy

    def cpu_times(self):
        return NS(user=self.busy, system=100.0, idle=self.idle, interrupt=0.0, dpc=0.0)

    def cpu_freq(self):
        return NS(current=2900.0, min=0.0, max=2900.0)

    def virtual_memory(self):
        return NS(total=16 * GB, available=12 * GB)

    def swap_memory(self):
        return NS(total=4 * GB, used=1 * GB)

    def boot_time(self):
        return 0.0

    def pids(self):
        return [0, 4, 512, 1024]

    def net_io_counters(self, pernic):
        assert pernic is True
        c = dict(bytes_recv=1000, packets_recv=10, errin=0, dropin=1, bytes_sent=2000, packets_sent=20, errout=0, dropout=0)
        idle = dict.fromkeys(c, 0)
        return {"Ethernet": NS(**c), "Loopback Pseudo-Interface 1": NS(**c), "Bluetooth Network Connection": NS(**idle)}

    def net_if_stats(self):
        return {"Ethernet": NS(isup=True), "Loopback Pseudo-Interface 1": NS(isup=True),
                "Bluetooth Network Connection": NS(isup=False)}

    def net_connections(self, kind):
        assert kind == "tcp"
        return [NS(status="ESTABLISHED"), NS(status="ESTABLISHED"), NS(status="LISTEN"), NS(status="SYN_SENT")]

    def disk_partitions(self, all):
        return [NS(device="C:\\", mountpoint="C:\\", fstype="NTFS", opts="rw,fixed"),
                NS(device="D:\\", mountpoint="D:\\", fstype="CDFS", opts="ro,cdrom"),
                NS(device="E:\\", mountpoint="E:\\", fstype="", opts="removable"),
                NS(device="F:\\", mountpoint="F:\\", fstype="NTFS", opts="rw,fixed")]

    def disk_io_counters(self, perdisk):
        return {"PhysicalDrive0": NS(read_bytes=1000, write_bytes=2000, read_time=30, write_time=40)}

    def win_service_get(self, name):
        if name == "missing":
            raise LookupError("no such service")
        return NS(status=lambda: "running" if name == "W3SVC" else "stopped")

    def process_iter(self, attrs):
        return [NS(info={"name": n}) for n in ("sqlservr.exe", "SQLSERVR.EXE", "explorer.exe")]

    def disk_usage(self, mountpoint):
        if mountpoint == "F:\\":
            raise PermissionError("locked")
        return NS(total=100 * GB, used=60 * GB, free=40 * GB)


class Broken:
    def __getattr__(self, name):
        def fail(*a, **k):
            raise OSError("access denied")
        return fail


def test_host_measurement_has_the_linux_shape():
    raw = host_windows.read_host(FakePsutil())
    h = raw["host"]
    assert raw["cpu_times"] == (700.0, 1000.0)
    assert h["memory"]["total_bytes"] == 16 * GB and h["memory"]["used_bytes"] == 4 * GB
    assert h["memory"]["usage_percent"] == 25.0 and h["memory"]["swap_percent"] == 25.0
    assert h["cpu_info"]["frequency_mhz"] == 2900 and h["process_count"] == 4
    assert h["uptime_seconds"] > 0 and h["os"]["family"] == "windows"
    assert raw["disks"] == {"PhysicalDrive0": {"read_bytes": 1000, "write_bytes": 2000, "busy_ms": 70}}

    assert h["load"]["available"] is False and h["temperature"]["available"] is False
    assert raw["unsupported"] == {"load", "temperature"}


def test_cpu_percent_from_two_readings():
    a = host_windows.read_cpu_times(FakePsutil(idle=700.0, busy=200.0))
    b = host_windows.read_cpu_times(FakePsutil(idle=750.0, busy=250.0))
    assert host.cpu_percent(a, b) == 50.0


def test_network_without_loopback_and_unused_adapters():
    net = host_windows.read_net_counters(FakePsutil())
    assert list(net) == ["Ethernet"]
    assert net["Ethernet"] == {"rx_bytes": 1000, "rx_packets": 10, "rx_errors": 0, "rx_dropped": 1,
                               "tx_bytes": 2000, "tx_packets": 20, "tx_errors": 0, "tx_dropped": 0}


def test_tcp_states_counted():
    assert host_windows.read_tcp_states(FakePsutil()) == {
        "established": 2, "listen": 1, "time_wait": 0, "close_wait": 0, "other": 1}


def test_drives_without_cd_empty_and_unreadable():
    fs = host_windows.read_filesystems(FakePsutil())
    assert [f["mountpoint"] for f in fs] == ["C:\\"]
    assert fs[0]["fstype"] == "NTFS" and fs[0]["usage_percent"] == 60.0 and fs[0]["free_bytes"] == 40 * GB


def test_errors_never_raise():
    raw = host_windows.read_host(Broken())
    h = raw["host"]
    assert raw["cpu_times"] is None and raw["net"] is None
    assert h["memory"]["available"] is False and h["filesystems"] is None and h["tcp"] is None
    assert h["process_count"] is None and h["uptime_seconds"] is None and h["cpu_info"]["frequency_mhz"] is None


@pytest.mark.parametrize(("values", "expected"), [
    ({"ProductName": "Windows Server 2022 Standard", "DisplayVersion": "21H2", "CurrentBuild": "20348"},
     "Windows Server 2022 Standard (21H2)"),
    ({"ProductName": "Windows 10 Pro", "DisplayVersion": "24H2", "CurrentBuild": "26100"}, "Windows 11 Pro (24H2)"),
    ({"ProductName": "Windows 10 Pro", "DisplayVersion": "22H2", "CurrentBuild": "19045"}, "Windows 10 Pro (22H2)"),
    ({"ProductName": "Windows Server 2016 Standard"}, "Windows Server 2016 Standard"),
    ({}, None),
])
def test_os_name(values, expected):
    assert host_windows.os_name(values) == expected


def test_linux_os_release(tmp_path):
    (tmp_path / "os-release").write_text('NAME="Debian GNU/Linux"\nPRETTY_NAME="Debian GNU/Linux 13 (trixie)"\n')
    assert host.read_os(str(tmp_path)) == {"family": "linux", "name": "Debian GNU/Linux 13 (trixie)"}
    assert host.read_os(str(tmp_path / "missing")) == {"family": "linux", "name": None}


def test_snapshot_on_windows_has_no_platform_warnings(monkeypatch):
    """No load average and no temperature are no fault on Windows; with Docker off there is no Docker part either."""
    s = Settings.from_env({"DOCKER_API_BASE": "off"})
    monkeypatch.setattr(collector, "read_host", lambda _s: host_windows.read_host(FakePsutil()))
    c = collector.Collector(s)
    first = c.collect_once()
    assert first["docker"] is None and first["containers"] == []
    assert first["warnings"] == ["CPU load cannot be computed yet"]
    assert first["host"]["os"]["family"] == "windows"
    assert first["host"]["filesystems"][0]["mountpoint"] == "C:\\"


def test_docker_off_on_linux_has_no_docker_warning(tmp_path):
    s = Settings.from_env({"DOCKER_API_BASE": "off", "HOST_PROC": str(tmp_path), "HOST_SYS": str(tmp_path),
                           "HOST_ETC": str(tmp_path), "HOST_ROOT": str(tmp_path)})
    raw = collector.read_raw(s, None)
    assert raw["docker"] is None and raw["containers"] == []
    snap = collector.derive(None, raw)
    assert "Docker API unreachable" not in snap["warnings"] and "Load average not readable" in snap["warnings"]
    assert snap["docker"] is None


def test_windows_defaults(monkeypatch):
    from moni import config
    monkeypatch.setattr(config, "_WINDOWS", True)
    s = Settings.from_env({"ProgramData": "C:\\ProgramData"})
    assert s.docker_api_base == "off"
    assert s.data_dir.startswith("C:\\ProgramData") and s.data_dir.endswith("agent")
    assert s.checks_dir.startswith("C:\\ProgramData") and s.checks_dir.endswith("checks")


def test_services_and_processes_on_windows():
    raw = host_windows.read_host(FakePsutil(), services=("W3SVC", "Spooler", "missing"), processes=("sqlservr", "nginx.exe"))
    assert raw["host"]["services"] == [{"name": "W3SVC", "running": True}, {"name": "Spooler", "running": False},
                                       {"name": "missing", "running": False}]
    assert raw["host"]["watched_processes"] == [{"name": "sqlservr", "count": 2}, {"name": "nginx.exe", "count": 0}]
