import time

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

from taskgrid.api.presets import profile_speeds
from taskgrid.db import get_engine
from taskgrid.db.tables import metadata


def test_health(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    data = res.json()["data"]
    assert data["status"] == "ok" and data["db"] == "ok" and data["version"]


def test_system(client):
    data = client.get("/api/system").json()["data"]
    assert data["cpu_logical"] >= 1 and data["cpu_physical"] >= 1
    assert data["max_workers"] == 16
    assert data["python"].startswith("3.")
    assert data["platform"]
    assert "units_per_ms" in data


def test_presets(client):
    data = client.get("/api/presets").json()["data"]
    profiles = {p["id"]: p for p in data["worker_profiles"]}
    assert set(profiles) == {"equal", "one_slow", "mixed", "slow_half"}
    assert profiles["mixed"]["speeds"] == [1.0, 1.0, 0.5, 0.25]
    assert profiles["one_slow"]["speeds_by_count"]["3"] == [1.0, 1.0, 0.25]
    assert 3 <= len(data["workloads"]) <= 4
    for preset in data["workloads"]:
        assert {"id", "label", "description", "workload"} <= set(preset)
    assert data["defaults"]["max_workers"] == 16


def test_profile_speeds():
    assert profile_speeds("equal", 3) == [1.0, 1.0, 1.0]
    assert profile_speeds("slow_half", 4) == [1.0, 1.0, 0.5, 0.5]
    assert profile_speeds("mixed", 6) == [1.0, 1.0, 0.5, 0.25, 1.0, 1.0]


def test_cors_allows_dashboard_origin(client):
    res = client.options("/api/health", headers={"Origin": "http://localhost:5190",
                                                 "Access-Control-Request-Method": "GET"})
    assert res.headers["access-control-allow-origin"] == "http://localhost:5190"


def test_unknown_route_uses_error_envelope(client):
    res = client.get("/api/nope")
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "not_found"


def test_migration_matches_table_definitions():
    with get_engine().connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), metadata)
    assert diff == []


def test_websocket_sends_snapshot_on_connect(client):
    with client.websocket_connect("/api/ws") as ws:
        assert ws.receive_json() == {"type": "snapshot", "data": None}


def test_websocket_many_clients_and_disconnects(client, app):
    hub = app.state.manager.hub
    with client.websocket_connect("/api/ws") as first, client.websocket_connect("/api/ws") as second:
        assert first.receive_json()["type"] == "snapshot"
        assert second.receive_json()["type"] == "snapshot"
    with client.websocket_connect("/api/ws") as third:
        assert third.receive_json()["type"] == "snapshot"
    deadline = time.monotonic() + 2
    while len(hub) and time.monotonic() < deadline:
        time.sleep(0.02)
    assert len(hub) == 0
