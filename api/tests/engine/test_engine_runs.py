"""End-to-end runs with real worker processes: policies, faults, recovery, stop."""

import pytest

from engine_helpers import assert_exactly_once, make_config, process_gone, wait_until, worker_state
from taskgrid.engine import EngineRun, FaultSpec, WorkloadSpec, run_blocking, run_serial

TIMEOUT = 60


def _events(result, kind):
    return [e for e in result.events if e["type"] == kind]


def _worker(result, worker_id):
    return next(w for w in result.workers if w["worker_id"] == worker_id)


def _start(config, units_per_ms, **kwargs):
    run = EngineRun(config, units_per_ms=units_per_ms, **kwargs)
    run.start()
    assert wait_until(lambda: run.status == "running", timeout=30)
    return run


@pytest.mark.parametrize("policy", ["round_robin", "least_loaded", "work_stealing"])
def test_policy_completes_every_job_exactly_once(policy, units_per_ms):
    config = make_config(policy, speeds=(1.0, 1.0, 0.5), size_dist="skewed")
    result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
    assert_exactly_once(result)
    assert result.metrics["duplicates"] == 0
    assert result.metrics["checksum"] == run_serial(config.workload, units_per_ms).checksum
    assert set(result.jobs[0]) == {"job_id", "kind", "units", "attempts", "submitted_ms", "started_ms",
                                   "completed_ms", "worker_id", "steals"}
    assert set(result.workers[0]) == {"worker_id", "speed", "pid", "completed", "busy_ms", "alive_ms",
                                      "final_state", "died_at_ms", "cause"}
    assert sum(w["completed"] for w in result.workers) == 40
    assert not any(e["type"].startswith("job.") for e in result.events)


def test_killed_worker_jobs_are_reassigned(units_per_ms):
    config = make_config("round_robin", count=60)
    config.faults = [FaultSpec(at_ms=80, action="kill", worker="W2")]
    result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
    assert_exactly_once(result)
    m = result.metrics
    assert m["failures"] == 1 and m["reassigned"] > 0
    assert m["detection_ms"] is not None and m["detection_ms"]["max"] < 500
    assert m["recovery_ms"] is not None
    assert m["checksum"] == run_serial(config.workload, units_per_ms).checksum
    w2 = _worker(result, "W2")
    assert (w2["final_state"], w2["cause"]) == ("dead", "killed")
    assert process_gone(w2["pid"])
    assert _events(result, "worker.dead")[0]["outstanding"] == m["reassigned"]
    assert any(j["attempts"] == 2 for j in result.jobs)


def test_hung_worker_is_declared_dead_and_fenced(units_per_ms):
    config = make_config("round_robin", count=90)
    config.heartbeat_ms, config.timeout_ms = 100, 500
    run = _start(config, units_per_ms)
    pid = next(w["pid"] for w in run.snapshot()["workers"] if w["id"] == "W2")
    run.hang_worker("W2")
    assert wait_until(lambda: worker_state(run, "W2") == "hung", timeout=2)
    assert wait_until(lambda: worker_state(run, "W2") == "dead", timeout=5)
    result = run.wait(TIMEOUT)
    assert_exactly_once(result)
    m = result.metrics
    assert m["failures"] == 1 and m["reassigned"] > 0
    assert 350 <= m["detection_ms"]["max"] <= 1000  # roughly timeout_ms (500)
    assert _worker(result, "W2")["cause"] == "timeout"
    assert process_gone(pid)  # fenced: the frozen process was terminated
    assert m["checksum"] == run_serial(config.workload, units_per_ms).checksum


def test_short_hang_recovers_without_failure(units_per_ms):
    config = make_config("least_loaded", count=60, arrival="stream", rate=60)
    config.heartbeat_ms, config.timeout_ms = 100, 2000
    config.faults = [FaultSpec(at_ms=100, action="hang", worker="W1", seconds=0.5)]
    result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
    assert_exactly_once(result)
    assert result.metrics["failures"] == 0
    assert _events(result, "worker.hung") and _events(result, "worker.suspect") and _events(result, "worker.recovered")


