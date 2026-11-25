from taskgrid.bench import experiments as plans

WORKLOAD = {"kind": "primes", "count": 10, "size_dist": "fixed", "mean_units": 5, "arrival": "burst", "rate": 50.0, "seed": 1}
ENGINE = {"heartbeat_ms": 100, "timeout_ms": 500, "repeats": 2}


class FakeEngine:
    """Records every planned run and answers with makespan = 1000 / workers."""

    def __init__(self):
        self.calls = []

    def run(self, config: dict, label: str) -> dict:
        self.calls.append((config, label))
        faults = config["faults"]
        return {"makespan_ms": 1000 / len(config["workers"]) + 100 * len(faults), "latency_ms": {"p95": 50},
                "imbalance": 1.0, "steals": 0, "lost": 0, "duplicates": 0,
                "detection_ms": {"mean": 5} if faults else None, "recovery_ms": {"mean": 40} if faults else None,
                "reassigned": 3 if faults else 0}

    def serial(self, workload: dict, label: str) -> float:
        self.calls.append((workload, label))
        return 1000.0


def test_scalability_plan_matches_planned_runs():
    fake = FakeEngine()
    params = {**ENGINE, "workload": WORKLOAD, "worker_counts": [1, 2, 4], "policy": "least_loaded"}
    results = plans.scalability(params, fake.run, fake.serial, cores_logical=8, cores_physical=4)
    assert len(fake.calls) == plans.planned_runs("scalability", params) == 8
    assert [round(p["speedup"], 6) for p in results["points"]] == [1.0, 2.0, 4.0]
    assert results["amdahl"]["f"] == 0
    config = fake.calls[-1][0]
    assert config["policy"] == "least_loaded" and len(config["workers"]) == 4 and config["auto_restart"] is False


def test_scalability_plan_forces_burst_arrival():
    fake = FakeEngine()
    params = {**ENGINE, "workload": {**WORKLOAD, "arrival": "stream"}, "worker_counts": [2], "policy": "least_loaded"}
    plans.scalability(params, fake.run, fake.serial, cores_logical=8, cores_physical=4)
    workloads = [call[0] if "workload" not in call[0] else call[0]["workload"] for call in fake.calls]
    assert [w["arrival"] for w in workloads] == ["burst"] * 4
    assert params["workload"]["arrival"] == "stream"  # the caller's params are not modified


def test_policies_plan_uses_profile_speeds():
    fake = FakeEngine()
    params = {**ENGINE, "workload": WORKLOAD, "profiles": ["equal", "mixed"], "workers": 4,
              "policies": ["round_robin", "work_stealing"]}
    results = plans.policies(params, fake.run)
    assert len(fake.calls) == plans.planned_runs("policies", params) == 8
    assert [(r["profile"], r["policy"]) for r in results["rows"]] == [
        ("equal", "round_robin"), ("equal", "work_stealing"), ("mixed", "round_robin"), ("mixed", "work_stealing")]
    assert [w["speed"] for w in fake.calls[-1][0]["workers"]] == [1.0, 1.0, 0.5, 0.25]


def test_faults_plan_kills_and_freeze_at_fraction_of_baseline():
    fake = FakeEngine()
    params = {**ENGINE, "workload": WORKLOAD, "policy": "work_stealing", "workers": 4, "kill_count": 2,
              "at_fraction": 0.3, "freeze": True}
    results = plans.faults(params, fake.run)
    assert len(fake.calls) == plans.planned_runs("faults", params) == 8
    assert results["at_ms"] == 75
    assert [r["scenario"] for r in results["rows"]] == ["no_fault", "kill_1", "kill_2", "freeze"]
    faults_by_label = {label: config["faults"] for config, label in fake.calls}
    assert [f["worker"] for f in faults_by_label["kill_2 r1"]] == ["W1", "W2"]
    assert faults_by_label["freeze r1"] == [{"at_ms": 75, "action": "hang", "worker": "W1", "seconds": None}]


def test_faults_plan_without_freeze_matches_api_scenarios():
    params = {**ENGINE, "workload": WORKLOAD, "policy": "work_stealing", "workers": 3, "kill_count": 1, "at_fraction": 0.5}
    results = plans.faults(params, FakeEngine().run)
    assert [r["scenario"] for r in results["rows"]] == ["no_fault", "kill_1"]
    assert plans.planned_runs("faults", params) == 4
