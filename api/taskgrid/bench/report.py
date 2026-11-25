"""Benchmark output: console tables, one CSV per experiment and a plain-English summary.md."""

import csv
from pathlib import Path

from taskgrid.bench import analysis
from taskgrid.bench.charts import policy_label, profile_label, scenario_label

# Tables: (title, headers, rows of already formatted cells)


def format_table(title: str, headers: list[str], rows: list[list[str]]) -> str:
    widths = [max(len(h), *(len(r[i]) for r in rows)) for i, h in enumerate(headers)]

    def line(cells: list[str]) -> str:
        return "  ".join(c.ljust(w) if i == 0 else c.rjust(w) for i, (c, w) in enumerate(zip(cells, widths)))

    rule = "-" * len(line(headers))
    return "\n".join([title, rule, line(headers), rule, *(line(r) for r in rows), rule])


NOISY_STD_FRACTION = 0.10


def _ms(value: float | None) -> str:
    return "-" if value is None else f"{value:,.0f}"


def noisy_measurements(results: dict) -> list[str]:
    """Measurements whose std over repeats is above 10 % of their mean (a busy machine)."""
    def noisy(mean_ms: float, std_ms: float) -> bool:
        return mean_ms > 0 and std_ms > NOISY_STD_FRACTION * mean_ms

    found = []
    if "scalability" in results:
        scal = results["scalability"]
        if noisy(scal["serial_ms"], scal["serial_ms_std"]):
            found.append("serial baseline")
        found += [f"scalability p={pt['p']}" for pt in scal["points"] if noisy(pt["t_ms"], pt["t_ms_std"])]
    if "policies" in results:
        found += [f"{policy_label(r['policy'])} / {profile_label(r['profile']).lower()}"
                  for r in results["policies"]["rows"] if noisy(r["makespan_ms"], r["makespan_ms_std"])]
    if "faults" in results:
        found += [scenario_label(r["scenario"]) for r in results["faults"]["rows"]
                  if noisy(r["makespan_ms"], r["makespan_ms_std"])]
    return found


def scalability_table(results: dict) -> tuple[list[str], list[list[str]]]:
    headers = ["Workers", "T(p) ms", "std ms", "Speedup", "std", "Efficiency", "Karp-Flatt", "Amdahl fit"]
    curve = {c["p"]: c["speedup"] for c in results["amdahl"]["curve"]}
    rows = [["serial", _ms(results["serial_ms"]), _ms(results["serial_ms_std"]), "1.00", "", "", "", ""]]
    for pt in results["points"]:
        kf = pt["karp_flatt"]
        rows.append([
            str(pt["p"]), _ms(pt["t_ms"]), _ms(pt["t_ms_std"]), f"{pt['speedup']:.2f}",
            f"{analysis.speedup_error(pt['speedup'], pt['t_ms'], pt['t_ms_std']):.2f}",
            f"{pt['efficiency'] * 100:.0f} %", "-" if kf is None else f"{kf * 100:.1f} %",
            f"{curve.get(pt['p'], analysis.amdahl_speedup(results['amdahl']['f'], pt['p'])):.2f}",
        ])
    return headers, rows


def policies_table(results: dict) -> tuple[list[str], list[list[str]]]:
    headers = ["Profile", "Policy", "Makespan ms", "std ms", "p95 ms", "Imbalance", "Steals"]
    rows = [[profile_label(r["profile"]), policy_label(r["policy"]), _ms(r["makespan_ms"]), _ms(r["makespan_ms_std"]),
             _ms(r["p95_ms"]), f"{r['imbalance']:.2f}", f"{r['steals']:.0f}"] for r in results["rows"]]
    return headers, rows


def faults_table(results: dict) -> tuple[list[str], list[list[str]]]:
    headers = ["Scenario", "Makespan ms", "std ms", "Overhead", "Detection ms", "Jobs moved", "Recovery ms", "Lost",
               "Duplicates"]
    rows = []
    for r in results["rows"]:
        baseline = r["scenario"] == "no_fault"
        rows.append([
            scenario_label(r["scenario"]), _ms(r["makespan_ms"]), _ms(r["makespan_ms_std"]),
            "-" if baseline else f"{r['overhead_pct']:+.1f} %",
            "-" if baseline else _ms(r["detection_ms"]), "-" if baseline else f"{r['reassigned']:.0f}",
            "-" if baseline else _ms(r["recovery_ms"]), str(r["lost"]), str(r["duplicates"]),
        ])
    return headers, rows


