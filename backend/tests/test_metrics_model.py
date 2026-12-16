from moni.metrics_model import Sample, flatten
from test_prometheus import FULL, SNAP


def test_flatten_matches_render():
    out = flatten(SNAP)
    assert Sample("moni_host_cpu_usage_percent", (), 12.5) in out
    assert Sample("moni_filesystem_size_bytes",
                  (("mountpoint", "/"), ("device", "/dev/root"), ("fstype", "ext4")), 4096000) in out
    assert Sample("moni_snapshot_timestamp_seconds", (), 1793793600) in out
    assert all(s.value is not None for s in out)


def test_flatten_bools_and_unknown_health():
    out = flatten(FULL)
    assert Sample("moni_container_up", (("name", "b"), ("image", "j"), ("status", "exited")), 0) in out
    assert Sample("moni_container_healthy", (("name", "b"),), 0) in out
    assert not [s for s in out if s.name == "moni_container_healthy" and s.labels == (("name", "c"),)]


def test_flatten_tolerates_missing_blocks():
    out = flatten({"timestamp": "2026-11-04T12:00:00Z", "host": None, "containers": None, "docker": None})
    assert [s.name for s in out] == ["moni_snapshot_timestamp_seconds"]


def test_flatten_netzwerk_zaehler():
    n = {"interface": "eth0", "rx_bytes": 1, "tx_bytes": 2, "rx_packets": 3, "tx_packets": 4,
         "rx_errors": 5, "tx_errors": 6, "rx_dropped": 7, "tx_dropped": 8}
    out = flatten({"timestamp": "2026-11-04T12:00:00Z", "host": {"network": [n]},
                   "containers": [{"name": "web", "rx_bytes": 5, "tx_bytes": 7}]})
    for m, v in (("receive_packets", 3), ("transmit_packets", 4), ("receive_errors", 5),
                 ("transmit_errors", 6), ("receive_drops", 7), ("transmit_drops", 8)):
        assert Sample(f"moni_network_{m}", (("interface", "eth0"),), v) in out
    assert Sample("moni_container_network_receive_bytes", (("name", "web"),), 5) in out
    assert Sample("moni_container_network_transmit_bytes", (("name", "web"),), 7) in out


def test_flatten_ohne_neue_felder():
    out = flatten({"timestamp": "2026-11-04T12:00:00Z",
                   "host": {"network": [{"interface": "eth0", "rx_bytes": 1, "tx_bytes": 2}]},
                   "containers": [{"name": "web"}]})
    names = {s.name for s in out}
    assert names == {"moni_network_receive_bytes", "moni_network_transmit_bytes",
                     "moni_container_up", "moni_snapshot_timestamp_seconds"}


def test_flatten_tcp():
    t = {"established": 1, "listen": 2, "time_wait": 3, "close_wait": 4, "other": 5}
    out = flatten({"timestamp": "2026-11-04T12:00:00Z", "host": {"tcp": t}, "containers": [{"name": "web", "tcp": t}]})
    for st, v in t.items():
        assert Sample("moni_tcp_connections", (("state", st),), v) in out
        assert Sample("moni_container_tcp_connections", (("name", "web"), ("state", st)), v) in out


def test_flatten_disks_inodes_services_processes():
    out = flatten({"timestamp": "2026-11-04T12:00:00Z", "host": {
        "filesystems": [{"mountpoint": "/", "device": "sda1", "fstype": "ext4", "inodes_usage_percent": 42.0}],
        "disks": [{"device": "sda", "read_bytes": 1, "write_bytes": 2, "busy_percent": 7.5}],
        "services": [{"name": "nginx", "running": False}], "watched_processes": [{"name": "postgres", "count": 3}]}})
    lab = (("mountpoint", "/"), ("device", "sda1"), ("fstype", "ext4"))
    assert Sample("moni_filesystem_inodes_usage_percent", lab, 42.0) in out
    assert Sample("moni_disk_busy_percent", (("device", "sda"),), 7.5) in out
    assert Sample("moni_disk_write_bytes", (("device", "sda"),), 2) in out
    assert Sample("moni_service_up", (("service", "nginx"),), 0) in out
    assert Sample("moni_process_count", (("process", "postgres"),), 3) in out
