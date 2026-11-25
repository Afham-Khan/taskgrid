"""Experiment runner: a background thread that runs engine runs one after another
(only one run uses the CPU at a time) and turns the measurements into chart-ready results."""

import logging
from typing import Any

import psutil

from taskgrid.api.presets import profile_speeds
from taskgrid.bench import analysis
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

    def _config(self, *, policy: str, speeds: list[float], faults: list[dict] | None = None) -> dict:
        p = self.params
        return {
            "policy": policy,
            "workers": [{"speed": s} for s in speeds],
            "workload": p["workload"],
            "heartbeat_ms": p["heartbeat_ms"],
            "timeout_ms": p["timeout_ms"],
            "auto_restart": False,
            "faults": faults or [],
        }

    # Kinds

    def _scalability(self) -> dict:
        from taskgrid.engine import RunConfig, run_serial

        p = self.params
        repeats, counts = p["repeats"], p["worker_counts"]
        self.total = repeats * (1 + len(counts))
        workload = RunConfig.from_dict(self._config(policy=p["policy"], speeds=[1.0])).workload

        serial_ms = []
        for r in range(1, repeats + 1):
            self._check_cancel()
            self._progress(f"serial r{r}")
            serial_ms.append(float(run_serial(workload).makespan_ms))
            self.done += 1

        times: dict[int, list[float]] = {}
        for count in counts:
            for r in range(1, repeats + 1):
                metrics = self._engine_run(self._config(policy=p["policy"], speeds=[1.0] * count), f"p={count} r{r}")
                times.setdefault(count, []).append(float(metrics["makespan_ms"]))

        results = analysis.scalability_results(serial_ms, times, psutil.cpu_count(logical=True) or 1)
        self._finish_progress()
        return results

    def _policies(self) -> dict:
        p = self.params
        self.total = len(p["profiles"]) * len(p["policies"]) * p["repeats"]
        rows = []
        for profile in p["profiles"]:
            speeds = profile_speeds(profile, p["workers"])
            for policy in p["policies"]:
                metrics = [
                    self._engine_run(self._config(policy=policy, speeds=speeds), f"{policy} {profile} r{r}")
                    for r in range(1, p["repeats"] + 1)
                ]
                rows.append(analysis.policy_row(policy, profile, metrics))
        self._finish_progress()
        return {"rows": rows, "workers": p["workers"]}

    def _faults(self) -> dict:
        p = self.params
        repeats, kills = p["repeats"], p["kill_count"]
        self.total = repeats * (1 + kills)
        speeds = [1.0] * p["workers"]
        scenarios: dict[str, list[dict]] = {"no_fault": []}
        for r in range(1, repeats + 1):
            scenarios["no_fault"].append(self._engine_run(self._config(policy=p["policy"], speeds=speeds), f"no_fault r{r}"))

        baseline = sum(m["makespan_ms"] for m in scenarios["no_fault"]) / repeats
        at_ms = int(baseline * p["at_fraction"])
        for k in range(1, kills + 1):
            faults = [{"at_ms": at_ms, "action": "kill", "worker": f"W{i}"} for i in range(1, k + 1)]
            scenarios[f"kill_{k}"] = [
                self._engine_run(self._config(policy=p["policy"], speeds=speeds, faults=faults), f"kill_{k} r{r}")
                for r in range(1, repeats + 1)
            ]
        self._finish_progress()
        return {"rows": analysis.fault_rows(scenarios), "at_ms": at_ms, "workers": p["workers"]}

    def _finish_progress(self) -> None:
        self._progress("done")
