"""Failure detection and recovery.

PDC concept: fault tolerance (L2).

- Detection: every worker sends a heartbeat every `heartbeat_ms`. A worker that has been
  silent for 2 x heartbeat_ms is *suspect*; silent for `timeout_ms` it is declared *dead*
  (cause "timeout"). A worker process that has exited is declared dead at once
  (cause "killed"), like a dropped connection.
- Fencing: before we give a dead worker's jobs to someone else, we terminate its process,
  so a frozen worker can never wake up and deliver work nobody is waiting for.
- Recovery: all its outstanding jobs (queued + running) go back to the global queue with
  attempt + 1, and optionally a replacement worker is started.
- Exactly-once is enforced by the scheduler: the first `done` per job wins, later ones
  are counted as duplicates.

We also record, per failure, when the fault happened, when it was detected and when the
last of the dead worker's jobs completed elsewhere (detection and recovery time).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from . import messages as msg

ALIVE, SUSPECT, DEAD = "alive", "suspect", "dead"


@dataclass
class FailureRecord:
    worker: str
    cause: str
    fault_ms: float | None
    dead_ms: float
    waiting: set[int] = field(default_factory=set)
    recovered_ms: float | None = None

    def to_dict(self) -> dict:
        return {"worker": self.worker, "cause": self.cause, "fault_ms": self.fault_ms,
                "dead_ms": self.dead_ms, "recovered_ms": self.recovered_ms}


class HeartbeatMonitor:
    """Classifies a worker from how long it has been silent."""

    def __init__(self, heartbeat_ms: int, timeout_ms: int) -> None:
        self.suspect_after_ms = 2 * heartbeat_ms
        self.timeout_ms = timeout_ms

    def verdict(self, worker, now_ms: float) -> str | None:
        """Return "killed", "timeout", "suspect" or None (no change)."""
        if worker.process is not None and worker.process.exitcode is not None:
            return "killed"
        if not worker.ready:
            return None
        silence = now_ms - worker.last_heard_ms
        if silence > self.timeout_ms:
            return "timeout"
        if silence > self.suspect_after_ms and worker.health == ALIVE:
            return "suspect"
        return None


def fence(process) -> None:
    """Make sure a worker declared dead can never act again."""
    if process is not None and process.is_alive():
        process.kill()


class FaultManager:
    """Owns the failure-handling steps; the scheduler supplies three callbacks:
    `emit(type, **fields)`, `take_back_jobs(worker, now) -> [job ids requeued]` and
    `restart(worker)` (start a replacement)."""

    def __init__(self, heartbeat_ms: int, timeout_ms: int, auto_restart: bool, *,
                 emit: Callable, take_back_jobs: Callable, restart: Callable) -> None:
        self.monitor = HeartbeatMonitor(heartbeat_ms, timeout_ms)
        self.auto_restart = auto_restart
        self.failures: list[FailureRecord] = []
        self._emit = emit
        self._take_back_jobs = take_back_jobs
        self._restart = restart

    # Fault injection -------------------------------------------------------
    def inject_kill(self, worker, now_ms: float) -> None:
        worker.fault_at_ms = now_ms
        worker.process.kill()  # a real crash: the OS ends the process immediately

    def inject_hang(self, worker, seconds: float | None, now_ms: float) -> None:
        worker.fault_at_ms = now_ms
        worker.hung = True
        worker.hung_until_ms = None if seconds is None else now_ms + seconds * 1000
        worker.inbox.put(msg.hang(worker.id, seconds))
        self._emit("worker.hung", worker=worker.id, seconds=seconds)

    # Detection -------------------------------------------------------------
    def heard_from(self, worker, now_ms: float) -> None:
        """Any message is proof of life."""
        if worker.health == DEAD:
            return
        worker.last_heard_ms = now_ms
        if worker.hung and worker.hung_until_ms is not None and now_ms >= worker.hung_until_ms:
            worker.hung = False
            worker.fault_at_ms = None
        if worker.health == SUSPECT:
            worker.health = ALIVE
            self._emit("worker.recovered", worker=worker.id)

    def check(self, workers, now_ms: float) -> None:
        for worker in list(workers):
            if worker.health == DEAD or worker.process is None:
                continue
            verdict = self.monitor.verdict(worker, now_ms)
            if verdict == "suspect":
                worker.health = SUSPECT
                self._emit("worker.suspect", worker=worker.id, silence_ms=round(now_ms - worker.last_heard_ms))
            elif verdict in ("killed", "timeout"):
                self.declare_dead(worker, verdict, now_ms)

    # Recovery --------------------------------------------------------------
    def declare_dead(self, worker, cause: str, now_ms: float) -> None:
        worker.health = DEAD
        worker.hung = False
        worker.died_at_ms = now_ms
        worker.cause = cause
        fence(worker.process)
        requeued = self._take_back_jobs(worker, now_ms)
        record = FailureRecord(worker.id, cause, worker.fault_at_ms, now_ms, set(requeued))
        if not requeued:
            record.recovered_ms = now_ms
        self.failures.append(record)
        detection = None if record.fault_ms is None else round(now_ms - record.fault_ms)
        self._emit("worker.dead", worker=worker.id, cause=cause, outstanding=len(requeued), detection_ms=detection)
        if self.auto_restart:
            self._restart(worker)

    def job_completed(self, job_id: int, now_ms: float) -> None:
        for record in self.failures:
            if job_id in record.waiting:
                record.waiting.discard(job_id)
                if not record.waiting:
                    record.recovered_ms = now_ms
