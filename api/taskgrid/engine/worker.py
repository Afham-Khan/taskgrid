"""A worker process: one simulated machine of the cluster.

PDC concepts: MIMD + multithreading (L7), message passing (L6), heterogeneity (L4).
Each worker is a separate OS process (its own memory, its own CPU core). Inside it,
three threads cooperate around a local job queue:

- main thread: takes jobs from the HEAD of the local queue (FIFO) and executes them;
- receiver thread: reads the inbox (assign, steal, hang, speed, shutdown); a steal
  removes jobs from the TAIL, the end the owner will reach last;
- heartbeat thread: tells the scheduler "I am alive" every `heartbeat_ms`.

A worker with speed < 1 sleeps `cpu_ms * (1/speed - 1)` after each job, simulating a
slower machine without using extra CPU. A "hang" freezes heartbeats, work and replies,
like a frozen machine or a network partition.
"""

from __future__ import annotations

import multiprocessing
import os
import queue
import threading
import time
from collections import deque

from . import messages as msg
from .jobs import execute

HANG_POLL_S = 0.05


class WorkerState:
    """State shared by the worker's three threads, guarded by one condition variable."""

    def __init__(self, speed: float) -> None:
        self.cond = threading.Condition()
        self.queue: deque[dict] = deque()
        self.speed = speed
        self.running: dict | None = None
        self.completed = 0
        self.hung_until = 0.0  # time.monotonic() deadline; math.inf = frozen until killed
        self.stopping = threading.Event()

    def is_hung(self) -> bool:
        return time.monotonic() < self.hung_until

    def wait_while_hung(self) -> None:
        """Caller holds `cond`. Block while the worker is frozen."""
        while self.is_hung() and not self.stopping.is_set():
            self.cond.wait(HANG_POLL_S)


def _run_jobs(worker_id: str, state: WorkerState, outbox, units_per_ms: dict) -> None:
    """Main thread: execute jobs from the head of the local queue."""
    while True:
        with state.cond:
            while not state.stopping.is_set() and (state.is_hung() or not state.queue):
                state.cond.wait(HANG_POLL_S)
            if state.stopping.is_set():
                return
            job = state.queue.popleft()
            state.running = job
            speed = state.speed
        outbox.put(msg.started(worker_id, job["id"], expected_ms=job["units"] / speed))

        begin = time.perf_counter()
        result = execute(job, units_per_ms)
        cpu_ms = (time.perf_counter() - begin) * 1000
        if state.speed < 1:
            time.sleep(cpu_ms * (1 / state.speed - 1) / 1000)
        wall_ms = (time.perf_counter() - begin) * 1000

        with state.cond:
            state.wait_while_hung()
            if state.stopping.is_set():
                return
            state.running = None
            state.completed += 1
            now_idle = not state.queue
        outbox.put(msg.done(worker_id, job["id"], result, round(cpu_ms, 3), round(wall_ms, 3)))
        if now_idle:
            outbox.put(msg.idle(worker_id))


def _steal_from_tail(state: WorkerState, n: int) -> list[dict]:
    taken = []
    while state.queue and len(taken) < n:
        taken.append(state.queue.pop())
    taken.reverse()
    return taken


def _receive(worker_id: str, state: WorkerState, inbox, outbox) -> None:
    """Receiver thread: apply scheduler messages to the local state.

    It never blocks on a freeze: shutdown, hang and speed take effect at once even while
    frozen (a new hang replaces the current one, counted from now), and assigned jobs are
    queued. Only replies wait: a steal that arrives while frozen is answered after the freeze.
    """
    deferred_steals: list[dict] = []
    while True:
        try:
            message = inbox.get(timeout=HANG_POLL_S)
        except queue.Empty:
            message = None
        if message is not None and message["type"] == msg.SHUTDOWN:
            state.stopping.set()
            with state.cond:
                state.cond.notify_all()
            return
        with state.cond:
            if message is not None:
                kind = message["type"]
                if kind == msg.ASSIGN:
                    state.queue.extend(message["jobs"])
                elif kind == msg.STEAL:
                    deferred_steals.append(message)
                elif kind == msg.HANG:
                    seconds = message["seconds"]
                    state.hung_until = float("inf") if seconds is None else time.monotonic() + seconds
                elif kind == msg.SPEED:
                    state.speed = message["speed"]
            if deferred_steals and not state.is_hung():
                for steal in deferred_steals:
                    outbox.put(msg.stolen(worker_id, _steal_from_tail(state, steal["n"]), steal["thief"]))
                deferred_steals.clear()
            state.cond.notify_all()


def _send_heartbeats(worker_id: str, state: WorkerState, outbox, heartbeat_ms: int) -> None:
    """Heartbeat thread: prove liveness; exit if the scheduler's process has died."""
    parent = multiprocessing.parent_process()
    seq = 0
    while not state.stopping.wait(heartbeat_ms / 1000):
        if parent is not None and not parent.is_alive():
            os._exit(1)  # never outlive the scheduler (no orphan processes)
        with state.cond:
            if state.is_hung():
                continue
            queued = len(state.queue)
            running = state.running["id"] if state.running else None
            completed = state.completed
        seq += 1
        outbox.put(msg.heartbeat(worker_id, queued, running, completed, seq))


def worker_main(worker_id: str, inbox, outbox, speed: float, heartbeat_ms: int, units_per_ms: dict) -> None:
    """Process entry point (top-level so the `spawn` start method can import it)."""
    outbox.cancel_join_thread()  # at exit, do not block on messages nobody will read
    state = WorkerState(speed)
    threading.Thread(target=_receive, args=(worker_id, state, inbox, outbox), daemon=True).start()
    threading.Thread(target=_send_heartbeats, args=(worker_id, state, outbox, heartbeat_ms), daemon=True).start()
    outbox.put(msg.ready(worker_id, os.getpid()))
    _run_jobs(worker_id, state, outbox, units_per_ms)
