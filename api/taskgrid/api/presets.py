"""Worker speed profiles (heterogeneity, L4) and workload presets for the dashboard and experiments."""

MAX_WORKERS = 16
DEFAULT_WORKERS = 4

PROFILES = {
    "equal": ("Equal", "Every worker at full speed."),
    "one_slow": ("One slow", "One worker at a quarter of the speed."),
    "mixed": ("Mixed", "Speeds repeat 1.0, 1.0, 0.5, 0.25."),
    "slow_half": ("Slow half", "Half of the workers at half speed."),
}

_MIXED_PATTERN = [1.0, 1.0, 0.5, 0.25]


def profile_speeds(profile: str, n: int) -> list[float]:
    if profile == "equal":
        return [1.0] * n
    if profile == "one_slow":
        return [1.0] * (n - 1) + [0.25]
    if profile == "mixed":
        return [_MIXED_PATTERN[i % len(_MIXED_PATTERN)] for i in range(n)]
    if profile == "slow_half":
        slow = n // 2
        return [1.0] * (n - slow) + [0.5] * slow
    raise ValueError(f"Unknown profile {profile!r}")


WORKLOAD_PRESETS = [
    {
        "id": "quick_demo",
        "label": "Quick demo",
        "description": "300 mixed jobs released at once. About 5 s on 4 workers.",
        "workload": {"kind": "mixed", "count": 300, "size_dist": "uniform", "mean_units": 60,
                     "arrival": "burst", "rate": 50.0, "seed": 42},
    },
    {
        "id": "skewed_batch",
        "label": "Skewed batch",
        "description": "A few very large jobs among many small ones. Shows why load balancing matters.",
        "workload": {"kind": "hash", "count": 400, "size_dist": "skewed", "mean_units": 60,
                     "arrival": "burst", "rate": 50.0, "seed": 7},
    },
    {
        "id": "steady_stream",
        "label": "Steady stream",
        "description": "Jobs arrive over about 10 s (Poisson, 60 jobs/s).",
        "workload": {"kind": "mixed", "count": 600, "size_dist": "uniform", "mean_units": 30,
                     "arrival": "stream", "rate": 60.0, "seed": 42},
    },
    {
        "id": "benchmark_batch",
        "label": "Benchmark batch",
        "description": "800 equal prime-counting jobs. Used for scalability measurements.",
        "workload": {"kind": "primes", "count": 800, "size_dist": "fixed", "mean_units": 40,
                     "arrival": "burst", "rate": 50.0, "seed": 1},
    },
]

RUN_DEFAULTS = {"policy": "work_stealing", "heartbeat_ms": 250, "timeout_ms": 1000, "auto_restart": False}


def presets() -> dict:
    return {
        "worker_profiles": [
            {
                "id": pid,
                "label": label,
                "description": description,
                "speeds": profile_speeds(pid, DEFAULT_WORKERS),
                "speeds_by_count": {str(n): profile_speeds(pid, n) for n in range(1, MAX_WORKERS + 1)},
            }
            for pid, (label, description) in PROFILES.items()
        ],
        "workloads": WORKLOAD_PRESETS,
        "defaults": {**RUN_DEFAULTS, "workers": DEFAULT_WORKERS, "max_workers": MAX_WORKERS},
    }
