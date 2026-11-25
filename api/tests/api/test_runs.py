import uuid

import pytest

from api_support import LONG_WORKLOAD, requires_engine, run_config, seed_run, wait_for, wait_idle


def fields(res) -> dict:
    assert res.status_code == 422
    error = res.json()["error"]
    assert error["code"] == "validation_error"
    return error["details"]["fields"]


# Read side (stored runs)


def test_list_runs_empty(client):
    res = client.get("/api/runs")
    assert res.status_code == 200
    assert res.json() == {"data": [], "meta": {"page": 1, "per_page": 25, "total": 0}}


def test_list_runs_pagination_newest_first(client):
    for i in range(1, 13):
        seed_run(f"Run {i}")
    body = client.get("/api/runs", params={"per_page": 10, "page": 2}).json()
    assert body["meta"] == {"page": 2, "per_page": 10, "total": 12}
    assert [r["name"] for r in body["data"]] == ["Run 2", "Run 1"]
    first = client.get("/api/runs", params={"per_page": 10}).json()["data"]
    assert first[0]["name"] == "Run 12" and len(first) == 10


def test_list_runs_filters_and_search(client):
    seed_run("Alpha", status="completed", policy="round_robin")
    seed_run("Beta", status="stopped", policy="work_stealing")
    seed_run("alphabet soup", status="completed", policy="work_stealing", source="experiment")
    seed_run("100%_done", status="completed")

    def names(**params):
        return sorted(r["name"] for r in client.get("/api/runs", params=params).json()["data"])

    assert names(status="stopped") == ["Beta"]
    assert names(policy="work_stealing") == ["Beta", "alphabet soup"]
    assert names(source="experiment") == ["alphabet soup"]
    assert names(q="ALPHA") == ["Alpha", "alphabet soup"]
    assert names(q="%_") == ["100%_done"]
    assert names(q="alpha", policy="round_robin") == ["Alpha"]


@pytest.mark.parametrize("params,field", [
    ({"per_page": 7}, "per_page"),
    ({"page": 0}, "page"),
    ({"status": "exploded"}, "status"),
    ({"policy": "random"}, "policy"),
    ({"source": "cli"}, "source"),
])
def test_list_runs_validation(client, params, field):
    assert field in fields(client.get("/api/runs", params=params))


def test_get_run_with_workers_jobs_events(client):
    run = seed_run("Stored")
    run_id = str(run["id"])
    data = client.get(f"/api/runs/{run_id}").json()["data"]
    assert data["id"] == run_id and data["status"] == "completed" and data["source"] == "live"
    assert data["config"]["policy"] == "least_loaded"
    assert data["metrics"]["makespan_ms"] == 100
    assert [w["worker_id"] for w in data["workers"]] == ["W1"]

    jobs = client.get(f"/api/runs/{run_id}/jobs").json()["data"]
    assert [j["job_id"] for j in jobs] == [0, 1]
    assert {"kind", "units", "attempts", "submitted_ms", "started_ms", "completed_ms", "worker_id", "steals"} <= set(jobs[0])

    events = client.get(f"/api/runs/{run_id}/events").json()["data"]
    assert [e["type"] for e in events] == ["run.started", "run.completed"]
    assert events[1]["payload"] == {"completed": 2}


@pytest.mark.parametrize("suffix", ["", "/jobs", "/events"])
@pytest.mark.parametrize("run_id", [str(uuid.uuid4()), "not-a-uuid"])
def test_get_run_404(client, run_id, suffix):
    res = client.get(f"/api/runs/{run_id}{suffix}")
    assert res.status_code == 404
    assert res.json()["error"] == {"code": "run_not_found", "message": "Run not found."}


def test_rename_run(client):
    run = seed_run("Old")
    res = client.patch(f"/api/runs/{run['id']}", json={"name": "  Baseline 4 workers  "})
    assert res.status_code == 200
    assert res.json()["data"]["name"] == "Baseline 4 workers"
    assert client.get(f"/api/runs/{run['id']}").json()["data"]["name"] == "Baseline 4 workers"


@pytest.mark.parametrize("body", [{"name": ""}, {"name": "   "}, {"name": "x" * 81}, {}, {"name": "ok", "extra": 1}])
def test_rename_run_validation(client, body):
    run = seed_run()
    assert fields(client.patch(f"/api/runs/{run['id']}", json=body))


def test_rename_run_404(client):
    assert client.patch(f"/api/runs/{uuid.uuid4()}", json={"name": "x"}).status_code == 404


def test_active_run_is_null_when_idle(client):
    assert client.get("/api/runs/active").json() == {"data": None}


