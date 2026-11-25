import time
import uuid

import pytest
from sqlalchemy import select

from api_support import LONG_WORKLOAD, SMALL_WORKLOAD, requires_engine, wait_for, wait_idle
from taskgrid.db import get_engine, repo
from taskgrid.db.tables import runs


def seed_experiment(kind: str = "scalability", status: str = "completed") -> dict:
    with get_engine().begin() as conn:
        row = repo.create_experiment(conn, kind=kind, params={"workload": SMALL_WORKLOAD})
        repo.update_experiment(conn, row["id"], status=status)
    return row


def test_list_experiments_paginated_newest_first(client):
    for kind in ["scalability", "policies", "faults"] * 4:
        seed_experiment(kind)
    body = client.get("/api/experiments", params={"per_page": 10}).json()
    assert body["meta"] == {"page": 1, "per_page": 10, "total": 12}
    assert len(body["data"]) == 10
    stamps = [e["created_at"] for e in body["data"]]
    assert stamps == sorted(stamps, reverse=True)
    kinds = client.get("/api/experiments", params={"kind": "faults"}).json()
    assert kinds["meta"]["total"] == 4 and {e["kind"] for e in kinds["data"]} == {"faults"}
    assert "per_page" in client.get("/api/experiments", params={"per_page": 11}).json()["error"]["details"]["fields"]
    assert client.get("/api/experiments", params={"kind": "chaos"}).status_code == 422


def test_get_experiment(client):
    row = seed_experiment()
    data = client.get(f"/api/experiments/{row['id']}").json()["data"]
    assert data["id"] == str(row["id"]) and data["kind"] == "scalability" and data["run_ids"] == []


@pytest.mark.parametrize("experiment_id", [str(uuid.uuid4()), "nope"])
def test_experiment_404(client, experiment_id):
    res = client.get(f"/api/experiments/{experiment_id}")
    assert res.status_code == 404 and res.json()["error"]["code"] == "experiment_not_found"
    assert client.post(f"/api/experiments/{experiment_id}/cancel").status_code == 404


def test_cancel_finished_experiment_is_409(client):
    row = seed_experiment()
    res = client.post(f"/api/experiments/{row['id']}/cancel")
    assert res.status_code == 409 and res.json()["error"]["code"] == "experiment_not_running"


@pytest.mark.parametrize("body,field", [
    ({"kind": "chaos", "params": {}}, "kind"),
    ({"kind": "scalability", "params": {}}, "params.workload"),
    ({"kind": "scalability", "params": {"workload": SMALL_WORKLOAD, "worker_counts": [0, 2]}}, "params.worker_counts"),
    ({"kind": "scalability", "params": {"workload": SMALL_WORKLOAD, "repeats": 0}}, "params.repeats"),
    ({"kind": "policies", "params": {"workload": SMALL_WORKLOAD, "profiles": ["fast"]}}, "params.profiles.0"),
    ({"kind": "policies", "params": {"workload": SMALL_WORKLOAD, "policies": ["random"]}}, "params.policies.0"),
    ({"kind": "faults", "params": {"workload": SMALL_WORKLOAD, "kill_count": 4}}, "params.kill_count"),
    ({"kind": "faults", "params": {"workload": SMALL_WORKLOAD, "workers": 2, "kill_count": 2}}, "params.kill_count"),
    ({"kind": "faults", "params": {"workload": SMALL_WORKLOAD, "at_fraction": 1.5}}, "params.at_fraction"),
    ({"kind": "faults", "params": {"workload": {**SMALL_WORKLOAD, "count": 0}}}, "params.workload.count"),
    ({"kind": "faults", "params": {"workload": SMALL_WORKLOAD, "heartbeat_ms": 100, "timeout_ms": 300}},
     "params.timeout_ms"),
])
def test_start_experiment_validation(client, body, field):
    res = client.post("/api/experiments", json=body)
    assert res.status_code == 422
    assert field in res.json()["error"]["details"]["fields"]
    assert client.get("/api/experiments").json()["meta"]["total"] == 0


def _run_experiment(client, app, kind: str, params: dict) -> dict:
    res = client.post("/api/experiments", json={"kind": kind, "params": {"workload": SMALL_WORKLOAD, "repeats": 1, **params}})
    assert res.status_code == 202
    experiment = res.json()["data"]
    assert experiment["kind"] == kind and experiment["status"] in ("queued", "running")
    wait_idle(app, timeout=120)
    data = client.get(f"/api/experiments/{experiment['id']}").json()["data"]
    assert data["status"] == "completed", data["error"]
    assert data["progress"]["done"] == data["progress"]["total"]
    with get_engine().connect() as conn:
        stored = conn.execute(select(runs.c.source, runs.c.status).where(runs.c.experiment_id == data["id"])).all()
    assert stored and all(row == ("experiment", "completed") for row in stored)
    assert len(stored) == len(data["run_ids"])
    return data


