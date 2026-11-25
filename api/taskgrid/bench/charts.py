"""Report charts for the three experiments (matplotlib, Agg backend, 150 dpi PNG).

Each policy keeps one color in every chart so the report reads as one system.
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter  # noqa: E402

from taskgrid.bench import analysis  # noqa: E402

DPI = 150
INK = "#0b0b0b"
INK_SECONDARY = "#52514e"
GRID = "#e4e3df"
REFERENCE = "#8a8984"
SURFACE = "#ffffff"

POLICY_COLORS = {"round_robin": "#2a78d6", "least_loaded": "#eb6834", "work_stealing": "#1baf7a"}
POLICY_LABELS = {"round_robin": "Round robin", "least_loaded": "Least loaded", "work_stealing": "Work stealing"}
PROFILE_LABELS = {
    "equal": "Equal speeds",
    "mixed": "Mixed speeds",
    "one_slow": "One slow worker",
    "slow_half": "Half at half speed",
}
SCENARIO_LABELS = {"no_fault": "No fault", "freeze": "Freeze 1 worker"}
DETECTION_COLOR = "#6250d6"
RECOVERY_COLOR = "#eda100"

STYLE = {
    "figure.facecolor": SURFACE,
    "axes.facecolor": SURFACE,
    "savefig.facecolor": SURFACE,
    "font.size": 11,
    "axes.titlesize": 13,
    "axes.titleweight": "bold",
    "axes.labelsize": 11,
    "axes.edgecolor": INK_SECONDARY,
    "axes.labelcolor": INK,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "axes.axisbelow": True,
    "grid.color": GRID,
    "grid.linewidth": 0.8,
    "xtick.color": INK_SECONDARY,
    "ytick.color": INK_SECONDARY,
    "legend.frameon": False,
    "legend.fontsize": 10,
    "text.color": INK,
}


def policy_label(policy: str) -> str:
    return POLICY_LABELS.get(policy, policy)


def profile_label(profile: str) -> str:
    return PROFILE_LABELS.get(profile, profile)


def scenario_label(scenario: str) -> str:
    if scenario.startswith("kill_"):
        n = int(scenario.split("_", 1)[1])
        return f"Kill {n} worker{'s' if n > 1 else ''}"
    return SCENARIO_LABELS.get(scenario, scenario)


THOUSANDS = FuncFormatter(lambda value, _: f"{value:,.0f}")


def _save(fig, path: Path) -> Path:
    fig.tight_layout()
    fig.savefig(path, dpi=DPI)
    plt.close(fig)
    return path


def _core_marker(ax, physical_cores: int | None, ps: list[int]) -> None:
    if physical_cores and min(ps) <= physical_cores <= max(ps):
        ax.axvline(physical_cores, color=REFERENCE, linestyle=":", linewidth=1.5,
                   label=f"Physical cores ({physical_cores})")


def _worker_axis(ax, ps: list[int]) -> None:
    ax.set_xticks(ps)
    ax.set_xlim(0.5, max(ps) + 0.5)
    ax.set_xlabel("Workers (processes)")


# Scalability


def speedup_chart(results: dict, policy: str, physical_cores: int | None, path: Path) -> Path:
    points = results["points"]
    ps = [pt["p"] for pt in points]
    color = POLICY_COLORS.get(policy, INK)
    with plt.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=(8, 5))
        ax.plot([1, max(ps)], [1, max(ps)], color=REFERENCE, linestyle="--", linewidth=1.5, label="Ideal (linear)")
        f = results["amdahl"]["f"]
        curve = [c for c in results["amdahl"]["curve"] if c["p"] <= max(ps)]
        ax.plot([c["p"] for c in curve], [c["speedup"] for c in curve], color=INK, linewidth=1.5,
                label=f"Amdahl fit (f = {f:.3f})")
        ax.errorbar(ps, [pt["speedup"] for pt in points],
                    yerr=[analysis.speedup_error(pt["speedup"], pt["t_ms"], pt["t_ms_std"]) for pt in points],
                    color=color, marker="o", markersize=8, linewidth=2, capsize=4,
                    label=f"Measured ({policy_label(policy)}, mean ± std)")
        _core_marker(ax, physical_cores, ps)
        _worker_axis(ax, ps)
        ax.set_ylim(0, max(ps) + 0.5)
        ax.set_ylabel("Speedup S(p) = T_serial / T(p)  (×)")
        ax.set_title("Speedup vs number of workers")
        ax.legend(loc="upper left")
        return _save(fig, path)


def efficiency_chart(results: dict, policy: str, physical_cores: int | None, path: Path) -> Path:
    points = results["points"]
    ps = [pt["p"] for pt in points]
    with plt.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=(8, 5))
        ax.axhline(100, color=REFERENCE, linestyle="--", linewidth=1.5, label="Ideal (100 %)")
        ax.plot(ps, [pt["efficiency"] * 100 for pt in points], color=POLICY_COLORS.get(policy, INK),
                marker="o", markersize=8, linewidth=2, label=f"Measured ({policy_label(policy)})")
        _core_marker(ax, physical_cores, ps)
        _worker_axis(ax, ps)
        ax.set_ylim(0, max(110, max(pt["efficiency"] * 100 for pt in points) + 10))
        ax.set_ylabel("Efficiency E(p) = S(p) / p  (%)")
        ax.set_title("Parallel efficiency vs number of workers")
        ax.legend(loc="lower left")
        return _save(fig, path)


def karp_flatt_chart(results: dict, policy: str, physical_cores: int | None, path: Path) -> Path:
    points = [pt for pt in results["points"] if pt["karp_flatt"] is not None]
    ps = [pt["p"] for pt in results["points"]]
    f = results["amdahl"]["f"]
    with plt.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=(8, 5))
        ax.axhline(f * 100, color=INK, linewidth=1.5, label=f"Fitted Amdahl serial fraction ({f * 100:.1f} %)")
        if points:
            ax.plot([pt["p"] for pt in points], [pt["karp_flatt"] * 100 for pt in points],
                    color=POLICY_COLORS.get(policy, INK), marker="o", markersize=8, linewidth=2,
                    label=f"Karp–Flatt e(p) ({policy_label(policy)})")
        _core_marker(ax, physical_cores, ps)
        _worker_axis(ax, ps)
        values = [pt["karp_flatt"] * 100 for pt in points] + [f * 100]
        ax.set_ylim(min(0, min(values) - 2), max(values) * 1.3 + 2)
        ax.set_ylabel("Serial fraction e  (%)")
        ax.set_title("Karp–Flatt experimentally determined serial fraction")
        ax.legend(loc="upper left")
        return _save(fig, path)


# Policies


def _grouped_bars(ax, rows: list[dict], key: str, err_key: str | None = None) -> None:
    profiles = list(dict.fromkeys(r["profile"] for r in rows))
    policies = list(dict.fromkeys(r["policy"] for r in rows))
    width = 0.8 / len(policies)
    for i, policy in enumerate(policies):
        xs, ys, errs = [], [], []
        for j, profile in enumerate(profiles):
            row = next((r for r in rows if r["policy"] == policy and r["profile"] == profile), None)
            if row is None:
                continue
            xs.append(j + (i - (len(policies) - 1) / 2) * width)
            ys.append(row[key])
            errs.append(row.get(err_key, 0) if err_key else 0)
        ax.bar(xs, ys, width=width * 0.92, color=POLICY_COLORS.get(policy, INK), label=policy_label(policy),
               yerr=errs if err_key else None, capsize=3, error_kw={"ecolor": INK_SECONDARY, "linewidth": 1})
    ax.set_xticks(range(len(profiles)))
    ax.set_xticklabels([profile_label(p) for p in profiles])
    ax.grid(axis="x", visible=False)


def policies_chart(results: dict, path: Path) -> Path:
    rows = results["rows"]
    with plt.rc_context(STYLE):
        fig, (left, right) = plt.subplots(1, 2, figsize=(12, 5))
        _grouped_bars(left, rows, "makespan_ms", "makespan_ms_std")
        left.set_ylabel("Makespan (ms)")
        left.yaxis.set_major_formatter(THOUSANDS)
        left.set_title("Makespan by policy")
        _grouped_bars(right, rows, "p95_ms")
        right.set_ylabel("p95 job latency (ms)")
        right.yaxis.set_major_formatter(THOUSANDS)
        right.set_title("p95 latency by policy")
        handles, labels = left.get_legend_handles_labels()
        fig.legend(handles, labels, loc="lower center", ncol=len(labels), bbox_to_anchor=(0.5, 0))
        fig.suptitle(f"Scheduling policies on {results['workers']} workers (mean of repeats; lower is better)",
                     fontsize=13, fontweight="bold")
        fig.tight_layout(rect=(0, 0.07, 1, 1))
        fig.savefig(path, dpi=DPI)
        plt.close(fig)
        return path


def imbalance_chart(results: dict, path: Path) -> Path:
    with plt.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=(8, 5))
        ax.axhline(1.0, color=REFERENCE, linestyle="--", linewidth=1.5, label="Perfect balance (1.0)")
        _grouped_bars(ax, results["rows"], "imbalance")
        top = max(r["imbalance"] for r in results["rows"])
        ax.set_ylim(0, max(1.2, top * 1.15))
        ax.set_ylabel("Load imbalance  (max busy ÷ mean busy)")
        ax.set_title(f"Load imbalance by policy ({results['workers']} workers; lower is better)")
        ax.legend(loc="upper left", ncol=2)
        return _save(fig, path)


# Faults


def faults_chart(results: dict, policy: str, path: Path) -> Path:
    rows = results["rows"]
    names = [scenario_label(r["scenario"]) for r in rows]
    with plt.rc_context(STYLE):
        fig, (left, right) = plt.subplots(1, 2, figsize=(12, 5))
        bars = left.bar(names, [r["makespan_ms"] for r in rows], yerr=[r["makespan_ms_std"] for r in rows],
                        color=POLICY_COLORS.get(policy, INK), width=0.6, capsize=4,
                        error_kw={"ecolor": INK_SECONDARY, "linewidth": 1})
        for bar, row in zip(bars, rows):
            if row["scenario"] != "no_fault":
                top = bar.get_height() + row["makespan_ms_std"]
                left.annotate(f"{row['overhead_pct']:+.0f} %", (bar.get_x() + bar.get_width() / 2, top),
                              xytext=(0, 4), textcoords="offset points", ha="center", va="bottom",
                              color=INK_SECONDARY, fontsize=10)
        left.set_ylim(0, max(r["makespan_ms"] + r["makespan_ms_std"] for r in rows) * 1.18)
        left.set_ylabel("Makespan (ms)")
        left.yaxis.set_major_formatter(THOUSANDS)
        left.set_title(f"Makespan with faults ({policy_label(policy)})")
        left.grid(axis="x", visible=False)

        faulty = [r for r in rows if r["scenario"] != "no_fault"]
        xs = range(len(faulty))
        width = 0.38
        for offset, key, label, color in ((-width / 2, "detection_ms", "Detection (fault → declared dead)", DETECTION_COLOR),
                                          (width / 2, "recovery_ms", "Recovery (dead → its jobs done)", RECOVERY_COLOR)):
            series = right.bar([x + offset for x in xs], [r[key] or 0 for r in faulty], width=width * 0.92,
                               color=color, label=label)
            right.bar_label(series, labels=["-" if r[key] is None else f"{r[key]:.0f}" for r in faulty], padding=3,
                            fontsize=9, color=INK_SECONDARY)
        right.set_xticks(list(xs))
        right.set_xticklabels([scenario_label(r["scenario"]) for r in faulty])
        top = max([r["detection_ms"] or 0 for r in faulty] + [r["recovery_ms"] or 0 for r in faulty] + [1])
        right.set_ylim(0, top * 1.25)
        right.set_ylabel("Time (ms)")
        right.yaxis.set_major_formatter(THOUSANDS)
        right.set_title("Failure detection and recovery")
        right.grid(axis="x", visible=False)
        right.legend(loc="upper left")
        fig.suptitle(f"Fault tolerance on {results['workers']} workers (faults injected at {results['at_ms']} ms)",
                     fontsize=13, fontweight="bold")
        return _save(fig, path)
