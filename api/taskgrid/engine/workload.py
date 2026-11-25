"""Workload generation: which jobs exist, how big they are and when they arrive.

PDC concepts: load balancing (L4) and scheduling (L14). A `skewed` (heavy-tailed) size
distribution creates a few very large jobs, which is exactly where a naive policy leaves
some workers idle while others are overloaded. `stream` arrivals follow a Poisson process
(exponential gaps at `rate` jobs/s), the classic model of independent requests.
Everything is driven by the seed, so the same spec always produces the same workload.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass

from .config import WorkloadSpec
from .jobs import KINDS
from .messages import make_job

SKEW_SIGMA = 1.0  # spread of the log-normal size distribution
SKEW_MAX_FACTOR = 20  # largest skewed job = 20 x mean


@dataclass(frozen=True)
class PlannedJob:
    arrival_ms: float
    job: dict


def _size(rng: random.Random, spec: WorkloadSpec) -> int:
    mean = spec.mean_units
    if spec.size_dist == "fixed":
        return mean
    if spec.size_dist == "uniform":
        return rng.randint(max(1, mean // 2), mean + mean // 2)
    # skewed: log-normal with the same mean, capped so one job cannot dominate forever
    mu = math.log(mean) - SKEW_SIGMA**2 / 2
    return max(1, min(SKEW_MAX_FACTOR * mean, round(rng.lognormvariate(mu, SKEW_SIGMA))))


def generate(spec: WorkloadSpec) -> list[PlannedJob]:
    """Jobs with ids 1..count, sorted by arrival time (ms after run start)."""
    kind_rng = random.Random(f"kind:{spec.seed}")
    size_rng = random.Random(f"size:{spec.seed}")
    arrival_rng = random.Random(f"arrival:{spec.seed}")
    planned = []
    clock_ms = 0.0
    for job_id in range(1, spec.count + 1):
        kind = kind_rng.choice(KINDS) if spec.kind == "mixed" else spec.kind
        if spec.arrival == "stream" and job_id > 1:
            clock_ms += arrival_rng.expovariate(spec.rate) * 1000
        planned.append(PlannedJob(round(clock_ms, 3), make_job(job_id, kind, _size(size_rng, spec))))
    return planned
