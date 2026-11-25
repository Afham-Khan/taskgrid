"""The CPU-bound jobs the workers execute, and the calibration that sizes them.

PDC concept: parallelism (L1). Each job is pure computation with no shared state, so many
jobs can run at the same time on different processes. Every kind is deterministic: the
same job always produces the same result, which lets us prove a parallel run is correct
by comparing its checksum with a serial run.

A job's size is given in "units", where 1 unit is about 1 ms of CPU on this machine.
`calibrate()` measures how many inner steps of each kind fit in 1 ms.
"""

from __future__ import annotations

import hashlib
import random
import threading
import time

KINDS = ("hash", "primes", "montecarlo", "matmul")

PRIME_RANGE_START = 10_000
MATRIX_SIZE = 6
MATRIX_MOD = 1_000_003


def _hash_chain(steps: int, seed: int) -> str:
    """SHA-256 chain: each step hashes the previous digest."""
    digest = seed.to_bytes(8, "little")
    for _ in range(steps):
        digest = hashlib.sha256(digest).digest()
    return digest.hex()[:16]


def _is_prime(n: int) -> bool:
    if n < 2:
        return False
    if n % 2 == 0:
        return n == 2
    divisor = 3
    while divisor * divisor <= n:
        if n % divisor == 0:
            return False
        divisor += 2
    return True


def _count_primes(steps: int, seed: int) -> int:
    """Count primes in a range of `steps` numbers that starts at a seed-dependent offset."""
    start = PRIME_RANGE_START + (seed * 7919) % 90_000
    return sum(1 for n in range(start, start + steps) if _is_prime(n))


def _monte_carlo(steps: int, seed: int) -> int:
    """Seeded pi estimate: number of random points (out of `steps`) inside the unit circle."""
    rng = random.Random(seed)
    inside = 0
    for _ in range(steps):
        x, y = rng.random(), rng.random()
        if x * x + y * y <= 1.0:
            inside += 1
    return inside


def _matmul(steps: int, seed: int) -> int:
    """Pure-Python matrix multiply: repeatedly multiply a seeded matrix by another (mod a prime)."""
    rng = random.Random(seed)
    n = MATRIX_SIZE
    acc = [[rng.randrange(10) for _ in range(n)] for _ in range(n)]
    other = [[rng.randrange(10) for _ in range(n)] for _ in range(n)]
    columns = list(zip(*other))
    for _ in range(steps):
        acc = [[sum(a * b for a, b in zip(row, col)) % MATRIX_MOD for col in columns] for row in acc]
    return sum(map(sum, acc))


_KERNELS = {"hash": _hash_chain, "primes": _count_primes, "montecarlo": _monte_carlo, "matmul": _matmul}


def steps_for(job: dict, units_per_ms: dict[str, float]) -> int:
    return max(1, round(job["units"] * units_per_ms[job["kind"]]))


def execute(job: dict, units_per_ms: dict[str, float]):
    """Run one job and return its deterministic result (the attempt number does not matter)."""
    return _KERNELS[job["kind"]](steps_for(job, units_per_ms), job["id"])


def _steps_per_ms(kind: str) -> float:
    """Grow the step count until a run takes >= 10 ms, then measure once more at ~20 ms."""
    kernel = _KERNELS[kind]
    steps = 16
    while True:
        begin = time.perf_counter()
        kernel(steps, 1)
        elapsed_ms = (time.perf_counter() - begin) * 1000
        if elapsed_ms >= 10:
            break
        steps *= 2
    first = steps / elapsed_ms
    steps = max(1, round(first * 20))
    begin = time.perf_counter()
    kernel(steps, 2)
    second = steps / ((time.perf_counter() - begin) * 1000)
    return max(first, second)


_calibration: dict[str, float] | None = None
_calibration_lock = threading.Lock()


def calibrate(force: bool = False) -> dict[str, float]:
    """Steps of each kind per millisecond on this machine. Measured once per process (~0.2 s).
    The lock makes concurrent callers wait for and share one measurement."""
    global _calibration
    with _calibration_lock:
        if _calibration is None or force:
            _calibration = {kind: round(_steps_per_ms(kind), 3) for kind in KINDS}
        return dict(_calibration)


def checksum(results: dict[int, object]) -> str:
    """Order-independent fingerprint of all job results (sorted by job id)."""
    digest = hashlib.sha256()
    for job_id in sorted(results):
        digest.update(f"{job_id}:{results[job_id]!r};".encode())
    return digest.hexdigest()[:16]
