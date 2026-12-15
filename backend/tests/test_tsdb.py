from datetime import datetime, timezone

import pytest

from moni.config import Settings
from moni.manager import db, tsdb
from moni.manager.servers import ServerStore
from moni.secretbox import SecretBox, generate_key
from moni.timeutil import iso

T = 1793793600  # 2026-11-04T12:00:00Z


@pytest.fixture
def settings(tmp_path):
    return Settings.from_env({"MONI_ROLE": "manager", "MONI_SECRET_KEY": generate_key(), "MONI_DATA_DIR": str(tmp_path)})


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


def snap(ts, cpu):
    return {"schema_version": 1, "timestamp": iso(datetime.fromtimestamp(ts, timezone.utc)),
            "host": {"cpu": {"usage_percent": cpu}}, "containers": [], "docker": {"reachable": True}}


M = "moni_host_cpu_usage_percent"


def test_write_is_idempotent(conn, sid):
    assert tsdb.write_snapshots(conn, sid, [snap(T, 10.0), snap(T + 15, 20.0)]) == T + 15
    tsdb.write_snapshots(conn, sid, [snap(T + 15, 99.0)])  # duplicate -> ignored
    r = tsdb.query(conn, sid, M, T, T + 60, "raw")
    assert r["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0], ["2026-11-04T12:00:15Z", 20.0]]


def test_write_skips_bad_timestamp_and_timestamp_metric(conn, sid):
    bad = [{"host": {}}, {"timestamp": "unsinn"}, {"timestamp": "2026-11-04T12:00:00"}]
    assert tsdb.write_snapshots(conn, sid, bad) is None
    tsdb.write_snapshots(conn, sid, [snap(T, 1.0)])
    assert tsdb.query(conn, sid, "moni_snapshot_timestamp_seconds", T, T + 10, "raw")["series"] == []


def test_write_duplicate_labels_first_wins(conn, sid):
    s = snap(T, 1.0)
    s["containers"] = [{"name": "web", "cpu_percent": 5.0}, {"name": "web", "cpu_percent": 9.0}]
    tsdb.write_snapshots(conn, sid, [s])
    r = tsdb.query(conn, sid, "moni_container_cpu_usage_percent", T, T + 10, "raw")
    assert r["series"][0]["points"][0][1] == 5.0


def test_rollup_only_complete_buckets(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T + i * 15, v) for i, v in enumerate([10.0, 20.0, 30.0, 40.0, 50.0])])
    tsdb.rollup(conn, now=T + 70)  # minute T is complete, minute T+60 is not
    r = tsdb.query(conn, sid, M, T, T + 120, "1m")
    assert r["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0, 25.0, 40.0]]
    tsdb.rollup(conn, now=T + 3600 + 5)  # hour T complete
    h = tsdb.query(conn, sid, M, T, T + 7200, "1h")
    assert h["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0, 30.0, 50.0]]


def test_rollup_late_point_updates_bucket(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T, 10.0)])
    tsdb.rollup(conn, now=T + 3600 + 5)
    tsdb.write_snapshots(conn, sid, [snap(T + 30, 30.0)])  # straggler
    tsdb.rollup(conn, now=T + 3600 + 10)
    assert tsdb.query(conn, sid, M, T, T + 60, "1m")["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0, 20.0, 30.0]]
    assert tsdb.query(conn, sid, M, T, T + 3600, "1h")["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0, 20.0, 30.0]]


def test_hour_avg_is_count_weighted(conn, sid):
    # minute 0: 3 points (avg 10), minute 1: 1 point (50) -> weighted 20, not 30
    tsdb.write_snapshots(conn, sid, [snap(T, 10.0), snap(T + 15, 10.0), snap(T + 30, 10.0), snap(T + 60, 50.0)])
    tsdb.rollup(conn, now=T + 3600 + 5)
    assert tsdb.query(conn, sid, M, T, T + 60, "1h")["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0, 20.0, 50.0]]


def test_prune(conn, sid, settings):
    tsdb.write_snapshots(conn, sid, [snap(T, 1.0), snap(T + 49 * 3600, 2.0)])
    tsdb.prune(conn, now=T + 49 * 3600, settings=settings)  # 48 h Rohdaten
    r = tsdb.query(conn, sid, M, T - 10, T + 50 * 3600, "raw")
    assert [p[1] for p in r["series"][0]["points"]] == [2.0]


@pytest.mark.parametrize("span,res", [(6 * 3600, "raw"), (6 * 3600 + 1, "1m"), (7 * 86400, "1m"), (7 * 86400 + 1, "1h")])
def test_pick_resolution(span, res):
    assert tsdb.pick_resolution(T, T + span) == res


def test_query_errors_and_empty(conn, sid):
    with pytest.raises(ValueError):
        tsdb.query(conn, sid, "x", T + 10, T)
    with pytest.raises(ValueError):
        tsdb.query(conn, sid, "x", T, T + 10, "5m")
    assert tsdb.query(conn, sid, "unbekannt", T, T + 10)["series"] == []


def test_label_filter_and_list_series(conn, sid):
    s = snap(T, 1.0)
    s["containers"] = [{"name": "web", "image": "i", "status": "running", "health": "none", "cpu_percent": 5.0},
                       {"name": "db", "image": "i", "status": "running", "health": "none", "cpu_percent": 7.0}]
    tsdb.write_snapshots(conn, sid, [s])
    r = tsdb.query(conn, sid, "moni_container_cpu_usage_percent", T, T + 10, "raw", {"name": "db"})
    assert [x["labels"]["name"] for x in r["series"]] == ["db"] and r["series"][0]["points"][0][1] == 7.0
    assert {"metric": "moni_container_cpu_usage_percent", "labels": {"name": "web"}} in tsdb.list_series(conn, sid)


def _count(conn, table, sid_):
    return conn.execute(f"SELECT COUNT(*) FROM {table} s JOIN series x ON x.id=s.series_id WHERE x.server_id=? AND x.name=?", (sid_, M)).fetchone()[0]


def test_backfill_after_long_outage_is_rolled_up(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T, 1.0)])
    tsdb.rollup(conn, now=T + 120)
    for now in range(T + 420, T + 110 * 60 + 300, 300):  # outage: downsampling keeps running empty
        tsdb.rollup(conn, now=now)
    tsdb.write_snapshots(conn, sid, [snap(T + 60 * i, float(i)) for i in range(1, 111)])  # backfill
    tsdb.rollup(conn, now=T + 7200 + 5)
    assert _count(conn, "samples_1m", sid) == 111
    h = conn.execute("SELECT h.ts, h.count FROM samples_1h h JOIN series x ON x.id=h.series_id WHERE x.name=? ORDER BY h.ts", (M,)).fetchall()
    assert [tuple(r) for r in h] == [(T, 60), (T + 3600, 51)]


def test_rollup_and_prune_use_no_table_scan(conn, sid, settings):
    stmts = [(tsdb._rollup_sql(size, src, dst, agg), (0, 10)) for _, size, src, dst, agg in tsdb._ROLLUPS]
    stmts += [(tsdb._prune_sql(t), (0,)) for t in ("samples_raw", "samples_1m", "samples_1h")]
    for sql, params in stmts:
        plan = " | ".join(r[3] for r in conn.execute("EXPLAIN QUERY PLAN " + sql, params))
        print(plan)
        assert "SCAN samples_" not in plan and "SEARCH" in plan


def test_auto_falls_back_to_coarser_resolution(conn, sid, settings):
    tsdb.write_snapshots(conn, sid, [snap(T, 5.0)])
    tsdb.rollup(conn, now=T + 120)
    tsdb.prune(conn, now=T + 3 * 86400, settings=settings)  # raw data gone, minute values there
    r = tsdb.query(conn, sid, M, T - 100, T + 3600, "auto")
    assert r["resolution"] == "1m" and r["series"][0]["points"] == [["2026-11-04T12:00:00Z", 5.0, 5.0, 5.0]]


def test_auto_falls_back_to_finer_resolution_right_after_install(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T + 60 * i, float(i)) for i in range(3)])  # raw data only, not downsampled yet
    r = tsdb.query(conn, sid, M, T - 86400 + 200, T + 200, "auto")  # 24 h -> 1m is empty
    assert r["resolution"] == "raw" and len(r["series"][0]["points"]) == 3
    tsdb.rollup(conn, now=T + 300)  # minute values there, hour values not yet
    r = tsdb.query(conn, sid, M, T - 30 * 86400 + 200, T + 200, "auto")  # 30 days -> 1h empty, next finer first
    assert r["resolution"] == "1m"