TABLES = {"scalability": scalability_table, "policies": policies_table, "faults": faults_table}
TITLES = {"scalability": "Scalability", "policies": "Scheduling policies", "faults": "Fault tolerance"}


def console_table(kind: str, results: dict) -> str:
    headers, rows = TABLES[kind](results)
    return format_table(TITLES[kind], headers, rows)


# CSV (raw numbers, no formatting)


def write_csv(kind: str, results: dict, path: Path) -> Path:
    if kind == "scalability":
        curve = {c["p"]: c["speedup"] for c in results["amdahl"]["curve"]}
        rows = [{**pt, "speedup_std": analysis.speedup_error(pt["speedup"], pt["t_ms"], pt["t_ms_std"]),
                 "amdahl_speedup": curve.get(pt["p"]), "serial_ms": results["serial_ms"],
                 "amdahl_f": results["amdahl"]["f"]} for pt in results["points"]]
    else:
        rows = results["rows"]
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    return path


# Summary


def flattening_point(points: list[dict]) -> int | None:
    """First worker count where an extra worker adds less than half of the ideal +1 speedup."""
    for prev, cur in zip(points, points[1:]):
        gain_per_worker = (cur["speedup"] - prev["speedup"]) / (cur["p"] - prev["p"])
        if gain_per_worker < 0.5:
            return cur["p"]
    return None


def scalability_summary(results: dict, policy: str, physical_cores: int | None) -> list[str]:
    points = results["points"]
    best = max(points, key=lambda pt: pt["speedup"])
    last = points[-1]
    f = results["amdahl"]["f"]
    flat = flattening_point(points)
    limit = f"{1 / f:.1f}×" if f > 0 else "unbounded"
    text = (f"The serial baseline took {_ms(results['serial_ms'])} ms. The best speedup was {best['speedup']:.2f}× on "
            f"{best['p']} workers, and efficiency at {last['p']} workers was {last['efficiency'] * 100:.0f} %. ")
    if flat is not None:
        text += f"Speedup flattens from about {flat} workers (each extra worker adds less than half of the ideal). "
    else:
        text += "Speedup keeps growing close to linearly over the measured range. "
    text += (f"The fitted Amdahl serial fraction is f = {f:.3f} ({f * 100:.1f} %), which caps the speedup at {limit}; "
             "it stands for the work only the single scheduler thread can do (dispatching jobs, handling every "
             "message) and the idle tail at the end of the run, since worker start-up is not timed.")
    if physical_cores and last["p"] > physical_cores:
        text += (f" Beyond {physical_cores} physical cores the extra workers share cores through hyper-threading, "
                 "so they add little real compute.")
    return [
        "## Scalability", "",
        f"Policy: {policy_label(policy)}. Workers: {', '.join(str(pt['p']) for pt in points)}.", "",
        "| Workers | T(p) ms | Speedup | Efficiency | Karp–Flatt e |",
        "|---:|---:|---:|---:|---:|",
        *(f"| {pt['p']} | {_ms(pt['t_ms'])} | {pt['speedup']:.2f} | {pt['efficiency'] * 100:.0f} % | "
          f"{'-' if pt['karp_flatt'] is None else f'{pt['karp_flatt'] * 100:.1f} %'} |" for pt in points),
        "", text, "",
    ]