def test_work_stealing_moves_jobs_from_slow_worker(units_per_ms):
    config = make_config("work_stealing", speeds=(1.0, 1.0, 1.0, 0.25), count=60, size_dist="skewed")
    result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
    assert_exactly_once(result)
    m = result.metrics
    assert m["steals"] > 0 and m["stolen_jobs"] >= m["steals"]
    stolen = [j for j in result.jobs if j["steals"] > 0]
    assert len(stolen) >= 1 and all(j["completed_ms"] is not None for j in stolen)
    assert m["duplicates"] == 0
    assert _events(result, "steal")[0]["jobs"]
    assert m["checksum"] == run_serial(config.workload, units_per_ms).checksum


def test_least_loaded_beats_round_robin_with_one_slow_worker(units_per_ms):
    def makespan(policy):
        config = make_config(policy, speeds=(1.0, 1.0, 1.0, 0.2), kind="hash", count=120,
                             arrival="stream", rate=150)
        result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
        assert_exactly_once(result)
        return result.metrics["makespan_ms"]

    round_robin, least_loaded = makespan("round_robin"), makespan("least_loaded")
    assert least_loaded < 0.8 * round_robin


def test_least_loaded_beats_round_robin_on_a_burst(units_per_ms):
    """All jobs at t = 0: round robin splits them evenly, least loaded hands them out as workers free up."""
    def run(policy):
        config = make_config(policy, speeds=(1.0, 1.0, 1.0, 0.2), kind="hash", count=120, size_dist="uniform",
                             mean_units=20, arrival="burst", seed=3)
        result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
        assert_exactly_once(result)
        return result.metrics["makespan_ms"], _worker(result, "W4")["completed"]

    (rr_makespan, rr_slow), (ll_makespan, ll_slow) = run("round_robin"), run("least_loaded")
    assert rr_slow == 30  # a quarter of the jobs, whatever the speed
    assert ll_makespan < 0.7 * rr_makespan
    assert ll_slow <= 15


@pytest.mark.parametrize("seconds", [0.45, 0.5, 0.55])
def test_worker_waking_up_at_the_timeout_never_delivers_results(seconds, units_per_ms):
    """A freeze about as long as the timeout: the worker may wake up and send `done` just as it
    is declared dead. Those messages must be ignored, never accepted or counted as duplicates."""
    for attempt in range(2):
        config = make_config("round_robin", speeds=(1.0, 1.0, 1.0), kind="hash", count=300, size_dist="fixed",
                             mean_units=5, seed=attempt)
        config.heartbeat_ms, config.timeout_ms = 100, 500
        config.faults = [FaultSpec(at_ms=100, action="hang", worker="W2", seconds=seconds)]
        result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
        assert_exactly_once(result)
        assert result.metrics["duplicates"] == 0
        assert result.metrics["checksum"] == run_serial(config.workload, units_per_ms).checksum
        w2 = _worker(result, "W2")
        if w2["died_at_ms"] is None:
            continue  # woke up just in time: a recovery, not a failure
        credited = [j for j in result.jobs if j["worker_id"] == "W2"]
        assert all(j["completed_ms"] <= w2["died_at_ms"] for j in credited)
        assert w2["completed"] == len(credited)


def test_engine_clean_up_failure_still_finishes_the_run(units_per_ms, monkeypatch):
    def broken(self):
        raise RuntimeError("metrics exploded")

    monkeypatch.setattr(EngineRun, "_build_result", broken)
    run = _start(make_config("round_robin", count=20), units_per_ms)
    pids = [w["pid"] for w in run.snapshot()["workers"]]
    result = run.wait(TIMEOUT)
    assert result.status == "failed" and run.status == "failed"
    assert result.metrics["total"] == 20
    assert all(process_gone(pid) for pid in pids)


