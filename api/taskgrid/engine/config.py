"""Run configuration: what to run, on how many heterogeneous workers, with which faults.

PDC concepts: heterogeneity (L4, per-worker speed), scheduling policy choice (L14) and
reproducible fault injection (L2). Every value is validated here so the scheduler can
trust its input.
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field, fields
from typing import Any

from .jobs import KINDS
from .policies import POLICIES

MAX_WORKERS = 16
MIN_SPEED, MAX_SPEED = 0.1, 1.0
SIZE_DISTS = ("fixed", "uniform", "skewed")
ARRIVALS = ("burst", "stream")
FAULT_ACTIONS = ("kill", "hang")
WORKER_ID = re.compile(r"^W[1-9][0-9]*$")
MIN_TIMEOUT_MS, MAX_TIMEOUT_MS = 500, 60000


def min_timeout_ms(heartbeat_ms: int) -> int:
    """Smallest allowed heartbeat timeout: 4 missed heartbeats, and never under 500 ms."""
    return max(4 * heartbeat_ms, MIN_TIMEOUT_MS)


def _check(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def check_speed(speed: Any) -> float:
    _check(_is_number(speed), "speed must be a number")
    _check(MIN_SPEED <= speed <= MAX_SPEED, f"speed must be between {MIN_SPEED} and {MAX_SPEED}")
    return float(speed)


def _known_fields(cls: type, data: dict) -> dict:
    _check(isinstance(data, dict), f"{cls.__name__} must be an object")
    names = {f.name for f in fields(cls)}
    unknown = sorted(set(data) - names)
    _check(not unknown, f"{cls.__name__}: unknown field(s) {', '.join(unknown)}")
    return dict(data)


@dataclass
class WorkerSpec:
    speed: float = 1.0

    def __post_init__(self) -> None:
        self.speed = check_speed(self.speed)

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> WorkerSpec:
        return cls(**_known_fields(cls, data))


@dataclass
class WorkloadSpec:
    kind: str = "mixed"
    count: int = 100
    size_dist: str = "fixed"
    mean_units: int = 20
    arrival: str = "burst"
    rate: float = 50.0
    seed: int = 1

    def __post_init__(self) -> None:
        _check(self.kind in (*KINDS, "mixed"), f"kind must be one of {', '.join((*KINDS, 'mixed'))}")
        _check(_is_int(self.count) and 1 <= self.count <= 5000, "count must be an integer from 1 to 5000")
        _check(self.size_dist in SIZE_DISTS, f"size_dist must be one of {', '.join(SIZE_DISTS)}")
        _check(_is_int(self.mean_units) and 5 <= self.mean_units <= 500,
               "mean_units must be an integer from 5 to 500")
        _check(self.arrival in ARRIVALS, f"arrival must be one of {', '.join(ARRIVALS)}")
        _check(_is_number(self.rate) and 0.1 <= self.rate <= 10000, "rate must be between 0.1 and 10000 jobs/s")
        _check(_is_int(self.seed), "seed must be an integer")
        self.rate = float(self.rate)

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> WorkloadSpec:
        return cls(**_known_fields(cls, data))


@dataclass
class FaultSpec:
    at_ms: int
    action: str
    worker: str
    seconds: float | None = None

    def __post_init__(self) -> None:
        _check(_is_number(self.at_ms) and self.at_ms >= 0, "fault at_ms must be a number >= 0")
        _check(self.action in FAULT_ACTIONS, f"fault action must be one of {', '.join(FAULT_ACTIONS)}")
        _check(isinstance(self.worker, str) and bool(WORKER_ID.match(self.worker)),
               "fault worker must be a worker id like W1")
        _check(self.seconds is None or (_is_number(self.seconds) and self.seconds > 0),
               "fault seconds must be null or a number > 0")

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> FaultSpec:
        return cls(**_known_fields(cls, data))


@dataclass
class RunConfig:
    policy: str = "work_stealing"
    workers: list[WorkerSpec] = field(default_factory=lambda: [WorkerSpec() for _ in range(4)])
    workload: WorkloadSpec = field(default_factory=WorkloadSpec)
    heartbeat_ms: int = 250
    timeout_ms: int = 1000
    auto_restart: bool = False
    faults: list[FaultSpec] = field(default_factory=list)

    def __post_init__(self) -> None:
        _check(self.policy in POLICIES, f"policy must be one of {', '.join(POLICIES)}")
        _check(isinstance(self.workers, list) and 1 <= len(self.workers) <= MAX_WORKERS,
               f"workers must be a list of 1 to {MAX_WORKERS} worker specs")
        _check(all(isinstance(w, WorkerSpec) for w in self.workers), "workers must contain WorkerSpec items")
        _check(isinstance(self.workload, WorkloadSpec), "workload must be a WorkloadSpec")
        _check(_is_int(self.heartbeat_ms) and 20 <= self.heartbeat_ms <= 5000,
               "heartbeat_ms must be an integer from 20 to 5000")
        floor = min_timeout_ms(self.heartbeat_ms)
        _check(_is_int(self.timeout_ms) and floor <= self.timeout_ms <= MAX_TIMEOUT_MS,
               f"timeout_ms must be an integer from max(4 x heartbeat_ms, {MIN_TIMEOUT_MS}) = {floor} "
               f"to {MAX_TIMEOUT_MS}, so a busy machine is not mistaken for a dead worker")
        _check(isinstance(self.auto_restart, bool), "auto_restart must be true or false")
        _check(isinstance(self.faults, list) and all(isinstance(f, FaultSpec) for f in self.faults),
               "faults must be a list of FaultSpec items")

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> RunConfig:
        values = _known_fields(cls, data)
        if "workers" in values:
            _check(isinstance(values["workers"], list), "workers must be a list")
            values["workers"] = [WorkerSpec.from_dict(w) for w in values["workers"]]
        if "workload" in values:
            values["workload"] = WorkloadSpec.from_dict(values["workload"])
        if "faults" in values:
            _check(isinstance(values["faults"], list), "faults must be a list")
            values["faults"] = [FaultSpec.from_dict(f) for f in values["faults"]]
        return cls(**values)