@pytest.mark.parametrize("path,body", [
    ("stop", None),
    ("workers", {"speed": 1.0}),
    ("workers/W1/kill", None),
    ("workers/W1/hang", {"seconds": 1}),
    ("workers/W1/speed", {"speed": 0.5}),
])
def test_controls_on_a_finished_run_are_409(client, path, body):
    run = seed_run()
    res = client.post(f"/api/runs/{run['id']}/{path}", json=body)
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "run_not_running"


@pytest.mark.parametrize("path,body", [
    ("stop", None),
    ("workers", {"speed": 1.0}),
    ("workers/W1/kill", None),
    ("workers/W1/hang", None),
    ("workers/W1/speed", {"speed": 1.0}),
])
def test_controls_on_unknown_run_are_404(client, path, body):
    res = client.post(f"/api/runs/{uuid.uuid4()}/{path}", json=body)
    assert res.status_code == 404


# Start validation


@pytest.mark.parametrize("patch,field", [
    ({"workers": []}, "workers"),
    ({"workers": [{"speed": 1.0}] * 17}, "workers"),
    ({"workers": [{"speed": 0.05}]}, "workers.0.speed"),
    ({"workers": [{"speed": 2.5}]}, "workers.0.speed"),
    ({"policy": "random"}, "policy"),
    ({"workload": {"count": 0}}, "workload.count"),
    ({"workload": {"count": 5001}}, "workload.count"),
    ({"workload": {"mean_units": 4}}, "workload.mean_units"),
    ({"workload": {"mean_units": 501}}, "workload.mean_units"),
    ({"workload": {"rate": 0}}, "workload.rate"),
    ({"workload": {"kind": "sleep"}}, "workload.kind"),
    ({"workload": {"size_dist": "normal"}}, "workload.size_dist"),
    ({"workload": {"arrival": "later"}}, "workload.arrival"),
    ({"heartbeat_ms": 49}, "heartbeat_ms"),
    ({"heartbeat_ms": 2001, "timeout_ms": 5000}, "heartbeat_ms"),
    ({"heartbeat_ms": 250, "timeout_ms": 500}, "timeout_ms"),
    ({"heartbeat_ms": 250, "timeout_ms": 999}, "timeout_ms"),
    ({"heartbeat_ms": 50, "timeout_ms": 499}, "timeout_ms"),
    ({"faults": [{"at_ms": 10, "action": "explode", "worker": "W1"}]}, "faults.0.action"),
    ({"faults": [{"at_ms": 10, "action": "kill", "worker": "X1"}]}, "faults.0.worker"),
    ({"faults": [{"at_ms": 10, "action": "kill", "worker": "W9"}]}, "faults"),
    ({"name": ""}, "name"),
    ({"surprise": True}, "surprise"),
])
def test_start_run_validation(client, patch, field):
    body = run_config()
    for key, value in patch.items():
        body[key] = {**body[key], **value} if key == "workload" else value
    assert field in fields(client.post("/api/runs", json=body))
    assert client.get("/api/runs").json()["meta"]["total"] == 0


@pytest.mark.parametrize("arrival", ["burst", "stream"])
def test_null_rate_means_default(arrival):
    from taskgrid.api.schemas import RunConfigIn

    body = run_config()
    body["workload"] = {**body["workload"], "arrival": arrival, "rate": None}
    assert RunConfigIn.model_validate(body).workload.rate == 50.0


# Live runs (need the engine)


@requires_engine
def test_run_end_to_end_persists_rows(client, app):
    res = client.post("/api/runs", json=run_config(workers=2))
    assert res.status_code == 201
    run = res.json()["data"]
    assert run["status"] == "running" and run["name"] == "Run 1" and run["source"] == "live"
    wait_idle(app, timeout=60)

    data = client.get(f"/api/runs/{run['id']}").json()["data"]
    assert data["status"] == "completed"
    assert data["finished_at"] is not None
    assert data["metrics"]["completed"] == 24 and data["metrics"]["lost"] == 0
    assert sorted(w["worker_id"] for w in data["workers"]) == ["W1", "W2"]

    jobs = client.get(f"/api/runs/{run['id']}/jobs").json()["data"]
    assert len(jobs) == 24 and all(j["completed_ms"] is not None for j in jobs)
    events = client.get(f"/api/runs/{run['id']}/events").json()["data"]
    types = [e["type"] for e in events]
    assert "run.completed" in types
    assert not any(t.startswith("job.") for t in types)

    second = client.post("/api/runs", json=run_config(workers=1)).json()["data"]
    assert second["name"] == "Run 2"
    wait_idle(app, timeout=60)