def policies_summary(results: dict) -> list[str]:
    rows = results["rows"]
    lines = [
        "## Scheduling policies", "",
        f"{results['workers']} workers per run.", "",
        "| Profile | Policy | Makespan ms | p95 ms | Imbalance | Steals |",
        "|---|---|---:|---:|---:|---:|",
        *(f"| {profile_label(r['profile'])} | {policy_label(r['policy'])} | {_ms(r['makespan_ms'])} | "
          f"{_ms(r['p95_ms'])} | {r['imbalance']:.2f} | {r['steals']:.0f} |" for r in rows),
        "",
    ]
    sentences = []
    for profile in dict.fromkeys(r["profile"] for r in rows):
        group = [r for r in rows if r["profile"] == profile]
        best = min(group, key=lambda r: r["makespan_ms"])
        worst = max(group, key=lambda r: r["makespan_ms"])
        gain = (worst["makespan_ms"] - best["makespan_ms"]) / worst["makespan_ms"] * 100 if worst["makespan_ms"] else 0
        sentences.append(f"With {profile_label(profile).lower()}, {policy_label(best['policy'])} finished first "
                         f"({_ms(best['makespan_ms'])} ms), {gain:.0f} % faster than {policy_label(worst['policy'])}, "
                         f"with imbalance {best['imbalance']:.2f} against {worst['imbalance']:.2f}.")
    sentences.append("Round robin ignores load and speed, so slow workers and large jobs leave others idle; "
                     "least loaded and work stealing react to the actual queues, which matters most when speeds differ.")
    return [*lines, " ".join(sentences), ""]


def faults_summary(results: dict, policy: str) -> list[str]:
    rows = results["rows"]
    lines = [
        "## Fault tolerance", "",
        f"{results['workers']} workers, {policy_label(policy)}, faults injected at {results['at_ms']} ms.", "",
        "| Scenario | Makespan ms | Overhead | Detection ms | Jobs moved | Recovery ms | Lost | Duplicates |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
        *(f"| {scenario_label(r['scenario'])} | {_ms(r['makespan_ms'])} | {r['overhead_pct']:+.1f} % | "
          f"{_ms(r['detection_ms'])} | {r['reassigned']:.0f} | {_ms(r['recovery_ms'])} | {r['lost']} | "
          f"{r['duplicates']} |" for r in rows),
        "",
    ]
    faulty = [r for r in rows if r["scenario"] != "no_fault"]
    kills = [r for r in faulty if r["scenario"].startswith("kill_")]
    freeze = next((r for r in faulty if r["scenario"] == "freeze"), None)
    lost = sum(r["lost"] for r in faulty)
    sentences = []
    if kills:
        detections = [r["detection_ms"] for r in kills if r["detection_ms"] is not None]
        sentences.append("Killing workers cost " + ", ".join(
            f"{r['overhead_pct']:+.0f} % ({scenario_label(r['scenario']).lower()})" for r in kills)
            + " makespan" + (f"; a killed process is noticed when it exits, in about {_ms(max(detections))} ms."
                             if detections else "."))
    if freeze is not None:
        sentences.append(f"A frozen worker is still running, so only the heartbeat timeout catches it: detection took "
                         f"{_ms(freeze['detection_ms'])} ms and the run took {freeze['overhead_pct']:+.0f} % longer.")
    sentences.append("No job was lost in any run." if lost == 0 else f"{lost} jobs were lost: this needs investigating.")
    return [*lines, " ".join(sentences), ""]


def write_summary(path: Path, results: dict, meta: dict) -> Path:
    lines = [
        "# TaskGrid benchmark summary", "",
        f"- Date: {meta['created']}",
        f"- Machine: {meta['cpu_logical']} logical CPUs, {meta['cpu_physical']} physical cores, {meta['platform']}",
        f"- Mode: {'quick smoke run' if meta['quick'] else 'full'}; repeats: {meta['repeats']}; "
        f"jobs: {meta['jobs']}; mean units: {meta['mean_units']} (1 unit ≈ 1 ms of CPU); seed: {meta['seed']}",
        "",
    ]
    noisy = noisy_measurements(results)
    if noisy:
        lines += [f"> **Warning:** the spread over repeats is above {NOISY_STD_FRACTION:.0%} of the mean for "
                  f"{', '.join(noisy)}. The machine was busy; re-run on an idle machine before using these numbers.",
                  ""]
    if "scalability" in results:
        lines += scalability_summary(results["scalability"], meta["scalability_policy"], meta["cpu_physical"])
    if "policies" in results:
        lines += policies_summary(results["policies"])
    if "faults" in results:
        lines += faults_summary(results["faults"], meta["faults_policy"])
    lines += ["## Files", "", *(f"- `{name}`" for name in meta["files"]), ""]
    path.write_text("\n".join(lines), encoding="utf-8")
    return path