def test_auto_without_any_data_keeps_picked_resolution(conn, sid):
    r = tsdb.query(conn, sid, M, T - 86400, T, "auto")
    assert r == {"resolution": "1m", "step_seconds": None, "series": []}


def test_prune_removes_orphan_series(conn, sid, settings):
    a = snap(T, 1.0)
    a["containers"] = [{"name": "alt", "cpu_percent": 3.0}]
    tsdb.write_snapshots(conn, sid, [a, snap(T + 49 * 3600, 2.0)])
    tsdb.prune(conn, now=T + 49 * 3600, settings=settings)
    assert [s["metric"] for s in tsdb.list_series(conn, sid)] == ["moni_docker_up", M]


def test_prune_minute_and_hour_boundaries(conn, sid, settings):
    tsdb.write_snapshots(conn, sid, [snap(T, 1.0)])
    sr = conn.execute("SELECT id FROM series").fetchone()[0]
    now = T + 400 * 86400
    for table, days in (("samples_1m", 30), ("samples_1h", 365)):
        for ts in (now - days * 86400 - 1, now - days * 86400):
            conn.execute(f"INSERT INTO {table} VALUES (?, ?, 1, 1, 1, 1)", (sr, ts))
    tsdb.prune(conn, now=now, settings=settings)
    assert conn.execute("SELECT ts FROM samples_1m").fetchall()[0][0] == now - 30 * 86400
    assert conn.execute("SELECT ts FROM samples_1h").fetchall()[0][0] == now - 365 * 86400
    assert _count(conn, "samples_1m", sid) == 1 and _count(conn, "samples_1h", sid) == 1


