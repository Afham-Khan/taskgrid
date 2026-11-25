"""Experiment runner: a background thread that runs engine runs one after another
(only one run uses the CPU at a time) and turns the measurements into chart-ready results."""

import logging
from typing import Any

import psutil

from taskgrid.bench import experiments as plans
from taskgrid.db import repo

log = logging.getLogger("taskgrid.api")


class Cancelled(Exception):
    pass


class ExperimentRunner:
    def __init__(self, manager, job, kind: str, params: dict):
        self.manager = manager
        self.job = job
        self.kind = kind
        self.params = params
        self.done = 0
        self.total = 0

    @property
    def experiment_id(self):
        return self.job.experiment_id

    def run(self) -> None:
        status, results, error = "failed", None, None
        try:
            self._update(status="running", started_at=repo.now())
            results = getattr(self, f"_{self.kind}")()
            status = "completed"
        except Cancelled:
            status = "cancelled"
        except Exception as exc:
            log.exception("Experiment %s failed", self.experiment_id)
            error = str(exc) or exc.__class__.__name__
        finally:
            try:
                self._update(status=status, results=results, error=error, finished_at=repo.now())
            finally:
                self.manager.experiment_finished(self.job)
                self.manager.post({"type": "experiment.finished", "data": {
                    "experiment_id": str(self.experiment_id), "kind": self.kind, "status": status,
                    "results": results, "error": error,
                }})

    # Steps

    def _update(self, **values: Any) -> None:
        with self.manager.db.begin() as conn:
            repo.update_experiment(conn, self.experiment_id, **values)

    def _progress(self, label: str) -> None:
        progress = {"done": self.done, "total": self.total, "label": label}
        self._update(progress=progress)
        self.manager.post({"type": "experiment.progress", "data": {"experiment_id": str(self.experiment_id), **progress}})

    def _check_cancel(self) -> None:
        if self.job.cancel.is_set():
            raise Cancelled()

    def _engine_run(self, config: dict, label: str) -> dict:
        """One measured run, stored in `runs` with source "experiment". Returns its metrics."""
        self._check_cancel()
        self._progress(label)
        name = f"{self.kind.capitalize()} {label}"
        active = self.manager.launch_experiment_run(config, name, self.experiment_id)
        if self.job.cancel.is_set():
            active.engine_run.stop()
        result = self.manager.finish_run(active)
        self._check_cancel()
        if result is None or result.status != "completed":
            raise RuntimeError(f"Run '{name}' ended with status {getattr(result, 'status', 'failed')}.")
        self.done += 1
        return dict(result.metrics or {})

    def _serial_run(self, workload: dict, label: str) -> float:
        """T_serial in a child process (not in the API process), cancelled at once with the experiment."""
        from taskgrid.engine import SerialCancelled, run_serial_isolated

        self._check_cancel()
        self._progress(label)
        try:
            result = run_serial_isolated(workload, self.manager.engine_units_per_ms(), cancel=self.job.cancel)
        except SerialCancelled:
            raise Cancelled() from None
        self.done += 1
        return float(result.makespan_ms)

    # Kinds (the plans themselves live in bench/experiments.py, shared with the bench CLI)

    def _scalability(self) -> dict:
        return self._measure(lambda: plans.scalability(
            self.params, self._engine_run, self._serial_run,
            psutil.cpu_count(logical=True) or 1, psutil.cpu_count(logical=False)))

    def _policies(self) -> dict:
        return self._measure(lambda: plans.policies(self.params, self._engine_run))

    def _faults(self) -> dict:
        return self._measure(lambda: plans.faults(self.params, self._engine_run))

    def _measure(self, plan) -> dict:
        self.total = plans.planned_runs(self.kind, self.params)
        results = plan()
        self._progress("done")
        return results
