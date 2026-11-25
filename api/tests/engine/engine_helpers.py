"""Shared helpers for the engine tests."""

import time

import psutil

from taskgrid.engine import RunConfig, WorkerSpec, WorkloadSpec


def make_config(policy="round_robin", speeds=(1.0, 1.0, 1.0), **workload):
    workload = {"kind": "mixed", "count": 40, "mean_units": 10, "seed": 7, **workload}
    return RunConfig(policy=policy, workers=[WorkerSpec(s) for s in speeds], workload=WorkloadSpec(**workload))


def process_gone(pid: int) -> bool:
    try:
        return psutil.Process(pid).status() == psutil.STATUS_ZOMBIE
    except psutil.NoSuchProcess:
        return True


def assert_exactly_once(result):
    assert result.status == "completed"
    assert result.metrics["lost"] == 0 and result.metrics["dropped"] == 0
    assert result.metrics["completed"] == result.metrics["total"]
    ids = [j["job_id"] for j in result.jobs]
    assert len(ids) == len(set(ids)) == result.metrics["total"]
    assert all(j["completed_ms"] is not None and j["worker_id"] for j in result.jobs)
    assert all(process_gone(w["pid"]) for w in result.workers if w["pid"])


def wait_until(condition, timeout=10.0, interval=0.02):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(interval)
    return False


def worker_state(run, worker_id):
    return next(w for w in run.snapshot()["workers"] if w["id"] == worker_id)["state"]
