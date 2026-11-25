"""Messages exchanged between the scheduler and the worker processes.

PDC concept: message passing (L6). Workers share no memory with the scheduler; they only
exchange these plain, picklable dicts over multiprocessing queues. Every message has a
"type" and the "worker" id it comes from or goes to. Replacing the queues with sockets
would make the same protocol work across machines.
"""

from __future__ import annotations

# Scheduler -> worker
ASSIGN = "assign"
STEAL = "steal"
HANG = "hang"
SPEED = "speed"
SHUTDOWN = "shutdown"

# Worker -> scheduler
READY = "ready"
HEARTBEAT = "heartbeat"
STARTED = "started"
DONE = "done"
STOLEN = "stolen"
IDLE = "idle"


def message(kind: str, worker: str, **fields) -> dict:
    return {"type": kind, "worker": worker, **fields}


def make_job(job_id: int, kind: str, units: int, attempt: int = 0) -> dict:
    return {"id": job_id, "kind": kind, "units": units, "attempt": attempt}


# Scheduler -> worker
def assign(worker: str, jobs: list[dict]) -> dict:
    return message(ASSIGN, worker, jobs=jobs)


def steal(worker: str, n: int, thief: str) -> dict:
    return message(STEAL, worker, n=n, thief=thief)


def hang(worker: str, seconds: float | None) -> dict:
    return message(HANG, worker, seconds=seconds)


def speed(worker: str, value: float) -> dict:
    return message(SPEED, worker, speed=value)


def shutdown(worker: str) -> dict:
    return message(SHUTDOWN, worker)


# Worker -> scheduler
def ready(worker: str, pid: int) -> dict:
    return message(READY, worker, pid=pid)


def heartbeat(worker: str, queued: int, running: int | None, completed: int, seq: int) -> dict:
    return message(HEARTBEAT, worker, queued=queued, running=running, completed=completed, seq=seq)


def started(worker: str, job_id: int, expected_ms: float) -> dict:
    return message(STARTED, worker, job_id=job_id, expected_ms=expected_ms)


def done(worker: str, job_id: int, result, cpu_ms: float, wall_ms: float) -> dict:
    return message(DONE, worker, job_id=job_id, result=result, cpu_ms=cpu_ms, wall_ms=wall_ms)


def stolen(worker: str, jobs: list[dict], thief: str) -> dict:
    return message(STOLEN, worker, job_ids=[job["id"] for job in jobs], jobs=jobs, thief=thief)


def idle(worker: str) -> dict:
    return message(IDLE, worker)
