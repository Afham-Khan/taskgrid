"""Fast unit tests: config validation, workload, jobs, policies, metrics, exactly-once."""

import time
from types import SimpleNamespace

import pytest

from taskgrid.engine import EngineRun, FaultSpec, RunConfig, WorkerSpec, WorkloadSpec, run_serial
from taskgrid.engine import messages as msg
from taskgrid.engine.jobs import KINDS, calibrate, checksum, execute
from taskgrid.engine.metrics import compute_metrics, imbalance, percentile
from taskgrid.engine.policies import POLICIES, LeastLoaded, RoundRobin, WorkStealing, make_policy
from taskgrid.engine.workload import generate


# ---------------------------------------------------------------- config
def test_config_round_trip():
    config = RunConfig(policy="least_loaded", workers=[WorkerSpec(1.0), WorkerSpec(0.5)],
                       workload=WorkloadSpec(count=10, arrival="stream", rate=20),
                       faults=[FaultSpec(at_ms=100, action="hang", worker="W2", seconds=1.5)])
    assert RunConfig.from_dict(config.to_dict()) == config
    assert RunConfig.from_dict({}) == RunConfig()
    assert RunConfig(heartbeat_ms=100, timeout_ms=500).timeout_ms == 500
    assert RunConfig(heartbeat_ms=250, timeout_ms=1000).timeout_ms == 1000


@pytest.mark.parametrize("data, message", [
    ({"policy": "random"}, "policy"),
    ({"workers": []}, "workers"),
    ({"workers": [{"speed": 1.0}] * 17}, "workers"),
    ({"workers": [{"speed": 0.05}]}, "speed"),
    ({"workers": [{"speed": "fast"}]}, "speed"),
    ({"workload": {"count": 0}}, "count"),
    ({"workload": {"count": 5001}}, "count"),
    ({"workload": {"mean_units": 2}}, "mean_units"),
    ({"workload": {"kind": "sort"}}, "kind"),
    ({"workload": {"size_dist": "normal"}}, "size_dist"),
    ({"workload": {"arrival": "batch"}}, "arrival"),
    ({"workload": {"rate": 0}}, "rate"),
    ({"heartbeat_ms": 5}, "heartbeat_ms"),
    ({"heartbeat_ms": 250, "timeout_ms": 400}, "timeout_ms"),
    ({"heartbeat_ms": 250, "timeout_ms": 999}, "timeout_ms"),  # below 4 x heartbeat
    ({"heartbeat_ms": 50, "timeout_ms": 300}, "timeout_ms"),  # below the 500 ms floor
    ({"auto_restart": "yes"}, "auto_restart"),
    ({"faults": [{"at_ms": -1, "action": "kill", "worker": "W1"}]}, "at_ms"),
    ({"faults": [{"at_ms": 10, "action": "explode", "worker": "W1"}]}, "action"),
    ({"faults": [{"at_ms": 10, "action": "kill", "worker": "worker1"}]}, "worker"),
    ({"faults": [{"at_ms": 10, "action": "hang", "worker": "W1", "seconds": 0}]}, "seconds"),
    ({"colour": "red"}, "unknown"),
])
def test_config_rejects_bad_values(data, message):
    with pytest.raises(ValueError, match=message):
        RunConfig.from_dict(data)


# ---------------------------------------------------------------- workload
@pytest.mark.parametrize("dist", ["fixed", "uniform", "skewed"])
def test_workload_is_reproducible_by_seed(dist):
    spec = WorkloadSpec(count=200, size_dist=dist, arrival="stream", rate=100, seed=3)
    first, again = generate(spec), generate(WorkloadSpec(**spec.to_dict()))
    assert first == again
    other = generate(WorkloadSpec(**{**spec.to_dict(), "seed": 4}))
    assert [p.job for p in first] != [p.job for p in other] or dist == "fixed"
    assert [p.job["id"] for p in first] == list(range(1, 201))


