"""API test setup: everything runs against taskgrid_test, never the dev database."""

import os

os.environ["TASKGRID_TEST_DB"] = "1"

import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from taskgrid.config import API_DIR, get_settings  # noqa: E402
from taskgrid.db import get_engine  # noqa: E402

get_settings.cache_clear()
get_engine.cache_clear()

from api_support import wait_idle  # noqa: E402

TABLES = "run_events, run_jobs, run_workers, runs, experiments"


def _assert_test_database() -> None:
    settings = get_settings()
    assert settings.database_name == settings.db_test_name != settings.db_name
    with get_engine().connect() as conn:
        assert conn.execute(text("select current_database()")).scalar_one() == settings.db_test_name


@pytest.fixture(scope="session", autouse=True)
def migrated_test_db():
    _assert_test_database()
    config = Config(str(API_DIR / "alembic.ini"))
    config.attributes["configure_logger"] = False
    command.upgrade(config, "head")
    yield


@pytest.fixture(scope="session")
def app():
    from taskgrid.api.app import app

    return app


@pytest.fixture(scope="session")
def client(app, migrated_test_db):
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture(autouse=True)
def clean_db(request):
    if "client" in request.fixturenames:
        app = request.getfixturevalue("app")
        manager = getattr(app.state, "manager", None)
        if manager is not None and manager.busy:
            manager.shutdown()
            wait_idle(app)
    _assert_test_database()
    with get_engine().begin() as conn:
        conn.execute(text(f"truncate {TABLES} restart identity"))
    yield


