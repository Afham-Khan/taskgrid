"""Run metrics: how fast, how balanced and how correct a run was.

PDC concept: performance analysis (L10). From the per-job and per-worker records we
compute makespan, throughput, latency/wait percentiles, utilization, load imbalance,
fault detection and recovery times, and a checksum that proves the parallel result
equals the serial one.
"""

from __future__ import annotations

import math

from .jobs import checksum


def percentile(sorted_values: list[float], q: float) -> float | None:
    """Linear-interpolated percentile (q in 0..100) of an already sorted list."""
    if not sorted_values:
        return None
    position = (len(sorted_values) - 1) * q / 100
    low, high = math.floor(position), math.ceil(position)
    if low == high:
        return float(sorted_values[low])
    return sorted_values[low] + (sorted_values[high] - sorted_values[low]) * (position - low)


def _mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _round(value: float | None, digits: int = 1) -> float | None:
    return None if value is None else round(value, digits)


def _summary(values: list[float], *qs: float) -> dict:
    ordered = sorted(values)
    out = {"mean": _round(_mean(ordered))}
    for q in qs:
        out[f"p{q:g}"] = _round(percentile(ordered, q))
    return out


def _mean_max(values: list[float]) -> dict | None:
    if not values:
        return None
    return {"mean": _round(_mean(values)), "max": _round(max(values))}


def imbalance(busy_ms: list[float]) -> float | None:
    """max busy / mean busy (1.0 = perfectly balanced)."""
    mean = _mean(busy_ms)
    if mean is None:
        return None
    return round(max(busy_ms) / mean, 3) if mean > 0 else 1.0


def utilization(worker: dict) -> float:
    alive = worker["alive_ms"]
    return round(min(1.0, worker["busy_ms"] / alive), 3) if alive > 0 else 0.0


def compute_metrics(*, total: int, jobs: list[dict], workers: list[dict], results: dict[int, object],
                    counters: dict, failures: list[dict], whole_run_workers: set[str], stopped: bool = False) -> dict:
    """`jobs`/`workers` are the run_jobs/run_workers rows, `results` maps job id -> result,
    `counters` holds duplicates, late_ignored, reassigned, steals and stolen_jobs, `failures` holds
    FailureRecord dicts, `whole_run_workers` are the ids alive from start to end, `stopped` is true
    when the run was cancelled (its unfinished jobs are then dropped, not lost)."""
    done = [j for j in jobs if j["completed_ms"] is not None]
    completed = len(done)
    unfinished = total - completed
    makespan = (max(j["completed_ms"] for j in done) - min(j["submitted_ms"] for j in done)) if done else 0
    detections = [f["dead_ms"] - f["fault_ms"] for f in failures if f["fault_ms"] is not None]
    recoveries = [f["recovered_ms"] - f["dead_ms"] for f in failures if f["recovered_ms"] is not None]
    return {
        "total": total,
        "makespan_ms": _round(makespan),
        "throughput_jps": _round(completed / (makespan / 1000), 2) if makespan > 0 else 0.0,
        "latency_ms": _summary([j["completed_ms"] - j["submitted_ms"] for j in done], 50, 95, 99),
        "wait_ms": _summary([j["started_ms"] - j["submitted_ms"] for j in done], 95),
        "utilization": {w["worker_id"]: utilization(w) for w in workers},
        "imbalance": imbalance([w["busy_ms"] for w in workers if w["worker_id"] in whole_run_workers]),
        "completed": completed,
        "lost": 0 if stopped else unfinished,
        "dropped": unfinished if stopped else 0,
        "duplicates": counters.get("duplicates", 0),
        "late_ignored": counters.get("late_ignored", 0),
        "reassigned": counters.get("reassigned", 0),
        "steals": counters.get("steals", 0),
        "stolen_jobs": counters.get("stolen_jobs", 0),
        "failures": len(failures),
        "detection_ms": _mean_max(detections),
        "recovery_ms": _mean_max(recoveries),
        "checksum": checksum(results),
    }
