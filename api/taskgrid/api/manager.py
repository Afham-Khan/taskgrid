"""EngineManager: owns the single active run or experiment and bridges engine threads to asyncio.

The engine calls back from its own scheduler thread. Those callbacks never touch the WebSocket
directly: they hand messages to the event loop with loop.call_soon_threadsafe.
"""

import asyncio
import dataclasses
import logging
import math
import threading
from dataclasses import dataclass, field
from typing import Any, Callable
from uuid import UUID

from sqlalchemy import Engine

from taskgrid.api.errors import ApiError, engine_busy
from taskgrid.api.hub import Hub
from taskgrid.db import repo, tables

log = logging.getLogger("taskgrid.api")

SNAPSHOT_INTERVAL_S = 0.1
STOP_WAIT_S = 10.0
ENGINE_POLL_S = 1.0

WORKER_COLUMNS = [c.name for c in tables.run_workers.c if c.name != "run_id"]
JOB_COLUMNS = [c.name for c in tables.run_jobs.c if c.name != "run_id"]


def plain(value: Any) -> Any:
    """Make engine output JSON/JSONB safe: dataclasses to dicts, NaN and infinity to None."""
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        value = dataclasses.asdict(value)
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def is_notable(event: dict) -> bool:
    return not str(event.get("type", "")).startswith("job.")


def event_row(event: dict) -> dict:
    payload = {k: v for k, v in event.items() if k not in ("type", "t")}
    return {"t_ms": int(event.get("t") or 0), "type": event["type"], "payload": plain(payload)}


def _pick(row: Any, columns: list[str]) -> dict:
    row = plain(row)
    return {c: row.get(c) for c in columns}


@dataclass
class ActiveRun:
    run_id: UUID
    name: str
    source: str
    engine_run: Any
    experiment_id: UUID | None = None
    events: list[dict] = field(default_factory=list)
    done: threading.Event = field(default_factory=threading.Event)
    result: Any = None


@dataclass
class ActiveExperiment:
    experiment_id: UUID
    cancel: threading.Event = field(default_factory=threading.Event)
    thread: threading.Thread | None = None


