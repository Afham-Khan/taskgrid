"""Database access: SQLAlchemy Core engine, table definitions and queries."""

from functools import lru_cache

from sqlalchemy import Engine, create_engine, text

from taskgrid.config import get_settings


@lru_cache
def get_engine() -> Engine:
    return create_engine(get_settings().database_url, pool_pre_ping=True, future=True)


def ping() -> bool:
    try:
        with get_engine().connect() as conn:
            conn.execute(text("select 1"))
        return True
    except Exception:
        return False