def test_workload_shapes():
    burst = generate(WorkloadSpec(count=50, arrival="burst"))
    assert all(p.arrival_ms == 0 for p in burst)
    stream = generate(WorkloadSpec(count=400, arrival="stream", rate=100, seed=2))
    arrivals = [p.arrival_ms for p in stream]
    assert arrivals == sorted(arrivals)
    assert 3000 < arrivals[-1] < 5000  # 400 jobs at 100 jobs/s is about 4 s
    fixed = generate(WorkloadSpec(count=100, size_dist="fixed", mean_units=20))
    assert {p.job["units"] for p in fixed} == {20}
    skewed = [p.job["units"] for p in generate(WorkloadSpec(count=2000, size_dist="skewed", mean_units=20))]
    assert max(skewed) > 4 * 20 and min(skewed) >= 1
    assert 15 < sum(skewed) / len(skewed) < 25
    assert {p.job["kind"] for p in generate(WorkloadSpec(count=100, kind="mixed"))} == set(KINDS)


# ---------------------------------------------------------------- jobs
def test_calibration_is_cached_and_fast():
    calibrate()
    begin = time.perf_counter()
    first = calibrate()
    assert time.perf_counter() - begin < 0.01
    assert set(first) == set(KINDS) and all(v > 0 for v in first.values())


def test_jobs_are_deterministic_and_sized(units_per_ms):
    for kind in KINDS:
        job = msg.make_job(5, kind, 20)
        assert execute(job, units_per_ms) == execute({**job, "attempt": 3}, units_per_ms)
        begin = time.perf_counter()
        execute(job, units_per_ms)
        assert (time.perf_counter() - begin) * 1000 < 200  # 20 units is about 20 ms
    assert execute(msg.make_job(1, "hash", 20), units_per_ms) != execute(msg.make_job(2, "hash", 20), units_per_ms)


def test_serial_checksum_is_stable(units_per_ms):
    spec = WorkloadSpec(count=20, mean_units=5, seed=11)
    assert run_serial(spec, units_per_ms).checksum == run_serial(spec.to_dict(), units_per_ms).checksum
    assert checksum({2: "b", 1: "a"}) == checksum({1: "a", 2: "b"})


# ---------------------------------------------------------------- policies
def _workers(*loads):
    return [SimpleNamespace(id=f"W{i}", num=i, queued=q, outstanding=q + r) for i, (q, r) in enumerate(loads, 1)]


def test_round_robin_cycles_in_turn():
    policy, workers = RoundRobin(), _workers((0, 0), (0, 0), (0, 0))
    assert [policy.pick({}, workers) for _ in range(5)] == ["W1", "W2", "W3", "W1", "W2"]
    assert policy.pick({}, [workers[0], workers[2]]) == "W3"  # W2 gone: skip it
    assert policy.pick({}, []) is None


def test_least_loaded_picks_fewest_outstanding_lowest_id():
    assert LeastLoaded().pick({}, _workers((3, 1), (1, 0), (0, 1))) == "W2"
    assert LeastLoaded().pick({}, _workers((2, 0), (1, 1))) == "W1"


def test_work_stealing_picks_busiest_victim_half_its_queue():
    workers = _workers((0, 0), (5, 1), (7, 1), (1, 1))
    assert WorkStealing().on_idle(workers[0], workers) == ("W3", 4)
    assert WorkStealing().on_idle(workers[0], _workers((0, 0), (1, 1))) is None  # victim needs >= 2
    assert RoundRobin().on_idle(workers[0], workers) is None


def test_policy_registry():
    assert set(POLICIES) == {"round_robin", "least_loaded", "work_stealing"}
    assert isinstance(make_policy("work_stealing"), WorkStealing)


# ---------------------------------------------------------------- metrics
def test_percentile_interpolates():
    assert percentile([], 50) is None
    assert percentile([10], 95) == 10
    assert percentile([1, 2, 3, 4], 50) == 2.5
    assert percentile(list(range(101)), 95) == 95


