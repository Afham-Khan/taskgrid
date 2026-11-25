"""Helpers shared by the API tests (data seeding, configs, polling)."""

import time

import pytest

from taskgrid.db import get_engine, repo

SMALL_WORKLOAD = {"kind": "hash", "count": 24, "size_dist": "fixed", "mean_units": 5,
                  "arrival": "burst", "rate": 50.0, "seed": 3}
LONG_WORKLOAD = {"kind": "hash", "count": 5000, "size_dist": "fixed", "mean_units": 100,
                 "arrival": "burst", "rate": 50.0, "seed": 3}


def _engine_available() -> bool:
    try:
        from taskgrid.engine import EngineRun, run_blocking, run_serial  # noqa: F401
    except ImportError:
        return False
    return True


requires_engine = pytest.mark.skipif(not _engine_available(), reason="engine package not available yet")


def seed_run(name: str = "Run 1", *, status: str = "completed", policy: str = "least_loaded",
             source: str = "live", experiment_id=None) -> dict:
    """Insert a finished run directly, for read-side tests that do not need the engine."""
    config = {"policy": policy, "workers": [{"speed": 1.0}], "workload": SMALL_WORKLOAD,
              "heartbeat_ms": 250, "timeout_ms": 1000, "auto_restart": False, "faults": []}
    with get_engine().begin() as conn:
        row = repo.create_run(conn, name=name, policy=policy, config=config, source=source,
                              experiment_id=experiment_id)
    if status != "running":
        repo.finish_run(
            get_engine(), row["id"], status=status, metrics={"makespan_ms": 100.0, "completed": 2},
            workers=[{"worker_id": "W1", "speed": 1.0, "pid": 1, "completed": 2, "busy_ms": 90, "alive_ms": 100,
                      "final_state": "idle", "died_at_ms": None, "cause": None}],
            jobs=[{"job_id": i, "kind": "hash", "units": 5, "attempts": 1, "submitted_ms": 0, "started_ms": i,
                   "completed_ms": i + 5, "worker_id": "W1", "steals": 0} for i in range(2)],
            events=[{"t_ms": 0, "type": "run.started", "payload": {}},
                    {"t_ms": 100, "type": "run.completed", "payload": {"completed": 2}}],
        )
    return row


def run_config(workload: dict | None = None, workers: int = 2, **extra) -> dict:
    return {"policy": "least_loaded", "workers": [{"speed": 1.0}] * workers,
            "workload": workload or SMALL_WORKLOAD, **extra}


def wait_for(predicate, timeout: float = 60.0, interval: float = 0.1):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(interval)
    raise AssertionError("condition not met in time")


def wait_idle(app, timeout: float = 30.0) -> None:
    manager = app.state.manager
    deadline = time.monotonic() + timeout
    while manager.busy and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not manager.busy, "engine still busy"
