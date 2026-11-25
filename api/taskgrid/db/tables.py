"""Table definitions (docs/ARCHITECTURE.md section 3). Rows are never deleted."""

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    REAL,
    Table,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

metadata = MetaData(
    naming_convention={
        "ix": "ix_%(table_name)s_%(column_0_name)s",
        "uq": "uq_%(table_name)s_%(column_0_name)s",
        "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
        "pk": "pk_%(table_name)s",
    }
)

experiments = Table(
    "experiments",
    metadata,
    Column("id", UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")),
    Column("kind", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("params", JSONB, nullable=False),
    Column("results", JSONB),
    Column("progress", JSONB),
    Column("error", Text),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
    Column("started_at", DateTime(timezone=True)),
    Column("finished_at", DateTime(timezone=True)),
    Index("ix_experiments_created_at", "created_at"),
)

runs = Table(
    "runs",
    metadata,
    Column("id", UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")),
    Column("name", Text, nullable=False),
    Column("status", Text, nullable=False),
    Column("policy", Text, nullable=False),
    Column("config", JSONB, nullable=False),
    Column("metrics", JSONB),
    Column("experiment_id", UUID(as_uuid=True), ForeignKey("experiments.id")),
    Column("source", Text, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False, server_default=func.now()),
    Column("finished_at", DateTime(timezone=True)),
    Index("ix_runs_created_at", "created_at"),
    Index("ix_runs_experiment_id", "experiment_id"),
    Index("ix_runs_status", "status"),
)

run_workers = Table(
    "run_workers",
    metadata,
    Column("run_id", UUID(as_uuid=True), ForeignKey("runs.id"), primary_key=True),
    Column("worker_id", Text, primary_key=True),
    Column("speed", REAL, nullable=False),
    Column("pid", Integer),
    Column("completed", Integer, nullable=False),
    Column("busy_ms", Integer, nullable=False),
    Column("alive_ms", Integer, nullable=False),
    Column("final_state", Text, nullable=False),
    Column("died_at_ms", Integer),
    Column("cause", Text),
)

run_jobs = Table(
    "run_jobs",
    metadata,
    Column("run_id", UUID(as_uuid=True), ForeignKey("runs.id"), primary_key=True),
    Column("job_id", Integer, primary_key=True),
    Column("kind", Text, nullable=False),
    Column("units", Integer, nullable=False),
    Column("attempts", Integer, nullable=False),
    Column("submitted_ms", Integer),
    Column("started_ms", Integer),
    Column("completed_ms", Integer),
    Column("worker_id", Text),
    Column("steals", Integer, nullable=False),
)

run_events = Table(
    "run_events",
    metadata,
    Column("id", BigInteger, primary_key=True, autoincrement=True),
    Column("run_id", UUID(as_uuid=True), ForeignKey("runs.id"), nullable=False),
    Column("t_ms", Integer, nullable=False),
    Column("type", Text, nullable=False),
    Column("payload", JSONB, nullable=False),
    Index("ix_run_events_run_id", "run_id"),
)
