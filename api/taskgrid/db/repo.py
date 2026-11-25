"""Query functions over the TaskGrid tables. Nothing here deletes rows."""

from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import Connection, Engine, func, insert, select, update

from taskgrid.db.tables import experiments, run_events, run_jobs, run_workers, runs

INTERRUPTED = "Interrupted by a server restart."


def now() -> datetime:
    return datetime.now(timezone.utc)


def _one(conn: Connection, stmt) -> dict | None:
    row = conn.execute(stmt).mappings().first()
    return dict(row) if row else None


def _page(conn: Connection, stmt, page: int, per_page: int) -> tuple[list[dict], int]:
    total = conn.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = conn.execute(stmt.limit(per_page).offset((page - 1) * per_page)).mappings().all()
    return [dict(r) for r in rows], total


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# Runs


def next_live_run_number(conn: Connection) -> int:
    count = conn.execute(select(func.count()).select_from(runs).where(runs.c.source == "live")).scalar_one()
    return count + 1


def create_run(
    conn: Connection,
    *,
    name: str,
    policy: str,
    config: dict,
    source: str = "live",
    experiment_id: UUID | None = None,
) -> dict:
    stmt = (
        insert(runs)
        .values(name=name, status="running", policy=policy, config=config, source=source, experiment_id=experiment_id)
        .returning(*runs.c)
    )
    return dict(conn.execute(stmt).mappings().one())


def finish_run(
    engine: Engine,
    run_id: UUID,
    *,
    status: str,
    metrics: dict | None,
    workers: list[dict],
    jobs: list[dict],
    events: list[dict],
) -> None:
    """Store the end state of a run and all its rows in one transaction (bulk inserts)."""
    with engine.begin() as conn:
        conn.execute(
            update(runs).where(runs.c.id == run_id).values(status=status, metrics=metrics, finished_at=now())
        )
        if workers:
            conn.execute(insert(run_workers), [{**w, "run_id": run_id} for w in workers])
        if jobs:
            conn.execute(insert(run_jobs), [{**j, "run_id": run_id} for j in jobs])
        if events:
            conn.execute(insert(run_events), [{**e, "run_id": run_id} for e in events])


def list_runs(
    conn: Connection,
    *,
    page: int,
    per_page: int,
    status: str | None = None,
    policy: str | None = None,
    source: str | None = None,
    q: str | None = None,
) -> tuple[list[dict], int]:
    stmt = select(runs).order_by(runs.c.created_at.desc(), runs.c.id)
    if status:
        stmt = stmt.where(runs.c.status == status)
    if policy:
        stmt = stmt.where(runs.c.policy == policy)
    if source:
        stmt = stmt.where(runs.c.source == source)
    if q:
        stmt = stmt.where(runs.c.name.ilike(f"%{_escape_like(q)}%", escape="\\"))
    return _page(conn, stmt, page, per_page)


def get_run(conn: Connection, run_id: UUID) -> dict | None:
    return _one(conn, select(runs).where(runs.c.id == run_id))


def get_run_workers(conn: Connection, run_id: UUID) -> list[dict]:
    stmt = select(run_workers).where(run_workers.c.run_id == run_id).order_by(run_workers.c.worker_id)
    rows = [dict(r) for r in conn.execute(stmt).mappings()]
    rows.sort(key=lambda r: (len(r["worker_id"]), r["worker_id"]))
    return rows


def get_run_jobs(conn: Connection, run_id: UUID) -> list[dict]:
    stmt = select(run_jobs).where(run_jobs.c.run_id == run_id).order_by(run_jobs.c.job_id)
    return [dict(r) for r in conn.execute(stmt).mappings()]


def get_run_events(conn: Connection, run_id: UUID) -> list[dict]:
    stmt = select(run_events).where(run_events.c.run_id == run_id).order_by(run_events.c.t_ms, run_events.c.id)
    return [dict(r) for r in conn.execute(stmt).mappings()]


def rename_run(conn: Connection, run_id: UUID, name: str) -> dict | None:
    stmt = update(runs).where(runs.c.id == run_id).values(name=name).returning(*runs.c)
    return _one(conn, stmt)


def list_experiment_runs(conn: Connection, experiment_id: UUID) -> list[dict]:
    stmt = select(runs).where(runs.c.experiment_id == experiment_id).order_by(runs.c.created_at)
    return [dict(r) for r in conn.execute(stmt).mappings()]


# Experiments


def create_experiment(conn: Connection, *, kind: str, params: dict) -> dict:
    stmt = insert(experiments).values(kind=kind, status="queued", params=params).returning(*experiments.c)
    return dict(conn.execute(stmt).mappings().one())


def update_experiment(conn: Connection, experiment_id: UUID, **values: Any) -> None:
    conn.execute(update(experiments).where(experiments.c.id == experiment_id).values(**values))


def get_experiment(conn: Connection, experiment_id: UUID) -> dict | None:
    return _one(conn, select(experiments).where(experiments.c.id == experiment_id))


def list_experiments(
    conn: Connection, *, page: int, per_page: int, kind: str | None = None, status: str | None = None
) -> tuple[list[dict], int]:
    stmt = select(experiments).order_by(experiments.c.created_at.desc(), experiments.c.id)
    if kind:
        stmt = stmt.where(experiments.c.kind == kind)
    if status:
        stmt = stmt.where(experiments.c.status == status)
    return _page(conn, stmt, page, per_page)


def mark_interrupted(conn: Connection) -> None:
    """After a restart nothing is running, so close rows a crash left open."""
    stamp = now()
    conn.execute(update(runs).where(runs.c.status == "running").values(status="failed", finished_at=stamp))
    conn.execute(
        update(experiments)
        .where(experiments.c.status.in_(["queued", "running"]))
        .values(status="failed", error=INTERRUPTED, finished_at=stamp)
    )