def test_serial_baseline_in_its_own_process_matches_and_cancels(units_per_ms):
    import threading
    import time

    from taskgrid.engine import SerialCancelled, run_serial_isolated

    spec = WorkloadSpec(kind="mixed", count=30, mean_units=5, seed=4)
    assert run_serial_isolated(spec, units_per_ms).checksum == run_serial(spec, units_per_ms).checksum
    cancel = threading.Event()
    threading.Timer(0.3, cancel.set).start()
    begin = time.monotonic()
    with pytest.raises(SerialCancelled):
        run_serial_isolated(WorkloadSpec(kind="hash", count=5000, mean_units=500), units_per_ms, cancel=cancel)
    assert time.monotonic() - begin < 5


def test_auto_restart_spawns_a_replacement(units_per_ms):
    config = make_config("work_stealing", speeds=(1.0, 1.0), count=100)
    config.auto_restart = True
    config.faults = [FaultSpec(at_ms=30, action="kill", worker="W1")]
    result = run_blocking(config, timeout=TIMEOUT, units_per_ms=units_per_ms)
    assert_exactly_once(result)
    added = _events(result, "worker.added")
    assert added and added[0]["reason"] == "restart" and added[0]["worker"] == "W3"
    assert _worker(result, "W3")["completed"] > 0
    assert _worker(result, "W1")["final_state"] == "dead"


def test_added_worker_receives_work(units_per_ms):
    config = make_config("least_loaded", speeds=(1.0,), count=40, arrival="stream", rate=40)
    run = _start(config, units_per_ms)
    new_id = run.add_worker(speed=1.0)
    assert new_id == "W2"
    result = run.wait(TIMEOUT)
    assert_exactly_once(result)
    assert _worker(result, "W2")["completed"] > 0


def test_all_workers_dead_stalls_until_a_worker_is_added(units_per_ms):
    config = make_config("least_loaded", speeds=(1.0, 1.0), count=30, mean_units=20)
    run = _start(config, units_per_ms)
    run.kill_worker("W1")
    run.kill_worker("W2")
    assert wait_until(lambda: run.status == "stalled", timeout=5)
    with pytest.raises(ValueError):
        run.kill_worker("W1")  # already dead
    run.add_worker()
    result = run.wait(TIMEOUT)
    assert_exactly_once(result)
    assert result.metrics["failures"] == 2
    assert _events(result, "run.stalled")


def test_stop_cancels_and_leaves_no_processes(units_per_ms):
    config = make_config("work_stealing", count=300, mean_units=20)
    run = _start(config, units_per_ms)
    assert wait_until(lambda: run.snapshot()["totals"]["completed"] > 0, timeout=5)
    snap = run.snapshot()
    assert set(snap) == {"status", "policy", "elapsed_ms", "totals", "throughput_jps", "latency_ms",
                         "global_queue", "global_queue_len", "workers"}
    assert set(snap["totals"]) == {"total", "submitted", "pending", "queued", "running", "completed",
                                   "reassigned", "steals", "duplicates", "failures"}
    assert set(snap["workers"][0]) == {"id", "pid", "speed", "state", "queue", "queue_len", "current",
                                       "completed", "busy_ms", "heartbeat_age_ms"}
    assert all(len(w["queue"]) <= 24 for w in snap["workers"])
    pids = [w["pid"] for w in snap["workers"]]
    run.stop()
    result = run.wait(10)
    assert result.status == "stopped" and run.snapshot()["status"] == "stopped"
    metrics = result.metrics
    assert metrics["lost"] == 0 and metrics["dropped"] == metrics["total"] - metrics["completed"] > 0
    assert _events(result, "run.stopped")
    assert all(process_gone(pid) for pid in pids)
    with pytest.raises(RuntimeError):
        run.add_worker()


def test_event_callback_errors_cannot_crash_the_scheduler(units_per_ms):
    seen = []

    def callback(event):
        seen.append(event["type"])
        raise RuntimeError("broken listener")

    config = make_config("round_robin", speeds=(1.0, 1.0), count=60)
    run = _start(config, units_per_ms, on_event=callback)
    run.set_speed("W1", 0.5)
    result = run.wait(TIMEOUT)
    assert_exactly_once(result)
    assert {"run.started", "job.submitted", "job.assigned", "job.started", "job.completed",
            "run.completed", "worker.speed"} <= set(seen)
    assert all("t" in e for e in result.events)
