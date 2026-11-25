"""initial tables: experiments, runs, run_workers, run_jobs, run_events

Revision ID: 0001
Revises:
Create Date: 2026-11-25
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def _created_at() -> sa.Column:
    return sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def _uuid_pk() -> sa.Column:
    return sa.Column("id", UUID(as_uuid=True), server_default=sa.text("gen_random_uuid()"), nullable=False)


def upgrade() -> None:
    op.create_table(
        "experiments",
        _uuid_pk(),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("params", JSONB(), nullable=False),
        sa.Column("results", JSONB()),
        sa.Column("progress", JSONB()),
        sa.Column("error", sa.Text()),
        _created_at(),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.PrimaryKeyConstraint("id", name="pk_experiments"),
    )
    op.create_index("ix_experiments_created_at", "experiments", ["created_at"])

    op.create_table(
        "runs",
        _uuid_pk(),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("policy", sa.Text(), nullable=False),
        sa.Column("config", JSONB(), nullable=False),
        sa.Column("metrics", JSONB()),
        sa.Column("experiment_id", UUID(as_uuid=True)),
        sa.Column("source", sa.Text(), nullable=False),
        _created_at(),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.PrimaryKeyConstraint("id", name="pk_runs"),
        sa.ForeignKeyConstraint(["experiment_id"], ["experiments.id"], name="fk_runs_experiment_id_experiments"),
    )
    op.create_index("ix_runs_created_at", "runs", ["created_at"])
    op.create_index("ix_runs_experiment_id", "runs", ["experiment_id"])
    op.create_index("ix_runs_status", "runs", ["status"])

    op.create_table(
        "run_workers",
        sa.Column("run_id", UUID(as_uuid=True), nullable=False),
        sa.Column("worker_id", sa.Text(), nullable=False),
        sa.Column("speed", sa.REAL(), nullable=False),
        sa.Column("pid", sa.Integer()),
        sa.Column("completed", sa.Integer(), nullable=False),
        sa.Column("busy_ms", sa.Integer(), nullable=False),
        sa.Column("alive_ms", sa.Integer(), nullable=False),
        sa.Column("final_state", sa.Text(), nullable=False),
        sa.Column("died_at_ms", sa.Integer()),
        sa.Column("cause", sa.Text()),
        sa.PrimaryKeyConstraint("run_id", "worker_id", name="pk_run_workers"),
        sa.ForeignKeyConstraint(["run_id"], ["runs.id"], name="fk_run_workers_run_id_runs"),
    )

    op.create_table(
        "run_jobs",
        sa.Column("run_id", UUID(as_uuid=True), nullable=False),
        sa.Column("job_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("units", sa.Integer(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("submitted_ms", sa.Integer()),
        sa.Column("started_ms", sa.Integer()),
        sa.Column("completed_ms", sa.Integer()),
        sa.Column("worker_id", sa.Text()),
        sa.Column("steals", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("run_id", "job_id", name="pk_run_jobs"),
        sa.ForeignKeyConstraint(["run_id"], ["runs.id"], name="fk_run_jobs_run_id_runs"),
    )

    op.create_table(
        "run_events",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("run_id", UUID(as_uuid=True), nullable=False),
        sa.Column("t_ms", sa.Integer(), nullable=False),
        sa.Column("type", sa.Text(), nullable=False),
        sa.Column("payload", JSONB(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_run_events"),
        sa.ForeignKeyConstraint(["run_id"], ["runs.id"], name="fk_run_events_run_id_runs"),
    )
    op.create_index("ix_run_events_run_id", "run_events", ["run_id"])


def downgrade() -> None:
    op.drop_table("run_events")
    op.drop_table("run_jobs")
    op.drop_table("run_workers")
    op.drop_table("runs")
    op.drop_table("experiments")
