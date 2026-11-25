"""The scheduler ("manager"): one thread that drives a whole run.

PDC concepts: scheduling (L14), message passing (L6), load balancing (L4), fault
tolerance (L2), MIMD (L7).

The scheduler owns the global queue and a mirror of every worker's local queue. Its loop:

1. wait up to 5 ms for a message from the shared outbox (no busy spinning), then drain it
   (messages from a worker already declared dead are ignored);
2. apply commands from other threads (kill, hang, speed, add worker);
3. release jobs whose arrival time has come, fire scheduled faults;
4. check heartbeats (suspect / dead, fencing, re-queue), skipped for silence when the
   drain left messages unread;
5. dispatch the global queue with the policy, and let idle workers steal;
6. finish when every job has completed exactly once;
7. outside the lock, put this tick's messages on the worker inboxes, deliver events, and
   start the processes of added or restarted workers.

All state is changed by this one thread while it holds `_lock`; other threads only read
it through `snapshot()` (under the same lock) or send commands through a queue.
"""

from __future__ import annotations

import bisect
import itertools
import logging
import multiprocessing
import queue
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable

from . import messages as msg
from .config import MAX_WORKERS, RunConfig, check_speed
from .fault import ALIVE, DEAD, SUSPECT, FaultManager
from .jobs import calibrate
from .messages import make_job
from .metrics import compute_metrics, percentile
from .policies import make_policy
from .worker import worker_main
from .workload import generate

log = logging.getLogger("taskgrid.engine")

ACTIVE_STATUSES = ("starting", "running", "stalled")
TICK_S = 0.005
MAX_DRAIN = 500
QUEUE_PREVIEW = 24
STARTUP_TIMEOUT_S = 60.0
SHUTDOWN_GRACE_S = 1.5


@dataclass
class JobRecord:
    id: int
    kind: str
    units: int
    arrival_ms: float
    attempt: int = 0
    submitted_ms: float | None = None
    started_ms: float | None = None
    completed_ms: float | None = None
    worker_id: str | None = None
    steals: int = 0
    result: object = None
    retry: bool = False
    starts: dict[str, float] = field(default_factory=dict)

    def job(self) -> dict:
        return make_job(self.id, self.kind, self.units, self.attempt)

    def preview(self) -> dict:
        return {"id": self.id, "units": self.units, "kind": self.kind}

    def to_row(self) -> dict:
        def ms(value):
            return None if value is None else round(value)
        return {"job_id": self.id, "kind": self.kind, "units": self.units, "attempts": self.attempt + 1,
                "submitted_ms": ms(self.submitted_ms), "started_ms": ms(self.started_ms),
                "completed_ms": ms(self.completed_ms), "worker_id": self.worker_id, "steals": self.steals}


@dataclass
class WorkerRecord:
    """The scheduler's view of one worker."""
    id: str
    num: int
    speed: float
    process: object = None
    inbox: object = None
    pid: int | None = None
    ready: bool = False
    ready_ms: float | None = None
    health: str = ALIVE
    hung: bool = False
    hung_until_ms: float | None = None
    fault_at_ms: float | None = None
    queue: dict[int, None] = field(default_factory=dict)  # ordered set of queued job ids
    current: int | None = None
    current_started_ms: float | None = None
    current_expected_ms: float | None = None
    completed: int = 0
    busy_ms: float = 0.0
    last_heard_ms: float = 0.0
    died_at_ms: float | None = None
    cause: str | None = None
    steal_victim: str | None = None
    steal_sent_ms: float = 0.0
    final_state: str | None = None

    @property
    def queued(self) -> int:
        return len(self.queue)

    @property
    def outstanding(self) -> int:
        return self.queued + (self.current is not None)

    @property
    def is_dead(self) -> bool:
        return self.health == DEAD

    @property
    def placeable(self) -> bool:
        return self.ready and self.health == ALIVE

    def state(self) -> str:
        if self.health == DEAD:
            return "dead"
        if not self.ready:
            return "starting"
        if self.hung:
            return "hung"
        if self.health == SUSPECT:
            return "suspect"
        return "busy" if self.outstanding else "idle"


@dataclass
class RunResult:
    status: str
    metrics: dict
    jobs: list[dict]
    workers: list[dict]
    events: list[dict]


