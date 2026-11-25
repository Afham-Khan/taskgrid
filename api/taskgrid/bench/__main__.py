"""Benchmark CLI: `python -m taskgrid.bench [scalability|policies|faults|all]` (`npm run bench`).

Runs the same experiment plans as the dashboard (bench/experiments.py) directly on the engine,
prints a table per experiment and writes CSVs, PNG charts and summary.md to reports/runs/<time>/.
"""

import argparse
import platform
import sys
import time
from datetime import datetime
from pathlib import Path

import psutil

from taskgrid.bench import experiments as plans

REPO_ROOT = Path(__file__).resolve().parents[3]
KINDS = ("scalability", "policies", "faults")
MAX_WORKERS = 16
DEFAULT_WORKER_COUNTS = [1, 2, 4, 6, 8, 12]
POLICIES = ["round_robin", "least_loaded", "work_stealing"]
SCALABILITY_POLICY = "least_loaded"
FAULTS_POLICY = "work_stealing"

FULL = {"repeats": 3, "jobs": 200, "mean_units": 30, "pool": 4, "kills": 2, "heartbeat_ms": 250, "timeout_ms": 1000}
QUICK = {"repeats": 1, "jobs": 60, "mean_units": 15, "pool": 3, "kills": 2, "heartbeat_ms": 100, "timeout_ms": 500,
         "workers": [1, 2]}


def _bounded_int(low: int, high: int):
    def parse(text: str) -> int:
        value = int(text)
        if not low <= value <= high:
            raise argparse.ArgumentTypeError(f"must be between {low} and {high}")
        return value
    return parse


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m taskgrid.bench",
                                     description="Run TaskGrid experiments and write a report with charts.")
    parser.add_argument("experiment", nargs="?", default="all", choices=[*KINDS, "all"],
                        help="which experiment to run (default: all)")
    parser.add_argument("--workers", type=_bounded_int(1, MAX_WORKERS), nargs="+", metavar="P",
                        help="worker counts for scalability (default: 1 2 4 6 8 12, capped at the logical CPU count)")
    parser.add_argument("--pool", type=_bounded_int(3, MAX_WORKERS), metavar="N",
                        help="workers for the policies and faults experiments (default: 4)")
    parser.add_argument("--repeats", type=_bounded_int(1, 10), help="repeats per measurement (default: 3)")
    parser.add_argument("--jobs", type=_bounded_int(1, 5000), help="jobs per run (default: 200)")
    parser.add_argument("--mean-units", type=_bounded_int(5, 500),
                        help="mean job size in units, 1 unit ~ 1 ms of CPU (default: 30)")
    parser.add_argument("--seed", type=int, default=1, help="workload seed (default: 1)")
    parser.add_argument("--quick", action="store_true", help="tiny smoke run (seconds, not for the report)")
    parser.add_argument("--out", type=Path, help="output folder (default: reports/runs/<timestamp>/)")
    return parser


def default_worker_counts(cpu_logical: int) -> list[int]:
    return [p for p in DEFAULT_WORKER_COUNTS if p <= cpu_logical] or [1]


def resolve_settings(args: argparse.Namespace, cpu_logical: int) -> dict:
    """Flags win over the --quick or full defaults."""
    base = QUICK if args.quick else FULL
    settings = {key: getattr(args, key, None) or base[key] for key in ("repeats", "jobs", "mean_units", "pool")}
    settings["workers"] = sorted(set(args.workers or base.get("workers") or default_worker_counts(cpu_logical)))
    settings.update(seed=args.seed, quick=args.quick, kills=min(base["kills"], settings["pool"] - 1),
                    heartbeat_ms=base["heartbeat_ms"], timeout_ms=base["timeout_ms"])
    return settings


def experiment_params(kind: str, s: dict) -> dict:
    """Experiment params in the same shape the API stores (§4.2), with workloads modelled on the presets."""
    workload = {"count": s["jobs"], "mean_units": s["mean_units"], "arrival": "burst", "rate": 50.0, "seed": s["seed"]}
    common = {"repeats": s["repeats"], "heartbeat_ms": s["heartbeat_ms"], "timeout_ms": s["timeout_ms"]}
    if kind == "scalability":
        return {**common, "workload": {**workload, "kind": "primes", "size_dist": "fixed"},
                "worker_counts": s["workers"], "policy": SCALABILITY_POLICY}
    if kind == "policies":
        return {**common, "workload": {**workload, "kind": "hash", "size_dist": "skewed"},
                "profiles": ["equal", "mixed"], "policies": POLICIES, "workers": s["pool"]}
    return {**common, "workload": {**workload, "kind": "mixed", "size_dist": "uniform"},
            "policy": FAULTS_POLICY, "workers": s["pool"], "kill_count": s["kills"], "at_fraction": 0.3,
            "freeze": True}


