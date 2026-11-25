"""Runs: start a live run, control it, and browse stored runs."""

from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import Connection

from taskgrid.api.deps import Page, get_conn, get_manager, pagination, parse_id
from taskgrid.api.errors import not_found
from taskgrid.api.manager import EngineManager
from taskgrid.api.schemas import AddWorkerIn, HangIn, Policy, RenameIn, RunConfigIn, SpeedIn
from taskgrid.db import get_engine, repo

router = APIRouter(prefix="/runs", tags=["runs"])

RunStatus = Literal["running", "completed", "stopped", "failed"]
Source = Literal["live", "experiment"]


def _existing(conn: Connection, run_id: str) -> dict:
    run = repo.get_run(conn, parse_id(run_id, "Run"))
    if run is None:
        raise not_found("Run")
    return run


def _fresh(run_id) -> dict:
    with get_engine().connect() as conn:
        return repo.get_run(conn, run_id)


@router.post("", status_code=201)
def start_run(body: RunConfigIn, manager: EngineManager = Depends(get_manager)) -> dict:
    return {"data": manager.start_live_run(body.engine_config(), body.name)}


@router.get("")
def list_runs(
    status: RunStatus | None = None,
    policy: Policy | None = None,
    source: Source | None = None,
    q: str | None = Query(None, max_length=80),
    page: Page = Depends(pagination),
    conn: Connection = Depends(get_conn),
) -> dict:
    rows, total = repo.list_runs(
        conn, page=page.page, per_page=page.per_page, status=status, policy=policy, source=source,
        q=q.strip() if q else None,
    )
    return {"data": rows, "meta": page.meta(total)}


@router.get("/active")
def active_run(manager: EngineManager = Depends(get_manager)) -> dict:
    return {"data": manager.snapshot()}


@router.get("/{run_id}")
def get_run(run_id: str, conn: Connection = Depends(get_conn)) -> dict:
    run = _existing(conn, run_id)
    return {"data": {**run, "workers": repo.get_run_workers(conn, run["id"])}}


@router.get("/{run_id}/jobs")
def get_run_jobs(run_id: str, conn: Connection = Depends(get_conn)) -> dict:
    run = _existing(conn, run_id)
    return {"data": repo.get_run_jobs(conn, run["id"])}


@router.get("/{run_id}/events")
def get_run_events(run_id: str, conn: Connection = Depends(get_conn)) -> dict:
    run = _existing(conn, run_id)
    return {"data": repo.get_run_events(conn, run["id"])}


@router.patch("/{run_id}")
def rename_run(run_id: str, body: RenameIn, conn: Connection = Depends(get_conn)) -> dict:
    run = _existing(conn, run_id)
    return {"data": repo.rename_run(conn, run["id"], body.name)}


@router.post("/{run_id}/stop")
def stop_run(run_id: str, manager: EngineManager = Depends(get_manager), conn: Connection = Depends(get_conn)) -> dict:
    run = _existing(conn, run_id)
    manager.stop_run(run["id"])
    return {"data": _fresh(run["id"])}


@router.post("/{run_id}/workers", status_code=201)
def add_worker(
    run_id: str, body: AddWorkerIn, manager: EngineManager = Depends(get_manager), conn: Connection = Depends(get_conn)
) -> dict:
    run = _existing(conn, run_id)
    return {"data": {"worker_id": manager.add_worker(run["id"], body.speed)}}


def _worker_action(run_id: str, worker_id: str, manager: EngineManager, conn: Connection, command, **details) -> dict:
    run = _existing(conn, run_id)
    manager.control_worker(run["id"], worker_id, command)
    return {"data": {"run_id": run["id"], "worker_id": worker_id, **details}}


@router.post("/{run_id}/workers/{worker_id}/kill")
def kill_worker(
    run_id: str,
    worker_id: str,
    manager: EngineManager = Depends(get_manager),
    conn: Connection = Depends(get_conn),
) -> dict:
    return _worker_action(run_id, worker_id, manager, conn, lambda r: r.kill_worker(worker_id), action="kill")


@router.post("/{run_id}/workers/{worker_id}/hang")
def hang_worker(
    run_id: str,
    worker_id: str,
    body: HangIn | None = None,
    manager: EngineManager = Depends(get_manager),
    conn: Connection = Depends(get_conn),
) -> dict:
    seconds = body.seconds if body else None
    return _worker_action(
        run_id, worker_id, manager, conn, lambda r: r.hang_worker(worker_id, seconds=seconds),
        action="hang", seconds=seconds,
    )


@router.post("/{run_id}/workers/{worker_id}/speed")
def set_speed(
    run_id: str,
    worker_id: str,
    body: SpeedIn,
    manager: EngineManager = Depends(get_manager),
    conn: Connection = Depends(get_conn),
) -> dict:
    return _worker_action(
        run_id, worker_id, manager, conn, lambda r: r.set_speed(worker_id, body.speed),
        action="speed", speed=body.speed,
    )
