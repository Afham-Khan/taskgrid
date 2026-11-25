"""Performance analysis (L10, L13): speedup, efficiency, Karp-Flatt and an Amdahl fit.

Pure functions over measured times, shared by the API experiments and the bench CLI.
"""

from math import sqrt
from statistics import mean


def std(values: list[float]) -> float:
    """Sample standard deviation over repeats (0 for a single measurement)."""
    if len(values) < 2:
        return 0.0
    m = mean(values)
    return sqrt(sum((v - m) ** 2 for v in values) / (len(values) - 1))


def speedup(t_serial: float, t_parallel: float) -> float:
    """S(p) = T_serial / T(p)."""
    return t_serial / t_parallel if t_parallel > 0 else 0.0


def speedup_error(s: float, t_ms: float, t_ms_std: float) -> float:
    """Std of S(p) from the std of T(p) (first-order error propagation: dS/S = dT/T)."""
    return s * t_ms_std / t_ms if t_ms > 0 else 0.0


def efficiency(s: float, p: int) -> float:
    """E(p) = S(p) / p."""
    return s / p


def karp_flatt(s: float, p: int) -> float | None:
    """Experimentally determined serial fraction e = (1/S - 1/p) / (1 - 1/p). Undefined for p = 1."""
    if p <= 1 or s <= 0:
        return None
    return (1 / s - 1 / p) / (1 - 1 / p)


def amdahl_speedup(f: float, p: int) -> float:
    """Amdahl's law: S(p) = 1 / (f + (1 - f) / p)."""
    return 1 / (f + (1 - f) / p)


def fit_amdahl(points: list[tuple[int, float]]) -> float:
    """Fit the serial fraction f to measured (p, S) pairs.

    Amdahl rearranged is linear in f:  1/S - 1/p = f * (1 - 1/p),  i.e. y = f * x.
    Least squares through the origin gives f = sum(x*y) / sum(x*x), clamped to [0, 1].
    """
    xs_ys = [(1 - 1 / p, 1 / s - 1 / p) for p, s in points if p > 1 and s > 0]
    denom = sum(x * x for x, _ in xs_ys)
    if denom == 0:
        return 0.0
    f = sum(x * y for x, y in xs_ys) / denom
    return min(1.0, max(0.0, f))


def amdahl_curve(f: float, ps: list[int]) -> list[dict]:
    return [{"p": p, "speedup": amdahl_speedup(f, p)} for p in ps]


def scalability_results(serial_ms: list[float], times_by_p: dict[int, list[float]], cores_logical: int,
                        cores_physical: int | None) -> dict:
    """Chart-ready results of the scalability experiment. `cores` is kept as the logical count for
    older readers; charts mark `cores_physical` (hyper-threads share a core's execution units)."""
    t_serial = mean(serial_ms)
    points = []
    for p in sorted(times_by_p):
        t = mean(times_by_p[p])
        s = speedup(t_serial, t)
        points.append(
            {
                "p": p,
                "t_ms": t,
                "t_ms_std": std(times_by_p[p]),
                "speedup": s,
                "efficiency": efficiency(s, p),
                "karp_flatt": karp_flatt(s, p),
            }
        )
    f = fit_amdahl([(pt["p"], pt["speedup"]) for pt in points])
    curve_ps = list(range(1, max([*times_by_p, cores_physical or cores_logical, 1]) + 1))
    return {
        "serial_ms": t_serial,
        "serial_ms_std": std(serial_ms),
        "points": points,
        "amdahl": {"f": f, "curve": amdahl_curve(f, curve_ps)},
        "cores": cores_logical,
        "cores_logical": cores_logical,
        "cores_physical": cores_physical,
    }


def _metric(metrics: dict, key: str, sub: str | None = None) -> float:
    value = metrics.get(key)
    if sub is not None:
        value = (value or {}).get(sub)
    return float(value or 0)


def _mean_present(metrics_list: list[dict], key: str, sub: str | None = None) -> float | None:
    """Mean over the repeats that have the value; None when none has it (e.g. no failure)."""
    values = []
    for metrics in metrics_list:
        value = metrics.get(key)
        if sub is not None:
            value = (value or {}).get(sub)
        if value is not None:
            values.append(float(value))
    return mean(values) if values else None


def policy_row(policy: str, profile: str, metrics_list: list[dict]) -> dict:
    """One row of the policies experiment: means over repeats."""
    makespans = [_metric(m, "makespan_ms") for m in metrics_list]
    return {
        "policy": policy,
        "profile": profile,
        "makespan_ms": mean(makespans),
        "makespan_ms_std": std(makespans),
        "p95_ms": mean(_metric(m, "latency_ms", "p95") for m in metrics_list),
        "imbalance": mean(_metric(m, "imbalance") for m in metrics_list),
        "steals": mean(_metric(m, "steals") for m in metrics_list),
    }


def overhead_pct(makespan_ms: float, baseline_ms: float) -> float:
    """Extra time a fault scenario costs compared with the no-fault baseline, in percent."""
    if baseline_ms <= 0:
        return 0.0
    return (makespan_ms - baseline_ms) / baseline_ms * 100


def fault_rows(scenarios: dict[str, list[dict]]) -> list[dict]:
    """Rows of the faults experiment. `scenarios` maps a name ("no_fault", "kill_1", ...) to run metrics."""
    baseline = mean(_metric(m, "makespan_ms") for m in scenarios["no_fault"])
    rows = []
    for name, metrics_list in scenarios.items():
        makespans = [_metric(m, "makespan_ms") for m in metrics_list]
        makespan = mean(makespans)
        rows.append(
            {
                "scenario": name,
                "makespan_ms": makespan,
                "makespan_ms_std": std(makespans),
                "overhead_pct": overhead_pct(makespan, baseline),
                "detection_ms": _mean_present(metrics_list, "detection_ms", "mean"),
                "recovery_ms": _mean_present(metrics_list, "recovery_ms", "mean"),
                "reassigned": mean(_metric(m, "reassigned") for m in metrics_list),
                "lost": sum(int(_metric(m, "lost")) for m in metrics_list),
                "duplicates": sum(int(_metric(m, "duplicates")) for m in metrics_list),
            }
        )
    return rows