class Progress:
    def __init__(self, kind: str, total: int):
        self.kind, self.total, self.done = kind, total, 0

    def step(self, label: str, value_ms: float) -> None:
        self.done += 1
        print(f"  [{self.done:>3}/{self.total}] {self.kind:<11} {label:<28} {value_ms:>9,.0f} ms", flush=True)


def engine_run(progress: Progress):
    from taskgrid.engine import EngineRun
    from taskgrid.engine.jobs import calibrate

    def run(config: dict, label: str) -> dict:
        engine = EngineRun(config, units_per_ms=calibrate())
        engine.start()
        try:
            result = engine.wait()
        except BaseException:
            engine.stop()
            engine.wait(30)
            raise
        if result.status != "completed":
            raise RuntimeError(f"Run '{label}' ended with status {result.status}.")
        progress.step(label, result.metrics["makespan_ms"])
        return dict(result.metrics)
    return run


def serial_run(progress: Progress):
    from taskgrid.engine import run_serial_isolated
    from taskgrid.engine.jobs import calibrate

    def serial(workload: dict, label: str) -> float:
        makespan_ms = float(run_serial_isolated(workload, calibrate()).makespan_ms)  # same path as the API
        progress.step(label, makespan_ms)
        return makespan_ms
    return serial


def run_experiment(kind: str, params: dict, cpu_logical: int, cpu_physical: int | None) -> dict:
    progress = Progress(kind, plans.planned_runs(kind, params))
    if kind == "scalability":
        return plans.scalability(params, engine_run(progress), serial_run(progress), cpu_logical, cpu_physical)
    if kind == "policies":
        return plans.policies(params, engine_run(progress))
    return plans.faults(params, engine_run(progress))


def write_charts(kind: str, results: dict, out: Path, cpu_physical: int | None) -> list[Path]:
    from taskgrid.bench import charts  # matplotlib loads here, never in the spawned worker processes

    if kind == "scalability":
        return [
            charts.speedup_chart(results, SCALABILITY_POLICY, cpu_physical, out / "1_speedup.png"),
            charts.efficiency_chart(results, SCALABILITY_POLICY, cpu_physical, out / "2_efficiency.png"),
            charts.karp_flatt_chart(results, SCALABILITY_POLICY, cpu_physical, out / "3_karp_flatt.png"),
        ]
    if kind == "policies":
        return [charts.policies_chart(results, out / "4_policies.png"),
                charts.imbalance_chart(results, out / "5_imbalance.png")]
    return [charts.faults_chart(results, FAULTS_POLICY, out / "6_faults.png")]


def main(argv: list[str] | None = None) -> int:
    from taskgrid.bench import report

    args = build_parser().parse_args(argv)
    cpu_logical = psutil.cpu_count(logical=True) or 1
    cpu_physical = psutil.cpu_count(logical=False)
    settings = resolve_settings(args, cpu_logical)
    kinds = list(KINDS) if args.experiment == "all" else [args.experiment]
    created = datetime.now()
    out = args.out or REPO_ROOT / "reports" / "runs" / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)

    print(f"TaskGrid bench: {', '.join(kinds)} | {cpu_logical} logical CPUs, {cpu_physical} physical cores | "
          f"repeats {settings['repeats']}, jobs {settings['jobs']}, mean units {settings['mean_units']}"
          f"{' | quick' if settings['quick'] else ''}", flush=True)
    results, files = {}, []
    began = time.perf_counter()
    for kind in kinds:
        params = experiment_params(kind, settings)
        results[kind] = run_experiment(kind, params, cpu_logical, cpu_physical)
        print("\n" + report.console_table(kind, results[kind]) + "\n", flush=True)
        files.append(report.write_csv(kind, results[kind], out / f"{kind}.csv"))
        files += write_charts(kind, results[kind], out, cpu_physical)

    meta = {**settings, "created": created.strftime("%Y-%m-%d %H:%M"), "cpu_logical": cpu_logical,
            "cpu_physical": cpu_physical, "platform": f"{platform.system()} {platform.release()}, "
            f"Python {platform.python_version()}", "scalability_policy": SCALABILITY_POLICY,
            "faults_policy": FAULTS_POLICY, "files": [p.name for p in files]}
    report.write_summary(out / "summary.md", results, meta)
    print(f"Done in {time.perf_counter() - began:.0f} s. Report: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
