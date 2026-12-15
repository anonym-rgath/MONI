from datetime import datetime, timezone

import pytest

from moni.manager import db, insights, tsdb
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

T = 1793793600  # 2026-11-04T12:00:00Z
GB = 1024 ** 3


@pytest.fixture
def conn(tmp_path):
    p = tmp_path / "moni.db"
    db.migrate(p)
    c = db.connect(p)
    yield c
    c.close()


@pytest.fixture
def sid(conn):
    return ServerStore(conn, SecretBox(generate_key())).add("sau", "https://moni.example.org", "tok").id


def snap(ts, cpu=5.0, used=None, size=100 * GB):
    s = {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)), "host": {"cpu": {"usage_percent": cpu}}}
    if used is not None:
        s["host"]["filesystems"] = [{"mountpoint": "/var", "total_bytes": size, "used_bytes": used, "usage_percent": used / size * 100}]
    return s


def test_coverage_counts_minutes_per_quarter_hour_from_rollup_and_raw(conn, sid):
    # 12:00–12:29 every 15 s, then nothing; 13:05 one sample
    tsdb.write_snapshots(conn, sid, [snap(T + i * 15) for i in range(120)] + [snap(T + 3900)])
    tsdb.rollup(conn, T + 1800)  # only the first 30 minutes rolled up, 13:05 still raw
    assert insights.coverage(conn, sid, T, T + 7200) == [
        ["2026-11-04T12:00:00Z", 15], ["2026-11-04T12:15:00Z", 15], ["2026-11-04T13:00:00Z", 1]]


def test_coverage_does_not_count_a_minute_twice(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T + i * 15) for i in range(8)])
    tsdb.rollup(conn, T + 600)  # minutes exist in both raw and 1m
    assert insights.coverage(conn, sid, T, T + 3600) == [["2026-11-04T12:00:00Z", 2]]


def test_coverage_without_data_is_empty(conn, sid):
    assert insights.coverage(conn, sid, T, T + 3600) == []


def test_coverage_falls_back_to_uptime(conn, sid):
    tsdb.write_snapshots(conn, sid, [{"timestamp": iso(datetime.fromtimestamp(T, timezone.utc)), "host": {"uptime_seconds": 5}}])
    assert insights.coverage(conn, sid, T, T + 3600) == [["2026-11-04T12:00:00Z", 1]]


def _hourly(conn, sid, hours, used_at):
    tsdb.write_snapshots(conn, sid, [snap(T + h * 3600, used=used_at(h)) for h in range(hours)])
    tsdb.rollup(conn, T + hours * 3600 + 3600)


def test_forecast_linear_growth(conn, sid):
    # 50 GB used, +1 GB per day, 100 GB size -> about 50 days left after 3 days of data
    _hourly(conn, sid, 72, lambda h: 50 * GB + h * GB / 24)
    now = T + 72 * 3600
    [fs] = insights.forecast(conn, sid, now)
    assert fs["mountpoint"] == "/var" and fs["enough_data"] is True
    assert fs["growth_bytes_per_day"] == pytest.approx(GB, rel=0.01)
    assert fs["days_until_full"] == pytest.approx((50 - 71 / 24), abs=0.2)
    assert fs["full_at"] is not None and fs["percent"] == pytest.approx(52.96, abs=0.1)


def test_forecast_shrinking_or_flat_has_no_date(conn, sid):
    _hourly(conn, sid, 72, lambda h: 50 * GB - h * GB / 100)
    [fs] = insights.forecast(conn, sid, T + 72 * 3600)
    assert fs["enough_data"] is True and fs["growth_bytes_per_day"] < 0
    assert fs["days_until_full"] is None and fs["full_at"] is None


def test_forecast_needs_two_days(conn, sid):
    _hourly(conn, sid, 30, lambda h: 50 * GB + h * GB)
    [fs] = insights.forecast(conn, sid, T + 30 * 3600)
    assert fs["enough_data"] is False and fs["days_until_full"] is None and fs["growth_bytes_per_day"] is None
    assert fs["used_bytes"] == 50 * GB + 29 * GB  # latest raw value


def test_forecast_ignores_data_older_than_the_window(conn, sid):
    # a big jump 20 days ago, flat since: the window sees no growth
    tsdb.write_snapshots(conn, sid, [snap(T - 20 * 86400, used=10 * GB)])
    _hourly(conn, sid, 72, lambda h: 60 * GB)
    [fs] = insights.forecast(conn, sid, T + 72 * 3600)
    assert fs["growth_bytes_per_day"] == 0 and fs["days_until_full"] is None


def test_forecast_only_for_mounted_file_systems(conn, sid):
    # /var moved from sda1 to sdb1: the old series keeps its history but gets no forecast
    old = {"mountpoint": "/var", "device": "/dev/sda1", "fstype": "ext4", "total_bytes": 10 * GB, "used_bytes": 9 * GB, "usage_percent": 90.0}
    new = {**old, "device": "/dev/sdb1", "total_bytes": 100 * GB, "used_bytes": 20 * GB, "usage_percent": 20.0}
    base = {"schema_version": 1, "host": {"cpu": {"usage_percent": 1.0}}}
    stamp = lambda ts: iso(datetime.fromtimestamp(ts, timezone.utc))
    tsdb.write_snapshots(conn, sid, [{**base, "timestamp": stamp(T), "host": {"filesystems": [old]}},
                                     {**base, "timestamp": stamp(T + 60), "host": {"filesystems": [new]}}])
    current = {**base, "timestamp": stamp(T + 60), "host": {"filesystems": [new]}}
    import json
    conn.execute("UPDATE servers SET last_snapshot=? WHERE id=?", (json.dumps(current), sid))
    [fs] = insights.forecast(conn, sid, T + 120)
    assert fs["labels"]["device"] == "/dev/sdb1" and fs["percent"] == 20.0