class EngineRun:
    """One run of the scheduler. See docs/ARCHITECTURE.md section 2.7."""

    def __init__(self, config: RunConfig | dict, on_event: Callable[[dict], None] | None = None,
                 units_per_ms: dict[str, float] | None = None) -> None:
        self.config = RunConfig.from_dict(config) if isinstance(config, dict) else config
        self._on_event = on_event
        self._units_per_ms = units_per_ms
        self._ctx = multiprocessing.get_context("spawn")
        self._lock = threading.RLock()
        self._commands: queue.SimpleQueue = queue.SimpleQueue()
        self._stop_requested = False
        self._thread: threading.Thread | None = None
        self._finished = threading.Event()
        self._result: RunResult | None = None

        self._status = "starting"
        self._t0: float | None = None
        self._end_ms: float | None = None
        self._policy = make_policy(self.config.policy)
        self._planned = generate(self.config.workload)
        self._next_arrival = 0
        self._jobs = {p.job["id"]: JobRecord(p.job["id"], p.job["kind"], p.job["units"], p.arrival_ms)
                      for p in self._planned}
        self._global_queue: deque[int] = deque()
        self._workers: dict[str, WorkerRecord] = {}
        self._to_spawn: list[WorkerRecord] = []
        self._outgoing: list[tuple[object, dict]] = []
        self._worker_count = 0
        for spec in self.config.workers:
            self._new_worker_record(spec.speed)
        self._initial_ids = set(self._workers)
        self._outbox = None
        self._counters = {"completed": 0, "duplicates": 0, "late_ignored": 0, "reassigned": 0, "steals": 0,
                          "stolen_jobs": 0}
        self._latencies: list[float] = []
        self._events: list[dict] = []
        self._pending_events: list[dict] = []
        self._faults = sorted(self.config.faults, key=lambda f: f.at_ms)
        self._next_fault = 0
        self._fault_manager = FaultManager(
            self.config.heartbeat_ms, self.config.timeout_ms, self.config.auto_restart,
            emit=self._emit, send=self._send, take_back_jobs=self._take_back_jobs, restart=self._restart)

    # ------------------------------------------------------------------ public API
    @property
    def status(self) -> str:
        return self._status

    @property
    def thread_alive(self) -> bool:
        """True while the scheduler thread runs (used by the API as a safety check)."""
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        if self._thread is not None:
            raise RuntimeError("run already started")
        self._thread = threading.Thread(target=self._main, name="taskgrid-scheduler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Cancel the run (non-blocking). Outstanding jobs are dropped; use wait() for the result."""
        self._stop_requested = True

    def wait(self, timeout: float | None = None) -> RunResult:
        if self._thread is None:
            raise RuntimeError("run not started")
        if not self._finished.wait(timeout):
            raise TimeoutError("run still in progress")
        return self._result

    def kill_worker(self, worker_id: str) -> None:
        self._command_live_worker("kill", worker_id)

    def hang_worker(self, worker_id: str, seconds: float | None = None) -> None:
        if seconds is not None and not (isinstance(seconds, (int, float)) and seconds > 0):
            raise ValueError("seconds must be null or a number > 0")
        self._command_live_worker("hang", worker_id, seconds)

    def set_speed(self, worker_id: str, speed: float) -> None:
        speed = check_speed(speed)
        self._command_live_worker("speed", worker_id, speed)

    def add_worker(self, speed: float = 1.0) -> str:
        speed = check_speed(speed)
        with self._lock:
            self._require_running()
            if self._live_worker_count() >= MAX_WORKERS:
                raise ValueError(f"at most {MAX_WORKERS} workers can be alive")
            worker = self._new_worker_record(speed)
            self._commands.put(("add", worker.id))
        return worker.id

    def snapshot(self) -> dict:
        with self._lock:
            now = self._end_ms if self._end_ms is not None else self._now()
            completed = self._counters["completed"]
            submitted = self._next_arrival
            workers = sorted(self._workers.values(), key=lambda w: w.num)
            queued = len(self._global_queue) + sum(w.queued for w in workers)
            running = sum(1 for w in workers if w.current is not None and not w.is_dead)
            return {
                "status": self._status,
                "policy": self.config.policy,
                "elapsed_ms": round(now),
                "totals": {
                    "total": len(self._jobs), "submitted": submitted, "pending": len(self._jobs) - submitted,
                    "queued": queued, "running": running, "completed": completed,
                    "reassigned": self._counters["reassigned"], "steals": self._counters["steals"],
                    "duplicates": self._counters["duplicates"], "failures": len(self._fault_manager.failures),
                },
                "throughput_jps": round(completed / (now / 1000), 1) if now > 0 else 0.0,
                "latency_ms": {"p50": _round_ms(percentile(self._latencies, 50)),
                               "p95": _round_ms(percentile(self._latencies, 95))},
                "global_queue": [self._jobs[j].preview() for j in itertools.islice(self._global_queue, QUEUE_PREVIEW)],
                "global_queue_len": len(self._global_queue),
                "workers": [self._worker_snapshot(w, now) for w in workers],
            }

    # ------------------------------------------------------------------ thread body
    def _main(self) -> None:
        try:
            self._startup()
            if self._status == "running":
                self._loop()
        except Exception as exc:  # the engine must never die silently
            log.exception("engine run failed")
            with self._lock:
                self._finish("failed", error=str(exc))
        finally:
            try:
                self._clean_up()
            finally:
                self._finished.set()  # wait() must always return, or the API would stay busy forever

    def _clean_up(self) -> None:
        """Each step is guarded on its own: one failing step must not skip the others."""
        for step in (self._flush_events, self._shutdown_workers, self._store_result):
            try:
                step()
            except Exception:
                log.exception("engine clean-up step %s failed", step.__name__)
        if self._result is None:
            self._result = self._fallback_result()

    def _store_result(self) -> None:
        with self._lock:
            self._result = self._build_result()

    def _fallback_result(self) -> RunResult:
        """Minimal result when the full one could not be built: the run counts as failed."""
        self._status = "failed"
        if self._end_ms is None:
            self._end_ms = self._now()
        completed = self._counters["completed"]
        metrics = {"total": len(self._jobs), "completed": completed, "lost": len(self._jobs) - completed, "dropped": 0}
        return RunResult("failed", metrics, [], [], list(self._events))

    def _startup(self) -> None:
        """Start every worker in parallel and wait for all `ready` messages before t = 0,
        so process start-up time is not counted in the makespan. Processes are started
        without holding the lock, so snapshot() never waits for the OS."""
        self._units_per_ms = self._units_per_ms or calibrate()
        self._outbox = self._ctx.Queue()
        for worker in list(self._workers.values()):
            self._spawn(worker)
        waiting = set(self._workers)
        deadline = time.monotonic() + STARTUP_TIMEOUT_S
        while waiting:
            if self._stop_requested:
                with self._lock:
                    self._finish("stopped")
                return
            if time.monotonic() > deadline:
                raise RuntimeError(f"workers {sorted(waiting)} did not start within {STARTUP_TIMEOUT_S:.0f} s")
            for worker_id in waiting:
                if self._workers[worker_id].process.exitcode is not None:
                    raise RuntimeError(f"worker {worker_id} exited during start-up")
            message = self._receive(0.05)
            if message and message["type"] == msg.READY and message["worker"] in waiting:
                self._workers[message["worker"]].pid = message["pid"]
                waiting.discard(message["worker"])
        with self._lock:
            self._t0 = time.perf_counter()
            self._status = "running"
            for worker in self._workers.values():
                worker.ready, worker.ready_ms, worker.last_heard_ms = True, 0.0, 0.0
            self._emit("run.started", policy=self.config.policy, workers=len(self._workers), total=len(self._jobs))
            for worker in self._workers.values():
                self._emit("worker.started", worker=worker.id, pid=worker.pid, speed=worker.speed)

    def _loop(self) -> None:
        while True:
            message = self._receive(self._wait_time())
            with self._lock:
                drained = 0
                while message is not None:
                    self._handle(message)
                    drained += 1
                    message = self._receive(None) if drained < MAX_DRAIN else None
                backlog = drained >= MAX_DRAIN  # unread messages may include heartbeats
                now = self._now()
                self._apply_commands(now)
                self._release_arrivals(now)
                self._fire_scheduled_faults(now)
                self._fault_manager.check(self._workers.values(), now, inbox_drained=not backlog)
                self._dispatch()
                self._try_steals(now)
                self._update_status()
                if self._stop_requested:
                    self._finish("stopped")
                elif self._counters["completed"] == len(self._jobs):
                    self._finish("completed")
                finished = self._status not in ACTIVE_STATUSES
            self._send_outgoing()
            self._flush_events()
            if finished:
                return
            self._start_new_workers()

    def _start_new_workers(self) -> None:
        """Start processes for workers added or restarted this tick. The record was reserved
        under the lock; the slow process start happens outside it, then the worker is live."""
        with self._lock:
            pending, self._to_spawn = self._to_spawn, []
        for worker in pending:
            self._spawn(worker)

    def _wait_time(self) -> float:
        if self._next_arrival < len(self._planned):
            due_s = (self._planned[self._next_arrival].arrival_ms - self._now()) / 1000
            return min(TICK_S, max(0.0, due_s))
        return TICK_S

    def _receive(self, timeout: float | None) -> dict | None:
        """Block up to `timeout` seconds for one message (None = do not block)."""
        try:
            if timeout is None:
                return self._outbox.get_nowait()
            return self._outbox.get(timeout=timeout)
        except queue.Empty:
            return None

    # ------------------------------------------------------------------ messages
    def _handle(self, message: dict) -> None:
        worker = self._workers.get(message.get("worker"))
        if worker is None:
            return
        if worker.is_dead:
            # Fencing, message side: a worker declared dead no longer exists for us. Its jobs
            # were already re-queued, so a late `done` (sent before the process was
            # terminated) must not count, and its completed/busy_ms stay as they were at death.
            self._counters["late_ignored"] += 1
            return
        now = self._now()
        self._fault_manager.heard_from(worker, now)
        kind = message["type"]
        if kind == msg.READY:
            self._on_ready(worker, message, now)
        elif kind == msg.STARTED:
            self._on_started(worker, message, now)
        elif kind == msg.DONE:
            self._on_done(worker, message, now)
        elif kind == msg.STOLEN:
            self._on_stolen(worker, message)
        # heartbeat and idle only prove liveness; idle workers are offered steals every tick

    def _on_ready(self, worker: WorkerRecord, message: dict, now: float) -> None:
        if worker.is_dead or worker.ready:
            return
        worker.ready, worker.ready_ms, worker.pid = True, now, message["pid"]
        self._emit("worker.started", worker=worker.id, pid=worker.pid, speed=worker.speed)

    def _on_started(self, worker: WorkerRecord, message: dict, now: float) -> None:
        if worker.is_dead:
            return
        job_id = message["job_id"]
        worker.queue.pop(job_id, None)
        worker.current, worker.current_started_ms = job_id, now
        worker.current_expected_ms = message["expected_ms"]
        self._jobs[job_id].starts[worker.id] = now
        self._emit("job.started", job=job_id, worker=worker.id)

    def _on_done(self, worker: WorkerRecord, message: dict, now: float) -> None:
        """Exactly-once: the first `done` for a job wins, later ones are duplicates."""
        job_id = message["job_id"]
        record = self._jobs[job_id]
        worker.queue.pop(job_id, None)
        if worker.current == job_id:
            worker.current = None
        worker.busy_ms += message["wall_ms"]
        if record.completed_ms is not None:
            self._counters["duplicates"] += 1
            self._emit("job.completed", job=job_id, worker=worker.id, duplicate=True)
            return
        worker.completed += 1
        record.completed_ms, record.worker_id, record.result = now, worker.id, message["result"]
        record.started_ms = record.starts.get(worker.id, now - message["wall_ms"])
        self._counters["completed"] += 1
        bisect.insort(self._latencies, now - record.submitted_ms)
        self._fault_manager.job_completed(job_id, now)
        self._emit("job.completed", job=job_id, worker=worker.id, duplicate=False)

    def _on_stolen(self, victim: WorkerRecord, message: dict) -> None:
        thief = self._workers.get(message["thief"])
        if thief is not None and thief.steal_victim == victim.id:
            thief.steal_victim = None
        moved = [job_id for job_id in message["job_ids"] if job_id in victim.queue]
        for job_id in moved:
            del victim.queue[job_id]
        if not moved:
            return
        if thief is None or not thief.placeable:
            self._global_queue.extendleft(reversed(moved))
            return
        for job_id in moved:
            thief.queue[job_id] = None
            self._jobs[job_id].steals += 1
            self._emit("job.assigned", job=job_id, worker=thief.id, reason="steal")
        self._send(thief, msg.assign(thief.id, [self._jobs[j].job() for j in moved]))
        self._counters["steals"] += 1
        self._counters["stolen_jobs"] += len(moved)
        self._emit("steal", thief=thief.id, victim=victim.id, jobs=moved)

    # ------------------------------------------------------------------ each tick
    def _apply_commands(self, now: float) -> None:
        while True:
            try:
                command, worker_id, *args = self._commands.get_nowait()
            except queue.Empty:
                return
            worker = self._workers[worker_id]
            if command == "add":
                self._to_spawn.append(worker)
                self._emit("worker.added", worker=worker.id, speed=worker.speed, reason="manual")
            elif command == "speed":
                if not worker.is_dead:
                    worker.speed = args[0]  # a worker not started yet will start at this speed
                    if worker.inbox is not None:
                        self._send(worker, msg.speed(worker.id, args[0]))
                    self._emit("worker.speed", worker=worker.id, speed=args[0])
            else:
                self._inject_fault(command, worker_id, args[0] if args else None, "manual", now)

    def _release_arrivals(self, now: float) -> None:
        while self._next_arrival < len(self._planned) and self._planned[self._next_arrival].arrival_ms <= now:
            record = self._jobs[self._planned[self._next_arrival].job["id"]]
            record.submitted_ms = now
            self._global_queue.append(record.id)
            self._next_arrival += 1
            self._emit("job.submitted", job=record.id)

    def _fire_scheduled_faults(self, now: float) -> None:
        while self._next_fault < len(self._faults) and self._faults[self._next_fault].at_ms <= now:
            fault = self._faults[self._next_fault]
            self._next_fault += 1
            self._inject_fault(fault.action, fault.worker, fault.seconds, "scheduled", now)

    def _inject_fault(self, action: str, worker_id: str, seconds: float | None, source: str, now: float) -> None:
        worker = self._workers.get(worker_id)
        usable = worker is not None and not worker.is_dead and worker.process is not None
        self._emit("fault.injected", action=action, worker=worker_id, seconds=seconds, source=source,
                   skipped=not usable)
        if not usable:
            return
        if action == "kill":
            self._fault_manager.inject_kill(worker, now)
        else:
            self._fault_manager.inject_hang(worker, seconds, now)

    def _placeable_workers(self) -> list[WorkerRecord]:
        return sorted((w for w in self._workers.values() if w.placeable), key=lambda w: w.num)

    def _dispatch(self) -> None:
        """Hand jobs from the global queue to the workers chosen by the policy.
        Round robin and work stealing place every job at once; least loaded only fills each
        worker up to its prefetch window, the rest wait here for the next free slot."""
        workers = self._placeable_workers()
        if not workers or not self._global_queue:
            return
        batches: dict[str, list[dict]] = {}
        while self._global_queue:
            with_room = [w for w in workers if self._policy.has_room(w)]
            if not with_room:
                break
            record = self._jobs[self._global_queue.popleft()]
            if record.completed_ms is not None:
                continue  # an earlier attempt already finished it
            worker = self._workers[self._policy.pick(record.job(), with_room)]
            worker.queue[record.id] = None
            batches.setdefault(worker.id, []).append(record.job())
            self._emit("job.assigned", job=record.id, worker=worker.id, reason="retry" if record.retry else "policy")
            record.retry = False
        for worker_id, jobs in batches.items():
            self._send(self._workers[worker_id], msg.assign(worker_id, jobs))

    def _try_steals(self, now: float) -> None:
        """Work stealing: offer every idle worker (one steal in flight each) a victim.
        A steal with no reply after the suspect threshold is given up, so a thief is not
        kept idle by a victim that froze (a frozen worker answers nothing)."""
        workers = self._placeable_workers()
        for thief in workers:
            if thief.steal_victim is not None and now - thief.steal_sent_ms > self._fault_manager.monitor.suspect_after_ms:
                thief.steal_victim = None  # a late `stolen` reply is still handled safely
            if thief.outstanding or thief.steal_victim is not None:
                continue
            choice = self._policy.on_idle(thief, workers)
            if choice is None:
                continue
            victim_id, n = choice
            self._send(self._workers[victim_id], msg.steal(victim_id, n, thief.id))
            thief.steal_victim, thief.steal_sent_ms = victim_id, now

    def _update_status(self) -> None:
        if self._status not in ("running", "stalled"):
            return
        any_alive = any(w.ready and not w.is_dead for w in self._workers.values())
        if self._status == "running" and not any_alive and self._counters["completed"] < len(self._jobs):
            self._status = "stalled"
            self._emit("run.stalled", waiting=len(self._jobs) - self._counters["completed"])
        elif self._status == "stalled" and any_alive:
            self._status = "running"

    # ------------------------------------------------------------------ fault callbacks
    def _take_back_jobs(self, worker: WorkerRecord, now: float) -> list[int]:
        """Move a dead worker's queued + running jobs to the front of the global queue."""
        job_ids = ([worker.current] if worker.current is not None else []) + list(worker.queue)
        worker.queue.clear()
        worker.current = None
        worker.steal_victim = None
        for other in self._workers.values():
            if other.steal_victim == worker.id:
                other.steal_victim = None
        requeued = [j for j in job_ids if self._jobs[j].completed_ms is None]
        for job_id in reversed(requeued):
            record = self._jobs[job_id]
            record.attempt += 1
            record.retry = True
            self._global_queue.appendleft(job_id)
        for job_id in requeued:
            self._emit("job.requeued", job=job_id, from_worker=worker.id, attempt=self._jobs[job_id].attempt)
        self._counters["reassigned"] += len(requeued)
        return requeued

    def _restart(self, dead: WorkerRecord) -> None:
        if self._live_worker_count() >= MAX_WORKERS:
            return
        worker = self._new_worker_record(dead.speed)
        self._to_spawn.append(worker)  # started outside the lock, see _start_new_workers
        self._emit("worker.added", worker=worker.id, speed=worker.speed, reason="restart", replaces=dead.id)

    # ------------------------------------------------------------------ helpers
    def _now(self) -> float:
        return 0.0 if self._t0 is None else (time.perf_counter() - self._t0) * 1000

    def _emit(self, kind: str, **fields) -> None:
        is_job_event = kind.startswith("job.")
        if is_job_event and self._on_event is None:
            return
        event = {"type": kind, "t": round(self._now()), **fields}
        if not is_job_event:
            self._events.append(event)
        if self._on_event is not None:
            self._pending_events.append(event)

    def _send(self, worker: WorkerRecord, message: dict) -> None:
        """Queue a message to a worker; it is put on the worker's inbox after the lock is released."""
        self._outgoing.append((worker.inbox, message))

    def _send_outgoing(self) -> None:
        """Deliver this tick's messages outside the lock (a first put() on a multiprocessing
        queue starts its feeder thread, which must not hold up snapshot())."""
        with self._lock:
            outgoing, self._outgoing = self._outgoing, []
        for inbox, message in outgoing:
            inbox.put(message)

    def _flush_events(self) -> None:
        """Deliver events outside the lock, so a slow or failing callback cannot block or crash us."""
        with self._lock:
            pending, self._pending_events = self._pending_events, []
        for event in pending:
            try:
                self._on_event(event)
            except Exception:
                log.exception("on_event callback failed")

    def _new_worker_record(self, speed: float) -> WorkerRecord:
        self._worker_count += 1
        worker = WorkerRecord(id=f"W{self._worker_count}", num=self._worker_count, speed=speed)
        self._workers[worker.id] = worker
        return worker

    def _spawn(self, worker: WorkerRecord) -> None:
        """Start the worker's process (slow: call without holding the lock), then register it."""
        inbox = self._ctx.Queue()
        process = self._ctx.Process(
            target=worker_main, name=f"taskgrid-{worker.id}", daemon=True,
            args=(worker.id, inbox, self._outbox, worker.speed, self.config.heartbeat_ms, self._units_per_ms))
        process.start()
        with self._lock:
            worker.inbox, worker.process, worker.pid = inbox, process, process.pid

    def _live_worker_count(self) -> int:
        return sum(1 for w in self._workers.values() if not w.is_dead)

    def _require_running(self) -> None:
        if self._status not in ("running", "stalled"):
            raise RuntimeError(f"run is {self._status}, not running")

    def _command_live_worker(self, command: str, worker_id: str, *args) -> None:
        """Check and enqueue under one lock hold, so the run cannot finish in between
        (the scheduler applies commands and decides to finish while holding the same lock)."""
        with self._lock:
            self._require_running()
            worker = self._workers.get(worker_id)
            if worker is None:
                raise KeyError(worker_id)
            if worker.is_dead:
                raise ValueError(f"worker {worker_id} is already dead")
            self._commands.put((command, worker_id, *args))

    def _finish(self, status: str, error: str | None = None) -> None:
        if self._status not in ACTIVE_STATUSES:
            return
        self._status = status
        self._end_ms = self._now()
        for worker in self._workers.values():
            worker.final_state = worker.state()
        fields = {"completed": self._counters["completed"], "total": len(self._jobs)}
        if error is not None:
            fields["error"] = error
        self._emit(f"run.{status}", **fields)

    def _worker_snapshot(self, worker: WorkerRecord, now: float) -> dict:
        current = None
        busy_ms = worker.busy_ms
        if worker.current is not None and not worker.is_dead:
            record = self._jobs[worker.current]
            current = {"id": record.id, "kind": record.kind, "units": record.units,
                       "started_ms": round(worker.current_started_ms),
                       "expected_ms": round(worker.current_expected_ms)}
            busy_ms += now - worker.current_started_ms
        return {
            "id": worker.id, "pid": worker.pid, "speed": worker.speed, "state": worker.state(),
            "queue": [self._jobs[j].preview() for j in itertools.islice(worker.queue, QUEUE_PREVIEW)],
            "queue_len": worker.queued, "current": current, "completed": worker.completed,
            "busy_ms": round(busy_ms),
            "heartbeat_age_ms": round(now - worker.last_heard_ms) if worker.ready else None,
        }

    def _shutdown_workers(self) -> None:
        """Polite shutdown, then join with a deadline, then kill. Never leave orphans."""
        with self._lock:
            workers = [w for w in self._workers.values() if w.process is not None]
        for worker in workers:
            try:
                if not worker.process.is_alive():
                    continue
                if worker.hung:
                    worker.process.kill()  # a frozen worker cannot read its inbox
                else:
                    worker.inbox.put(msg.shutdown(worker.id))
            except Exception:
                log.exception("could not ask %s to shut down", worker.id)
        deadline = time.monotonic() + SHUTDOWN_GRACE_S
        for worker in workers:
            worker.process.join(max(0.0, deadline - time.monotonic()))
        for worker in workers:
            if worker.process.is_alive():
                worker.process.kill()
                worker.process.join(1.0)
        for q in [w.inbox for w in workers] + [self._outbox]:
            if q is not None:
                try:
                    q.cancel_join_thread()
                    q.close()
                except Exception:
                    log.exception("could not close a queue")

    def _build_result(self) -> RunResult:
        end = self._end_ms if self._end_ms is not None else self._now()
        jobs = [r.to_row() for r in sorted(self._jobs.values(), key=lambda r: r.id) if r.submitted_ms is not None]
        workers = [self._worker_row(w, end) for w in sorted(self._workers.values(), key=lambda w: w.num)]
        whole_run = {w.id for w in self._workers.values() if w.id in self._initial_ids and w.died_at_ms is None}
        results = {r.id: r.result for r in self._jobs.values() if r.completed_ms is not None}
        metrics = compute_metrics(total=len(self._jobs), jobs=jobs, workers=workers, results=results,
                                  counters=self._counters, failures=[f.to_dict() for f in self._fault_manager.failures],
                                  whole_run_workers=whole_run, stopped=self._status == "stopped")
        return RunResult(self._status, metrics, jobs, workers, list(self._events))

    @staticmethod
    def _worker_row(worker: WorkerRecord, end: float) -> dict:
        joined = worker.ready_ms if worker.ready_ms is not None else end
        left = worker.died_at_ms if worker.died_at_ms is not None else end
        return {"worker_id": worker.id, "speed": worker.speed, "pid": worker.pid, "completed": worker.completed,
                "busy_ms": round(worker.busy_ms), "alive_ms": round(max(0.0, left - joined)),
                "final_state": worker.final_state or worker.state(),
                "died_at_ms": None if worker.died_at_ms is None else round(worker.died_at_ms),
                "cause": worker.cause}


def _round_ms(value: float | None) -> int | None:
    return None if value is None else round(value)


def run_blocking(config: RunConfig | dict, on_event: Callable[[dict], None] | None = None,
                 timeout: float | None = None, units_per_ms: dict[str, float] | None = None) -> RunResult:
    """Start a run and wait for its result (used by tests and benchmarks)."""
    run = EngineRun(config, on_event=on_event, units_per_ms=units_per_ms)
    run.start()
    try:
        return run.wait(timeout)
    except TimeoutError:
        run.stop()
        raise