class EngineManager:
    def __init__(self, db: Engine, hub: Hub, loop: asyncio.AbstractEventLoop):
        self.db = db
        self.hub = hub
        self.loop = loop
        self.units_per_ms: dict[str, float] | None = None
        self._lock = threading.Lock()
        self._run: ActiveRun | None = None
        self._experiment: ActiveExperiment | None = None
        self._threads: list[threading.Thread] = []
        self._broadcaster: asyncio.Task | None = None

    # State

    @property
    def busy(self) -> bool:
        return self._run is not None or self._experiment is not None

    @property
    def active_run(self) -> ActiveRun | None:
        return self._run

    def engine_units_per_ms(self) -> dict[str, float]:
        """The calibration every run and serial baseline uses (measured once, shared by all callers)."""
        if self.units_per_ms is None:
            from taskgrid.engine.jobs import calibrate

            self.units_per_ms = calibrate()  # waits for the start-up calibration if it is in flight
        return self.units_per_ms

    def snapshot(self) -> dict | None:
        active = self._run
        if active is None:
            return None
        snap = plain(active.engine_run.snapshot())
        return {
            **snap,
            "run_id": str(active.run_id),
            "name": active.name,
            "source": active.source,
            "experiment_id": str(active.experiment_id) if active.experiment_id else None,
        }

    # Messages to WebSocket clients (safe from any thread)

    def post(self, message: dict) -> None:
        try:
            self.loop.call_soon_threadsafe(self.hub.broadcast, message)
        except RuntimeError:
            pass  # loop already closed during shutdown

    def _ensure_broadcaster(self) -> None:
        if self._broadcaster is None or self._broadcaster.done():
            self._broadcaster = self.loop.create_task(self._broadcast_snapshots())

    async def _broadcast_snapshots(self) -> None:
        """10 Hz snapshots, only while something is active.

        snapshot() takes the engine lock, so it runs in a worker thread, never on the event
        loop. Snapshots are taken one at a time: if one is slow, the next tick simply waits
        for it (ticks are skipped, they never pile up)."""
        while self.busy:
            if len(self.hub):
                try:
                    snap = await asyncio.to_thread(self.snapshot)
                except Exception:
                    log.exception("Snapshot failed")
                    snap = None
                if snap is not None:
                    self.hub.broadcast({"type": "snapshot", "data": snap})
            await asyncio.sleep(SNAPSHOT_INTERVAL_S)

    # Runs

    def start_live_run(self, config: dict, name: str | None) -> dict:
        with self._lock:
            if self.busy:
                raise engine_busy()
            active = self._launch(config, name=name, source="live")
        self._spawn(self.finish_run, active, name=f"finish-{active.run_id}")
        with self.db.connect() as conn:
            return repo.get_run(conn, active.run_id)

    def launch_experiment_run(self, config: dict, name: str, experiment_id: UUID) -> ActiveRun:
        """Called by the experiment thread, which already holds the 'busy' slot."""
        with self._lock:
            return self._launch(config, name=name, source="experiment", experiment_id=experiment_id)

    def _launch(self, config: dict, *, name: str | None, source: str, experiment_id: UUID | None = None) -> ActiveRun:
        from taskgrid.engine import EngineRun, RunConfig

        run_config = RunConfig.from_dict(config)
        with self.db.begin() as conn:
            if name is None:
                name = f"Run {repo.next_live_run_number(conn)}"
            row = repo.create_run(
                conn, name=name, policy=config["policy"], config=plain(run_config.to_dict()),
                source=source, experiment_id=experiment_id,
            )
        active = ActiveRun(run_id=row["id"], name=name, source=source, engine_run=None, experiment_id=experiment_id)
        active.engine_run = EngineRun(run_config, on_event=lambda event: self._on_event(active, event),
                                      units_per_ms=self.engine_units_per_ms())
        try:
            active.engine_run.start()
        except Exception:
            repo.finish_run(self.db, active.run_id, status="failed", metrics=None, workers=[], jobs=[], events=[])
            raise
        self._run = active
        self.loop.call_soon_threadsafe(self._ensure_broadcaster)
        return active

    def _on_event(self, active: ActiveRun, event: dict) -> None:
        """Engine thread. job.* events are high volume and are neither forwarded nor stored."""
        if not is_notable(event):
            return
        event = plain(event)
        active.events.append(event)
        self.post({"type": "event", "data": {**event, "run_id": str(active.run_id)}})

    def finish_run(self, active: ActiveRun) -> Any:
        """Wait for the engine, store everything in bulk, then free the slot and tell the clients."""
        status, metrics = "failed", None
        try:
            result = self._wait_engine(active.engine_run)
            active.result = result
            status, metrics = result.status, plain(result.metrics)
            self._store(active, result)
        except Exception:
            log.exception("Run %s failed to finish cleanly", active.run_id)
            try:
                repo.finish_run(self.db, active.run_id, status=status, metrics=metrics, workers=[], jobs=[], events=[])
            except Exception:
                log.exception("Could not record the end of run %s (database down?)", active.run_id)
        finally:
            with self._lock:
                if self._run is active:
                    self._run = None
            active.done.set()
            self.post({"type": "run.finished", "data": {
                "run_id": str(active.run_id), "name": active.name, "status": status, "metrics": metrics,
                "source": active.source,
            }})
        return active.result

    @staticmethod
    def _wait_engine(engine_run: Any) -> Any:
        """Wait for the result; if the scheduler thread is gone without one, give up instead of
        holding the 'busy' slot forever."""
        while True:
            try:
                return engine_run.wait(ENGINE_POLL_S)
            except TimeoutError:
                if not engine_run.thread_alive:
                    try:
                        return engine_run.wait(ENGINE_POLL_S)
                    except TimeoutError:
                        raise RuntimeError("The engine thread ended without a result.") from None

    def _store(self, active: ActiveRun, result: Any) -> None:
        events = getattr(result, "events", None)
        events = [plain(e) for e in events] if events is not None else active.events
        repo.finish_run(
            self.db,
            active.run_id,
            status=result.status,
            metrics=plain(result.metrics),
            workers=[_pick(w, WORKER_COLUMNS) for w in result.workers or []],
            jobs=[_pick(j, JOB_COLUMNS) for j in result.jobs or []],
            events=[event_row(e) for e in events if is_notable(e)],
        )

    def live_run(self, run_id: UUID) -> ActiveRun:
        active = self._run
        if active is None or active.run_id != run_id:
            raise ApiError(409, "run_not_running", "This run is not running.")
        if active.source != "live":
            raise ApiError(409, "run_not_controllable", "Experiment runs cannot be changed while they measure.")
        return active

    def stop_run(self, run_id: UUID) -> None:
        active = self.live_run(run_id)
        active.engine_run.stop()
        active.done.wait(STOP_WAIT_S)

    def control_worker(self, run_id: UUID, worker_id: str, action: Callable[[Any], Any]) -> Any:
        active = self.live_run(run_id)
        known = {w.get("id") for w in (active.engine_run.snapshot().get("workers") or [])}
        if worker_id not in known:
            raise ApiError(404, "worker_not_found", f"Worker {worker_id} is not part of this run.")
        try:
            return action(active.engine_run)
        except (ValueError, KeyError, RuntimeError) as exc:
            raise ApiError(409, "invalid_worker_action", str(exc).strip("'\"") or "The worker cannot do that now.")

    def add_worker(self, run_id: UUID, speed: float) -> str:
        active = self.live_run(run_id)
        try:
            return active.engine_run.add_worker(speed=speed)
        except (ValueError, RuntimeError) as exc:
            raise ApiError(409, "invalid_worker_action", str(exc) or "Cannot add a worker now.")

    # Experiments

    def start_experiment(self, kind: str, params: dict) -> dict:
        from taskgrid.api.experiments import ExperimentRunner

        with self._lock:
            if self.busy:
                raise engine_busy()
            with self.db.begin() as conn:
                row = repo.create_experiment(conn, kind=kind, params=params)
            job = ActiveExperiment(experiment_id=row["id"])
            self._experiment = job
            runner = ExperimentRunner(self, job, kind, params)
            job.thread = self._spawn(runner.run, name=f"experiment-{row['id']}")
        self.loop.call_soon_threadsafe(self._ensure_broadcaster)
        return row

    def experiment_finished(self, job: ActiveExperiment) -> None:
        with self._lock:
            if self._experiment is job:
                self._experiment = None

    def cancel_experiment(self, experiment_id: UUID) -> None:
        job = self._experiment
        if job is None or job.experiment_id != experiment_id:
            raise ApiError(409, "experiment_not_running", "This experiment is not running.")
        job.cancel.set()
        active = self._run
        if active is not None and active.experiment_id == experiment_id:
            active.engine_run.stop()
        if job.thread is not None:
            job.thread.join(STOP_WAIT_S)

    # Lifecycle

    def _spawn(self, target: Callable, *args: Any, name: str) -> threading.Thread:
        thread = threading.Thread(target=target, args=args, name=name, daemon=True)
        self._threads = [t for t in self._threads if t.is_alive()] + [thread]
        thread.start()
        return thread

    def shutdown(self) -> None:
        """Stop whatever is active and let it persist before the process exits."""
        job = self._experiment
        if job is not None:
            job.cancel.set()
        active = self._run
        if active is not None:
            try:
                active.engine_run.stop()
            except Exception:
                log.exception("Stopping the active run failed")
        for thread in list(self._threads):
            thread.join(STOP_WAIT_S)
