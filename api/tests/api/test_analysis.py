import math

import pytest

from taskgrid.bench import analysis


def test_speedup_efficiency_karp_flatt():
    s = analysis.speedup(1000, 250)
    assert s == 4
    assert analysis.efficiency(s, 4) == 1
    assert analysis.karp_flatt(s, 4) == pytest.approx(0)
    assert analysis.karp_flatt(2.0, 4) == pytest.approx((1 / 2 - 1 / 4) / (1 - 1 / 4))
    assert analysis.karp_flatt(1.0, 1) is None


def test_std_over_repeats():
    assert analysis.std([5.0]) == 0
    assert analysis.std([1.0, 3.0]) == pytest.approx(math.sqrt(2))


@pytest.mark.parametrize("f", [0.0, 0.1, 0.35, 1.0])
def test_fit_amdahl_recovers_exact_serial_fraction(f):
    points = [(p, analysis.amdahl_speedup(f, p)) for p in (1, 2, 4, 8)]
    assert analysis.fit_amdahl(points) == pytest.approx(f)


def test_fit_amdahl_clamps_to_unit_interval():
    assert analysis.fit_amdahl([(2, 3.0), (4, 6.0)]) == 0.0  # superlinear
    assert analysis.fit_amdahl([(2, 0.4), (4, 0.3)]) == 1.0  # slowdown
    assert analysis.fit_amdahl([(1, 1.0)]) == 0.0


def test_scalability_results_shape():
    results = analysis.scalability_results([1000, 1000], {1: [1000, 1000], 2: [520, 540], 4: [300, 300]}, cores=8)
    assert results["serial_ms"] == 1000
    assert [pt["p"] for pt in results["points"]] == [1, 2, 4]
    two = results["points"][1]
    assert two["t_ms"] == 530 and two["speedup"] == pytest.approx(1000 / 530)
    assert two["efficiency"] == pytest.approx(two["speedup"] / 2)
    assert two["t_ms_std"] > 0
    assert results["points"][0]["karp_flatt"] is None
    assert 0 <= results["amdahl"]["f"] <= 1
    assert [c["p"] for c in results["amdahl"]["curve"]] == list(range(1, 9))
    assert results["cores"] == 8


def test_policy_row_means():
    row = analysis.policy_row("work_stealing", "mixed", [
        {"makespan_ms": 100, "latency_ms": {"p95": 10}, "imbalance": 1.1, "steals": 4},
        {"makespan_ms": 200, "latency_ms": {"p95": 30}, "imbalance": 1.3, "steals": 6},
    ])
    assert row == {"policy": "work_stealing", "profile": "mixed", "makespan_ms": 150,
                   "makespan_ms_std": pytest.approx(math.sqrt(5000)), "p95_ms": 20,
                   "imbalance": pytest.approx(1.2), "steals": 5}


def test_fault_rows_overhead_against_baseline():
    rows = analysis.fault_rows({
        "no_fault": [{"makespan_ms": 1000}, {"makespan_ms": 1000}],
        "kill_1": [{"makespan_ms": 1200, "detection_ms": {"mean": 900}, "recovery_ms": {"mean": 300},
                    "lost": 0, "duplicates": 1}],
    })
    assert rows[0]["scenario"] == "no_fault" and rows[0]["overhead_pct"] == 0
    assert rows[1]["overhead_pct"] == pytest.approx(20)
    assert rows[1]["detection_ms"] == 900 and rows[1]["recovery_ms"] == 300
    assert rows[1]["lost"] == 0 and rows[1]["duplicates"] == 1
