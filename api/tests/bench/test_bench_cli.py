import csv
import time

import pytest

from taskgrid.bench import __main__ as cli

CHARTS = ["1_speedup.png", "2_efficiency.png", "3_karp_flatt.png", "4_policies.png", "5_imbalance.png", "6_faults.png"]


def parse(*argv: str):
    return cli.build_parser().parse_args(list(argv))


def test_defaults_are_all_and_full_size():
    args = parse()
    assert args.experiment == "all" and not args.quick
    settings = cli.resolve_settings(args, cpu_logical=12)
    assert settings["workers"] == [1, 2, 4, 6, 8, 12]
    assert (settings["repeats"], settings["jobs"], settings["mean_units"], settings["pool"]) == (3, 200, 30, 4)


def test_worker_counts_capped_at_logical_cpus():
    assert cli.resolve_settings(parse(), cpu_logical=6)["workers"] == [1, 2, 4, 6]
    assert cli.resolve_settings(parse(), cpu_logical=1)["workers"] == [1]


def test_flags_override_quick_defaults():
    args = parse("policies", "--quick", "--workers", "4", "2", "2", "--repeats", "2", "--jobs", "50",
                 "--mean-units", "8", "--seed", "9", "--pool", "5")
    settings = cli.resolve_settings(args, cpu_logical=12)
    assert args.experiment == "policies"
    assert settings["workers"] == [2, 4]
    assert (settings["repeats"], settings["jobs"], settings["mean_units"], settings["seed"]) == (2, 50, 8, 9)
    assert settings["pool"] == 5 and settings["kills"] == 2


@pytest.mark.parametrize("argv", [
    ["chaos"], ["--workers", "0"], ["--workers", "17"], ["--repeats", "0"], ["--jobs", "6000"],
    ["--mean-units", "4"], ["--pool", "2"], ["--seed", "x"],
])
def test_invalid_arguments_exit(argv, capsys):
    with pytest.raises(SystemExit) as exc:
        parse(*argv)
    assert exc.value.code == 2


def test_experiment_params_match_api_shape():
    settings = cli.resolve_settings(parse("--quick"), cpu_logical=12)
    scal = cli.experiment_params("scalability", settings)
    assert scal["worker_counts"] == [1, 2] and scal["policy"] == "least_loaded"
    assert scal["workload"]["count"] == 60 and scal["workload"]["size_dist"] == "fixed"
    pol = cli.experiment_params("policies", settings)
    assert pol["profiles"] == ["equal", "mixed"] and pol["workers"] == 3
    faults = cli.experiment_params("faults", settings)
    assert faults["kill_count"] == 2 and faults["freeze"] is True


def test_quick_run_writes_full_report(tmp_path, capsys):
    began = time.perf_counter()
    assert cli.main(["--quick", "--out", str(tmp_path)]) == 0
    assert time.perf_counter() - began < 60

    for name in ["scalability.csv", "policies.csv", "faults.csv", "summary.md", *CHARTS]:
        assert (tmp_path / name).stat().st_size > 0, name
    for name in CHARTS:
        assert (tmp_path / name).read_bytes()[:8] == b"\x89PNG\r\n\x1a\n"

    with (tmp_path / "scalability.csv").open() as fh:
        assert [row["p"] for row in csv.DictReader(fh)] == ["1", "2"]
    with (tmp_path / "faults.csv").open() as fh:
        rows = list(csv.DictReader(fh))
    assert [r["scenario"] for r in rows] == ["no_fault", "kill_1", "kill_2", "freeze"]
    assert all(r["lost"] == "0" for r in rows)

    summary = (tmp_path / "summary.md").read_text(encoding="utf-8")
    for heading in ["## Scalability", "## Scheduling policies", "## Fault tolerance"]:
        assert heading in summary
    out = capsys.readouterr().out
    assert "Speedup" in out and "Work stealing" in out and "Freeze 1 worker" in out
