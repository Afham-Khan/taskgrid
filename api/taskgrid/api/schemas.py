"""Request bodies with the limits from docs/ARCHITECTURE.md."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from taskgrid.api.presets import MAX_WORKERS, PROFILES

Policy = Literal["round_robin", "least_loaded", "work_stealing"]
JobKind = Literal["hash", "primes", "montecarlo", "matmul", "mixed"]
Speed = Field(ge=0.1, le=1.0)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WorkerSpecIn(Strict):
    speed: float = Speed


class WorkloadSpecIn(Strict):
    kind: JobKind = "mixed"
    count: int = Field(200, ge=1, le=5000)
    size_dist: Literal["fixed", "uniform", "skewed"] = "uniform"
    mean_units: int = Field(40, ge=5, le=500)
    arrival: Literal["burst", "stream"] = "burst"
    rate: float = Field(50.0, ge=0.1, le=10000)
    seed: int = Field(42, ge=0, le=2**31 - 1)


class FaultSpecIn(Strict):
    at_ms: int = Field(ge=0, le=3_600_000)
    action: Literal["kill", "hang"]
    worker: str = Field(pattern=r"^W[1-9][0-9]*$")
    seconds: float | None = Field(None, gt=0, le=3600)


class EngineSettingsIn(Strict):
    """Fields shared by a live run and an experiment run."""

    heartbeat_ms: int = Field(250, ge=50, le=2000)
    timeout_ms: int = Field(1000, ge=101, le=60_000)

    @field_validator("timeout_ms")
    @classmethod
    def _timeout_after_suspect(cls, value: int, info: ValidationInfo) -> int:
        heartbeat = info.data.get("heartbeat_ms")
        if heartbeat is not None and value <= 2 * heartbeat:
            raise ValueError("Must be greater than 2 x heartbeat_ms.")
        return value


class RunConfigIn(EngineSettingsIn):
    name: str | None = Field(None, min_length=1, max_length=80)
    policy: Policy = "work_stealing"
    workers: list[WorkerSpecIn] = Field(min_length=1, max_length=MAX_WORKERS)
    workload: WorkloadSpecIn = WorkloadSpecIn()
    auto_restart: bool = False
    faults: list[FaultSpecIn] = Field(default_factory=list, max_length=32)

    @field_validator("faults")
    @classmethod
    def _fault_workers_exist(cls, faults: list[FaultSpecIn], info: ValidationInfo) -> list[FaultSpecIn]:
        count = len(info.data.get("workers") or [])
        for fault in faults:
            if int(fault.worker[1:]) > count:
                raise ValueError(f"Fault targets {fault.worker}, but the run has {count} workers.")
        return faults

    def engine_config(self) -> dict:
        return self.model_dump(exclude={"name"})


class RenameIn(Strict):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _not_blank(cls, name: str) -> str:
        if not name.strip():
            raise ValueError("Name cannot be blank.")
        return name.strip()


class AddWorkerIn(Strict):
    speed: float = Field(1.0, ge=0.1, le=1.0)


class HangIn(Strict):
    seconds: float | None = Field(None, gt=0, le=3600)


class SpeedIn(Strict):
    speed: float = Speed


ProfileName = Literal[tuple(PROFILES)]  # type: ignore[valid-type]


class ScalabilityParams(EngineSettingsIn):
    workload: WorkloadSpecIn
    worker_counts: list[int] = Field([1, 2, 4], min_length=1, max_length=MAX_WORKERS)
    policy: Policy = "least_loaded"
    repeats: int = Field(3, ge=1, le=10)

    @field_validator("worker_counts")
    @classmethod
    def _counts(cls, counts: list[int]) -> list[int]:
        if any(p < 1 or p > MAX_WORKERS for p in counts):
            raise ValueError(f"Worker counts must be between 1 and {MAX_WORKERS}.")
        return sorted(set(counts))


class PoliciesParams(EngineSettingsIn):
    workload: WorkloadSpecIn
    profiles: list[ProfileName] = Field(["equal", "mixed"], min_length=1, max_length=len(PROFILES))
    policies: list[Policy] = Field(["round_robin", "least_loaded", "work_stealing"], min_length=1, max_length=3)
    workers: int = Field(4, ge=1, le=MAX_WORKERS)
    repeats: int = Field(3, ge=1, le=10)


class FaultsParams(EngineSettingsIn):
    workload: WorkloadSpecIn
    policy: Policy = "work_stealing"
    workers: int = Field(4, ge=2, le=MAX_WORKERS)
    kill_count: int = Field(1, ge=1, le=3)
    at_fraction: float = Field(0.3, gt=0, lt=1)
    repeats: int = Field(3, ge=1, le=10)

    @field_validator("kill_count")
    @classmethod
    def _keep_one_alive(cls, kill_count: int, info: ValidationInfo) -> int:
        workers = info.data.get("workers")
        if workers is not None and kill_count >= workers:
            raise ValueError("Must leave at least one worker alive.")
        return kill_count


EXPERIMENT_PARAMS = {"scalability": ScalabilityParams, "policies": PoliciesParams, "faults": FaultsParams}


class ExperimentIn(Strict):
    kind: Literal["scalability", "policies", "faults"]
    params: dict = Field(default_factory=dict)
