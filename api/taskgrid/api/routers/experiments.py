"""Experiments: scalability, policies and faults. Created, read and cancelled; never deleted."""

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import ValidationError
from sqlalchemy import Connection

from taskgrid.api.deps import Page, get_conn, get_manager, pagination, parse_id
from taskgrid.api.errors import ApiError, not_found, validation_fields
from taskgrid.api.manager import EngineManager
from taskgrid.api.schemas import EXPERIMENT_PARAMS, ExperimentIn
from taskgrid.db import get_engine, repo

router = APIRouter(prefix="/experiments", tags=["experiments"])

Kind = Literal["scalability", "policies", "faults"]
ExperimentStatus = Literal["queued", "running", "completed", "cancelled", "failed"]


def _existing(conn: Connection, experiment_id: str) -> dict:
    experiment = repo.get_experiment(conn, parse_id(experiment_id, "Experiment"))
    if experiment is None:
        raise not_found("Experiment")
    return experiment


def _validated_params(body: ExperimentIn) -> dict:
    try:
        params = EXPERIMENT_PARAMS[body.kind].model_validate(body.params)
    except ValidationError as exc:
        fields = {f"params.{k}": v for k, v in validation_fields(exc.errors()).items()}
        raise ApiError(422, "validation_error", "Some fields are invalid.", {"fields": fields}) from None
    return params.model_dump()


@router.post("", status_code=202)
def start_experiment(body: ExperimentIn, manager: EngineManager = Depends(get_manager)) -> dict:
    return {"data": manager.start_experiment(body.kind, _validated_params(body))}


@router.get("")
def list_experiments(
    kind: Kind | None = None,
    status: ExperimentStatus | None = None,
    page: Page = Depends(pagination),
    conn: Connection = Depends(get_conn),
) -> dict:
    rows, total = repo.list_experiments(conn, page=page.page, per_page=page.per_page, kind=kind, status=status)
    return {"data": rows, "meta": page.meta(total)}


@router.get("/{experiment_id}")
def get_experiment(experiment_id: str, conn: Connection = Depends(get_conn)) -> dict:
    experiment = _existing(conn, experiment_id)
    run_ids = [r["id"] for r in repo.list_experiment_runs(conn, experiment["id"])]
    return {"data": {**experiment, "run_ids": run_ids}}


@router.post("/{experiment_id}/cancel")
def cancel_experiment(
    experiment_id: str, manager: EngineManager = Depends(get_manager), conn: Connection = Depends(get_conn)
) -> dict:
    experiment = _existing(conn, experiment_id)
    manager.cancel_experiment(experiment["id"])
    with get_engine().connect() as fresh:
        return {"data": repo.get_experiment(fresh, experiment["id"])}