@requires_engine
def test_custom_name_and_websocket_stream(client, app):
    with client.websocket_connect("/api/ws") as ws:
        assert ws.receive_json() == {"type": "snapshot", "data": None}
        run = client.post("/api/runs", json={**run_config(workers=2), "name": "Demo"}).json()["data"]
        assert run["name"] == "Demo"
        seen: dict[str, dict] = {}
        while "run.finished" not in seen:
            message = ws.receive_json()
            seen.setdefault(message["type"], message)
            if message["type"] == "event":
                assert not message["data"]["type"].startswith("job.")
    assert seen["run.finished"]["data"]["run_id"] == run["id"]
    assert seen["run.finished"]["data"]["status"] == "completed"
    assert "event" in seen
    wait_idle(app)


def _finished_message(ws) -> dict:
    message = ws.receive_json()
    while message["type"] != "run.finished":
        message = ws.receive_json()
    return message["data"]


@requires_engine
def test_database_down_at_run_end_still_frees_the_engine(client, app, monkeypatch):
    from taskgrid.api import manager as manager_module

    def db_down(*args, **kwargs):
        raise ConnectionError("database is down")

    monkeypatch.setattr(manager_module.repo, "finish_run", db_down)
    with client.websocket_connect("/api/ws") as ws:
        ws.receive_json()
        run = client.post("/api/runs", json=run_config(workers=2)).json()["data"]
        finished = _finished_message(ws)
    assert finished["run_id"] == run["id"] and finished["status"] == "completed"
    wait_idle(app, timeout=5)


@requires_engine
def test_engine_clean_up_failure_is_stored_as_failed(client, app, monkeypatch):
    from taskgrid.engine import EngineRun

    def broken(self):
        raise RuntimeError("metrics exploded")

    monkeypatch.setattr(EngineRun, "_build_result", broken)
    with client.websocket_connect("/api/ws") as ws:
        ws.receive_json()
        run = client.post("/api/runs", json=run_config(workers=2)).json()["data"]
        finished = _finished_message(ws)
    assert finished["status"] == "failed"
    wait_idle(app, timeout=5)
    assert client.get(f"/api/runs/{run['id']}").json()["data"]["status"] == "failed"


@requires_engine
def test_busy_engine_and_live_controls(client, app):
    run = client.post("/api/runs", json=run_config(LONG_WORKLOAD, workers=3)).json()["data"]
    run_id = run["id"]
    try:
        busy = client.post("/api/runs", json=run_config())
        assert busy.status_code == 409 and busy.json()["error"]["code"] == "engine_busy"
        busy = client.post("/api/experiments", json={"kind": "policies", "params": {"workload": LONG_WORKLOAD}})
        assert busy.status_code == 409 and busy.json()["error"]["code"] == "engine_busy"

        snap = wait_for(lambda: (s := client.get("/api/runs/active").json()["data"]) and s["status"] == "running" and s)
        assert snap["run_id"] == run_id and snap["name"] == run["name"]
        assert {"status", "policy", "elapsed_ms", "totals", "workers"} <= set(snap)

        assert client.post(f"/api/runs/{run_id}/workers/W1/speed", json={"speed": 0.5}).status_code == 200
        assert "speed" in fields(client.post(f"/api/runs/{run_id}/workers/W1/speed", json={"speed": 3}))
        assert client.post(f"/api/runs/{run_id}/workers/W2/hang", json={"seconds": None}).status_code == 200
        assert client.post(f"/api/runs/{run_id}/workers/W3/kill").status_code == 200
        missing = client.post(f"/api/runs/{run_id}/workers/W42/kill")
        assert missing.status_code == 404 and missing.json()["error"]["code"] == "worker_not_found"

        added = client.post(f"/api/runs/{run_id}/workers", json={"speed": 0.75})
        assert added.status_code == 201 and added.json()["data"]["worker_id"] == "W4"
        assert "speed" in fields(client.post(f"/api/runs/{run_id}/workers", json={"speed": 0}))
    finally:
        stopped = client.post(f"/api/runs/{run_id}/stop")
    assert stopped.status_code == 200
    assert stopped.json()["data"]["status"] == "stopped"
    wait_idle(app)
    assert client.post(f"/api/runs/{run_id}/stop").status_code == 409
    assert client.get("/api/runs/active").json()["data"] is None
    workers = client.get(f"/api/runs/{run_id}").json()["data"]["workers"]
    assert {w["worker_id"] for w in workers} >= {"W1", "W2", "W3", "W4"}