def test_non_finite_and_huge_values_skipped(conn, sid):
    s = snap(T, float("nan"))
    s["host"]["load"] = {"load1": float("inf"), "load5": 10 ** 400, "load15": 2.0}
    assert tsdb.write_snapshots(conn, sid, [s]) == T
    assert [x["metric"] for x in tsdb.list_series(conn, sid)] == ["moni_docker_up", "moni_host_load15"]


def test_values_beyond_int64_skipped_and_query_never_non_finite(conn, sid):  # Final 1
    assert tsdb.write_snapshots(conn, sid, [snap(T, 1.7e308), snap(T + 15, -2.0 ** 64), snap(T + 30, 2.0 ** 63)]) == T + 30
    assert [p[1] for p in tsdb.query(conn, sid, M, T, T + 60, "raw")["series"][0]["points"]] == [2.0 ** 63]
    sr = conn.execute("SELECT id FROM series WHERE server_id=? AND name=?", (sid, M)).fetchone()[0]
    conn.execute("INSERT INTO samples_1m VALUES (?, ?, ?, ?, ?, ?)", (sr, T, float("-inf"), float("inf"), float("inf"), 2))
    assert tsdb.query(conn, sid, M, T, T + 60, "1m")["series"][0]["points"] == [["2026-11-04T12:00:00Z", None, None, None]]


def test_max_points_thins_raw_to_min_avg_max(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T + i * 15, float(i)) for i in range(40)])  # 10 minutes
    r = tsdb.query(conn, sid, M, T, T + 599, "raw", max_points=10)
    pts = r["series"][0]["points"]
    assert r["step_seconds"] == 60 and len(pts) == 10
    assert pts[0] == ["2026-11-04T12:00:00Z", 0.0, 1.5, 3.0]
    assert pts[-1] == ["2026-11-04T12:09:00Z", 36.0, 37.5, 39.0]


def test_max_points_keeps_peaks_and_weights_by_count(conn, sid):
    # minute 0: 3 points of 10, minute 1: one spike of 90 -> 2-minute bucket: min 10, weighted avg 30, max 90
    tsdb.write_snapshots(conn, sid, [snap(T, 10.0), snap(T + 15, 10.0), snap(T + 30, 10.0), snap(T + 60, 90.0)]
                         + [snap(T + 120 + i * 60, 20.0) for i in range(18)])
    tsdb.rollup(conn, now=T + 3600)
    r = tsdb.query(conn, sid, M, T, T + 1199, "1m", max_points=10)
    assert r["step_seconds"] == 120
    assert r["series"][0]["points"][0] == ["2026-11-04T12:00:00Z", 10.0, 30.0, 90.0]


def test_max_points_bucket_is_multiple_of_resolution(conn, sid):
    assert tsdb._bucket(T, T + 7 * 86400, "1m", 800) % 60 == 0
    assert tsdb._bucket(T, T + 365 * 86400, "1h", 800) % 3600 == 0
    assert (7 * 86400) // tsdb._bucket(T, T + 7 * 86400, "1m", 800) <= 800


def test_max_points_leaves_small_ranges_untouched(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T, 10.0), snap(T + 15, 20.0)])
    r = tsdb.query(conn, sid, M, T, T + 60, "raw", max_points=800)
    assert r["step_seconds"] is None
    assert r["series"][0]["points"] == [["2026-11-04T12:00:00Z", 10.0], ["2026-11-04T12:00:15Z", 20.0]]
    assert tsdb.query(conn, sid, M, T, T + 60, "raw")["step_seconds"] is None


def test_max_points_with_auto_fallback(conn, sid):
    tsdb.write_snapshots(conn, sid, [snap(T + i * 60, 5.0) for i in range(60)])
    r = tsdb.query(conn, sid, M, T, T + 7 * 86400, max_points=100)  # picks 1m, nothing rolled up -> 1h empty -> raw
    assert r["resolution"] == "raw" and r["step_seconds"] % 1 == 0
    assert 0 < len(r["series"][0]["points"]) <= 100
