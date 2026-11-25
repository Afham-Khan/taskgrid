"""Serial baseline: the same jobs, one process, no messaging.

PDC concept: performance analysis (L10, L13). T_serial is the reference for
speedup S(p) = T_serial / T(p), efficiency and the Karp-Flatt serial fraction, and its
checksum is the correctness reference for every parallel run of the same workload.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

from .config import WorkloadSpec
from .jobs import calibrate, checksum, execute
from .workload import generate


@dataclass
class SerialResult:
    makespan_ms: float
    checksum: str
    completed: int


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