@requires_engine
def test_scalability_experiment(client, app):
    data = _run_experiment(client, app, "scalability", {"worker_counts": [1, 2]})
    results = data["results"]
    assert [p["p"] for p in results["points"]] == [1, 2]
    assert results["serial_ms"] > 0 and results["cores"] == results["cores_logical"] >= 1
    assert 1 <= results["cores_physical"] <= results["cores_logical"]
    assert {"t_ms", "t_ms_std", "speedup", "efficiency", "karp_flatt"} <= set(results["points"][1])
    assert 0 <= results["amdahl"]["f"] <= 1 and results["amdahl"]["curve"]
    assert len(data["run_ids"]) == 2


@requires_engine
def test_policies_experiment(client, app):
    data = _run_experiment(client, app, "policies", {"workers": 2, "profiles": ["equal"],
                                                     "policies": ["round_robin", "work_stealing"]})
    rows = data["results"]["rows"]
    assert [(r["policy"], r["profile"]) for r in rows] == [("round_robin", "equal"), ("work_stealing", "equal")]
    assert all({"makespan_ms", "p95_ms", "imbalance", "steals"} <= set(r) for r in rows)


@requires_engine
def test_faults_experiment(client, app):
    workload = {**SMALL_WORKLOAD, "count": 60, "mean_units": 20}
    data = _run_experiment(client, app, "faults", {"workload": workload, "workers": 3, "kill_count": 1,
                                                   "heartbeat_ms": 100, "timeout_ms": 500})
    rows = {r["scenario"]: r for r in data["results"]["rows"]}
    assert set(rows) == {"no_fault", "kill_1"}
    assert rows["no_fault"]["overhead_pct"] == 0
    assert rows["kill_1"]["lost"] == 0
    assert {"makespan_ms", "detection_ms", "recovery_ms", "duplicates"} <= set(rows["kill_1"])


@requires_engine
def test_cancel_scalability_during_serial_baseline(client, app):
    """The serial baseline runs in a child process: cancel ends it at once and frees the engine."""
    import psutil

    params = {"workload": {**LONG_WORKLOAD, "arrival": "stream"}, "worker_counts": [1], "repeats": 1}
    with client.websocket_connect("/api/ws") as ws:
        ws.receive_json()
        experiment = client.post("/api/experiments", json={"kind": "scalability", "params": params}).json()["data"]
        assert experiment["params"]["workload"]["arrival"] == "burst"  # speedup needs a burst
        message = ws.receive_json()
        while message["type"] != "experiment.progress":
            message = ws.receive_json()
        assert message["data"]["label"] == "serial r1"
        wait_for(lambda: any(p.name().startswith("python") for p in psutil.Process().children()), timeout=10)
        began = time.monotonic()
        assert client.post(f"/api/experiments/{experiment['id']}/cancel").status_code == 200
        assert time.monotonic() - began < 5
    wait_idle(app, timeout=5)
    assert client.get(f"/api/experiments/{experiment['id']}").json()["data"]["status"] == "cancelled"
    wait_for(lambda: not psutil.Process().children(), timeout=5)
    assert client.post("/api/runs", json={"workers": [{"speed": 1}], "workload": SMALL_WORKLOAD}).status_code == 201
    wait_idle(app)


@requires_engine
def test_cancel_running_experiment(client, app):
    params = {"workload": LONG_WORKLOAD, "workers": 1, "profiles": ["equal"], "policies": ["least_loaded"], "repeats": 1}
    with client.websocket_connect("/api/ws") as ws:
        ws.receive_json()
        experiment = client.post("/api/experiments", json={"kind": "policies", "params": params}).json()["data"]
        message = ws.receive_json()
        while message["type"] != "experiment.progress":
            message = ws.receive_json()
        assert message["data"]["experiment_id"] == experiment["id"]
        assert {"done", "total", "label"} <= set(message["data"])
        busy = client.post("/api/runs", json={"workers": [{"speed": 1}], "workload": SMALL_WORKLOAD})
        assert busy.status_code == 409 and busy.json()["error"]["code"] == "engine_busy"
        wait_for(lambda: client.get("/api/runs/active").json()["data"])
        res = client.post(f"/api/experiments/{experiment['id']}/cancel")
        assert res.status_code == 200
        while message["type"] != "experiment.finished":
            message = ws.receive_json()
        assert message["data"]["status"] == "cancelled"
    wait_idle(app)
    data = client.get(f"/api/experiments/{experiment['id']}").json()["data"]
    assert data["status"] == "cancelled" and data["finished_at"] is not None
