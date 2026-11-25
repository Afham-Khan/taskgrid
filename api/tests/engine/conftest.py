import pytest

from taskgrid.engine.jobs import calibrate


@pytest.fixture(scope="session")
def units_per_ms():
    return calibrate()
