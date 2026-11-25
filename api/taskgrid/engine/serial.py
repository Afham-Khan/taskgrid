"""Serial baseline: the same jobs, one process, no messaging.

PDC concept: performance analysis (L10, L13). T_serial is the reference for
speedup S(p) = T_serial / T(p), efficiency and the Karp-Flatt serial fraction, and its
checksum is the correctness reference for every parallel run of the same workload.

Experiments run it with `run_serial_isolated`: in a child process of its own, like the
workers, so it does not compete with the API (or anything else in the caller's process)
for the interpreter, and it can be cancelled at once by terminating that process.
"""

from __future__ import annotations

import multiprocessing
import queue
import threading
import time
from dataclasses import asdict, dataclass

from .config import WorkloadSpec
from .jobs import calibrate, checksum, execute
from .workload import generate

POLL_S = 0.05


@dataclass
class SerialResult:
    makespan_ms: float
    checksum: str
    completed: int


class SerialCancelled(Exception):
    """The serial baseline was cancelled before it finished."""


def run_serial(workload: WorkloadSpec | dict, units_per_ms: dict[str, float] | None = None) -> SerialResult:
    """Execute every job back to back (arrival times are ignored: no waiting)."""
    if isinstance(workload, dict):
        workload = WorkloadSpec.from_dict(workload)
    units_per_ms = units_per_ms or calibrate()
    planned = generate(workload)
    begin = time.perf_counter()
    results = {p.job["id"]: execute(p.job, units_per_ms) for p in planned}
    makespan_ms = (time.perf_counter() - begin) * 1000
    return SerialResult(round(makespan_ms, 1), checksum(results), len(results))


def _serial_process(workload: dict, units_per_ms: dict[str, float], results) -> None:
    """Child process entry point (top-level so the `spawn` start method can import it)."""
    results.put(asdict(run_serial(workload, units_per_ms)))


def run_serial_isolated(workload: WorkloadSpec | dict, units_per_ms: dict[str, float] | None = None,
                        cancel: threading.Event | None = None) -> SerialResult:
    """run_serial in a child process. Setting `cancel` terminates it and raises SerialCancelled."""
    if isinstance(workload, WorkloadSpec):
        workload = workload.to_dict()
    units_per_ms = units_per_ms or calibrate()  # same calibration as the engine runs it is compared with
    ctx = multiprocessing.get_context("spawn")
    results = ctx.Queue()
    process = ctx.Process(target=_serial_process, args=(workload, units_per_ms, results),
                          name="taskgrid-serial", daemon=True)
    process.start()
    try:
        while True:
            if cancel is not None and cancel.is_set():
                raise SerialCancelled()
            try:
                return SerialResult(**results.get(timeout=POLL_S))
            except queue.Empty:
                if process.exitcode is not None:
                    try:
                        return SerialResult(**results.get(timeout=1.0))
                    except queue.Empty:
                        raise RuntimeError(f"serial baseline process exited with code {process.exitcode}") from None
    finally:
        if process.is_alive():
            process.kill()
        process.join(2.0)
        results.cancel_join_thread()
        results.close()