def test_metrics_on_hand_made_records():
    jobs = [
        {"job_id": 1, "submitted_ms": 0, "started_ms": 0, "completed_ms": 100},
        {"job_id": 2, "submitted_ms": 0, "started_ms": 100, "completed_ms": 200},
        {"job_id": 3, "submitted_ms": 50, "started_ms": 50, "completed_ms": 400},
        {"job_id": 4, "submitted_ms": 60, "started_ms": None, "completed_ms": None},
    ]
    workers = [
        {"worker_id": "W1", "busy_ms": 300, "alive_ms": 400},
        {"worker_id": "W2", "busy_ms": 100, "alive_ms": 400},
        {"worker_id": "W3", "busy_ms": 50, "alive_ms": 100},
    ]
    failures = [{"worker": "W3", "cause": "timeout", "fault_ms": 0, "dead_ms": 100, "recovered_ms": 400}]
    m = compute_metrics(total=4, jobs=jobs, workers=workers, results={1: "a", 2: "b", 3: "c"},
                        counters={"duplicates": 1, "reassigned": 2, "steals": 3, "stolen_jobs": 5},
                        failures=failures, whole_run_workers={"W1", "W2"})
    assert m["makespan_ms"] == 400
    assert m["throughput_jps"] == 7.5
    assert m["completed"] == 3 and m["lost"] == 1 and m["dropped"] == 0
    assert m["latency_ms"] == {"mean": 216.7, "p50": 200.0, "p95": 335.0, "p99": 347.0}
    assert m["wait_ms"] == {"mean": 33.3, "p95": 90.0}
    assert m["utilization"] == {"W1": 0.75, "W2": 0.25, "W3": 0.5}
    assert m["imbalance"] == 1.5  # max 300 / mean 200, W3 excluded (died)
    assert m["detection_ms"] == {"mean": 100.0, "max": 100.0}
    assert m["recovery_ms"] == {"mean": 300.0, "max": 300.0}
    assert (m["duplicates"], m["reassigned"], m["steals"], m["stolen_jobs"], m["failures"]) == (1, 2, 3, 5, 1)
    assert m["checksum"] == checksum({1: "a", 2: "b", 3: "c"})
    stopped = compute_metrics(total=10, jobs=jobs, workers=workers, results={1: "a", 2: "b", 3: "c"},
                              counters={}, failures=[], whole_run_workers={"W1", "W2"}, stopped=True)
    assert (stopped["completed"], stopped["lost"], stopped["dropped"]) == (3, 0, 7)


def test_imbalance_edge_cases():
    assert imbalance([]) is None
    assert imbalance([0, 0]) == 1.0
    assert imbalance([100, 100, 100]) == 1.0


# ---------------------------------------------------------------- exactly-once (no processes needed)
def test_first_done_wins_later_ones_are_duplicates():
    run = EngineRun(RunConfig(workers=[WorkerSpec(), WorkerSpec()], workload=WorkloadSpec(count=3)))
    run._t0 = time.perf_counter()
    run._release_arrivals(0)
    for worker in run._workers.values():
        worker.ready = True
    run._handle(msg.done("W1", 1, "first", 1.0, 1.0))
    run._handle(msg.done("W2", 1, "second", 1.0, 1.0))
    assert run._counters["completed"] == 1
    assert run._counters["duplicates"] == 1
    assert run._jobs[1].result == "first" and run._jobs[1].worker_id == "W1"


class FakeInbox:
    def __init__(self):
        self.messages = []

    def put(self, message):
        self.messages.append(message)


def _ready_run(policy="round_robin", workers=2, count=3, **config) -> EngineRun:
    """An EngineRun whose workers are 'ready' without real processes (inboxes are recorded)."""
    run = EngineRun(RunConfig(policy=policy, workers=[WorkerSpec() for _ in range(workers)],
                              workload=WorkloadSpec(count=count), **config))
    run._t0 = time.perf_counter()
    run._release_arrivals(0)
    for worker in run._workers.values():
        worker.ready, worker.inbox = True, FakeInbox()
    return run


def test_messages_from_a_dead_worker_are_ignored():
    run = _ready_run()
    w1 = run._workers["W1"]
    run._handle(msg.started("W1", 1, expected_ms=5))
    run._handle(msg.done("W1", 2, "early", 1.0, 4.0))
    run._fault_manager.declare_dead(w1, "timeout", run._now())
    completed, busy_ms = w1.completed, w1.busy_ms
    run._handle(msg.done("W1", 1, "late", 1.0, 9.0))  # finished just as it was declared dead
    run._handle(msg.heartbeat("W1", 0, None, 2, 7))
    assert run._counters["late_ignored"] == 2
    assert (w1.completed, w1.busy_ms) == (completed, busy_ms) == (1, 4.0)
    assert run._jobs[1].completed_ms is None and run._jobs[1].attempt == 1  # re-queued, still waiting
    assert run._counters["duplicates"] == 0 and run._counters["completed"] == 1
    run._handle(msg.done("W2", 1, "retry", 1.0, 1.0))
    assert run._jobs[1].result == "retry" and run._jobs[1].worker_id == "W2"


