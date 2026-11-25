"""Experiment plans (L10 performance analysis, L13 scalability, L2 fault tolerance).

Decides which engine runs each experiment makes and turns their metrics into chart-ready
results. It never touches the database: the caller passes `run(config, label) -> metrics` and,
for scalability, `serial(workload, label) -> makespan_ms`. The API (which stores every run)
and the bench CLI (which runs the engine directly) both use these functions, so they produce
the same numbers.
"""

from collections.abc import Callable
from statistics import mean

from taskgrid.api.presets import profile_speeds
from taskgrid.bench import analysis

RunFn = Callable[[dict, str], dict]
SerialFn = Callable[[dict, str], float]


def engine_config(params: dict, *, policy: str, speeds: list[float], faults: list[dict] | None = None) -> dict:
    """RunConfig dict for one measured run. Experiments never restart workers automatically."""
    return {
        "policy": policy,
        "workers": [{"speed": s} for s in speeds],
        "workload": params["workload"],
        "heartbeat_ms": params["heartbeat_ms"],
        "timeout_ms": params["timeout_ms"],
        "auto_restart": False,
        "faults": faults or [],
    }


def planned_runs(kind: str, params: dict) -> int:
    """How many measurements (serial + engine runs) the experiment makes, for progress bars."""
    repeats = params["repeats"]
    if kind == "scalability":
        return repeats * (1 + len(params["worker_counts"]))
    if kind == "policies":
        return repeats * len(params["profiles"]) * len(params["policies"])
    if kind == "faults":
        return repeats * (1 + params["kill_count"] + (1 if params.get("freeze") else 0))
    raise ValueError(f"Unknown experiment kind {kind!r}")


def scalability(params: dict, run: RunFn, serial: SerialFn, cores_logical: int, cores_physical: int | None) -> dict:
    """T_serial once per repeat, then T(p) for every worker count p, all on equal-speed workers.
    Always a burst: with stream arrivals T(p) would measure the arrival rate, not the workers."""
    params = {**params, "workload": {**params["workload"], "arrival": "burst"}}
    repeats = params["repeats"]
    serial_ms = [serial(params["workload"], f"serial r{r}") for r in range(1, repeats + 1)]
    times: dict[int, list[float]] = {}
    for count in params["worker_counts"]:
        config = engine_config(params, policy=params["policy"], speeds=[1.0] * count)
        times[count] = [float(run(config, f"p={count} r{r}")["makespan_ms"]) for r in range(1, repeats + 1)]
    return analysis.scalability_results(serial_ms, times, cores_logical, cores_physical)


def policies(params: dict, run: RunFn) -> dict:
    """Every policy on every worker profile (equal speeds vs heterogeneous speeds)."""
    rows = []
    for profile in params["profiles"]:
        speeds = profile_speeds(profile, params["workers"])
        for policy in params["policies"]:
            config = engine_config(params, policy=policy, speeds=speeds)
            metrics = [run(config, f"{policy} {profile} r{r}") for r in range(1, params["repeats"] + 1)]
            rows.append(analysis.policy_row(policy, profile, metrics))
    return {"rows": rows, "workers": params["workers"]}


def fault_scenarios(kill_count: int, at_ms: int, freeze: bool) -> dict[str, list[dict]]:
    """Faults per scenario: kill W1..Wk at `at_ms`; optionally freeze W1 (caught only by heartbeat timeout)."""
    scenarios = {
        f"kill_{k}": [{"at_ms": at_ms, "action": "kill", "worker": f"W{i}"} for i in range(1, k + 1)]
        for k in range(1, kill_count + 1)
    }
    if freeze:
        scenarios["freeze"] = [{"at_ms": at_ms, "action": "hang", "worker": "W1", "seconds": None}]
    return scenarios


def faults(params: dict, run: RunFn) -> dict:
    """No-fault baseline first; faults are injected at `at_fraction` of the baseline makespan."""
    repeats, policy = params["repeats"], params["policy"]
    speeds = [1.0] * params["workers"]
    baseline_config = engine_config(params, policy=policy, speeds=speeds)
    measured = {"no_fault": [run(baseline_config, f"no_fault r{r}") for r in range(1, repeats + 1)]}
    at_ms = int(mean(m["makespan_ms"] for m in measured["no_fault"]) * params["at_fraction"])
    for name, fault_list in fault_scenarios(params["kill_count"], at_ms, bool(params.get("freeze"))).items():
        config = engine_config(params, policy=policy, speeds=speeds, faults=fault_list)
        measured[name] = [run(config, f"{name} r{r}") for r in range(1, repeats + 1)]
    return {"rows": analysis.fault_rows(measured), "at_ms": at_ms, "workers": params["workers"]}