def test_least_loaded_keeps_jobs_in_global_queue_beyond_prefetch():
    run = _ready_run("least_loaded", workers=3, count=20)
    run._dispatch()
    assert [w.outstanding for w in run._workers.values()] == [LeastLoaded.PREFETCH] * 3
    assert len(run._global_queue) == 20 - 3 * LeastLoaded.PREFETCH
    assert run.snapshot()["global_queue_len"] == 14 and len(run.snapshot()["global_queue"]) == 14
    run._handle(msg.done("W2", next(iter(run._workers["W2"].queue)), "r", 1.0, 1.0))  # W2 has room again
    run._dispatch()
    assert run._workers["W2"].outstanding == LeastLoaded.PREFETCH and len(run._global_queue) == 13


@pytest.mark.parametrize("policy", ["round_robin", "work_stealing"])
def test_other_policies_dispatch_everything_at_once(policy):
    run = _ready_run(policy, workers=3, count=20)
    run._dispatch()
    assert not run._global_queue and sum(w.outstanding for w in run._workers.values()) == 20


def test_silence_is_not_judged_while_messages_are_unread():
    run = _ready_run(heartbeat_ms=100, timeout_ms=500)
    for worker in run._workers.values():
        worker.process = SimpleNamespace(exitcode=None, is_alive=lambda: True, kill=lambda: None)
    run._fault_manager.check(run._workers.values(), 10_000, inbox_drained=False)
    assert not run._fault_manager.failures and all(w.health == "alive" for w in run._workers.values())
    run._fault_manager.check(run._workers.values(), 10_000)
    assert len(run._fault_manager.failures) == 2


def test_failure_without_outstanding_jobs_has_no_recovery_time():
    run = _ready_run(count=1)
    w2 = run._workers["W2"]
    w2.process = SimpleNamespace(exitcode=None, is_alive=lambda: False)
    run._fault_manager.declare_dead(w2, "killed", run._now())
    assert run._fault_manager.failures[0].recovered_ms is None
    metrics = run._build_result().metrics
    assert metrics["failures"] == 1 and metrics["recovery_ms"] is None and metrics["late_ignored"] == 0


def test_hang_and_speed_apply_at_once_even_while_frozen():
    import queue
    import threading

    from taskgrid.engine.worker import WorkerState, _receive

    state, inbox, outbox = WorkerState(1.0), queue.Queue(), queue.Queue()
    receiver = threading.Thread(target=_receive, args=("W1", state, inbox, outbox), daemon=True)
    receiver.start()
    inbox.put(msg.assign("W1", [msg.make_job(i, "hash", 5) for i in range(1, 5)]))
    inbox.put(msg.hang("W1", None))
    inbox.put(msg.steal("W1", 2, "W2"))
    inbox.put(msg.speed("W1", 0.5))
    inbox.put(msg.hang("W1", 0.3))  # replaces the endless freeze, counted from now
    begin = time.monotonic()
    stolen = outbox.get(timeout=5)  # the steal reply waits for the freeze to end
    assert 0.2 < time.monotonic() - begin < 2
    assert stolen["type"] == msg.STOLEN and stolen["job_ids"] == [3, 4] and state.speed == 0.5
    inbox.put(msg.hang("W1", None))
    inbox.put(msg.shutdown("W1"))
    receiver.join(2)
    assert not receiver.is_alive() and state.stopping.is_set()


def test_concurrent_calibration_measures_once(monkeypatch):
    import threading

    from taskgrid.engine import jobs

    calls = []

    def slow_measure(kind):
        calls.append(kind)
        time.sleep(0.02)
        return 100.0

    monkeypatch.setattr(jobs, "_calibration", None)
    monkeypatch.setattr(jobs, "_steps_per_ms", slow_measure)
    results = []
    threads = [threading.Thread(target=lambda: results.append(jobs.calibrate())) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(calls) == sorted(KINDS) and len(results) == 4 and all(r == results[0] for r in results)


def test_public_methods_validate_input():
    run = EngineRun(RunConfig(workload=WorkloadSpec(count=3)))
    with pytest.raises(RuntimeError):
        run.kill_worker("W1")  # not running yet
    with pytest.raises(ValueError):
        run.set_speed("W1", 5)
    with pytest.raises(ValueError):
        run.hang_worker("W1", seconds=-1)
    with pytest.raises(RuntimeError):
        run.wait(0)
    assert run.snapshot()["status"] == "starting"
