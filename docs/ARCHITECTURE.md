# TaskGrid architecture

This file is the contract between the engine, the API, the database and the dashboard.
Change it only on purpose, and update every side that depends on the change.

## 1. What TaskGrid is

A scheduler (manager) hands CPU-heavy jobs to worker **processes**. Workers have different
speeds and can crash or freeze. The scheduler balances the load with one of three policies,
detects failures with heartbeats, re-queues lost jobs, and measures everything.
A web dashboard shows it live and runs the performance experiments.

| Part | Folder | Tech | Port |
|---|---|---|---|
| Engine (the PDC core) | `api/taskgrid/engine` | Python 3.12, `multiprocessing`, `threading` | none |
| API | `api/taskgrid/api` | FastAPI, Uvicorn, WebSocket | **8020** |
| Database | `api/taskgrid/db`, `api/migrations` | PostgreSQL (embedded), SQLAlchemy 2 Core, Alembic, psycopg 3 | **5438** |
| Benchmarks | `api/taskgrid/bench` | Python CLI, matplotlib | none |
| Dashboard | `web` | Next.js 15 (App Router), TypeScript, Tailwind 3.4, zustand, Recharts | **5190** |

Never use ports 3000, 3001, 4000, 5180, 8010, 5432, 5434, 5436 (other projects on this PC).

Lecture map (used in the Guide page and the report):
L1 parallelism, L2 fault tolerance, L4 heterogeneity + load balancing, L6 message passing,
L7 MIMD + multithreading, L10 performance analysis, L13 scalability, L14 scheduling.

Module ownership (who explains what at the viva):

| Member | Modules |
|---|---|
| Afham | `engine/scheduler.py`, `engine/policies.py` |
| Zain | `engine/worker.py`, `engine/jobs.py`, `engine/messages.py`, `engine/workload.py` |
| Daniyal | `engine/fault.py` (heartbeats, failure detection, recovery, fencing) |
| Wasay | `engine/metrics.py`, `bench/` (experiments, speedup, Amdahl, graphs) |

## 2. Engine

### 2.1 Processes and threads

```
API process
 └─ EngineRun thread  (scheduler loop, the "manager")
      ├─ inbox Queue ──► Worker process W1  (main thread runs jobs,
      ├─ inbox Queue ──► Worker process W2   receiver thread reads inbox,
      └─ ...                                 heartbeat thread sends heartbeats)
      ◄── one shared outbox Queue (all workers → scheduler)
```

- Workers share **no memory** with the scheduler. All communication is messages over
  `multiprocessing.Queue` (message passing, L6). This is what makes the design portable to
  separate machines: swap the queues for sockets.
- Windows uses the `spawn` start method, so every process target is a top-level function and
  every message is a plain picklable dict.
- Only one run (live run or experiment) uses the CPU at a time. The API enforces this.
- The scheduler thread changes its state while holding one lock. It puts messages on worker
  inboxes, calls the event callback and starts worker processes only after releasing it, so
  `snapshot()` (from the API) never waits for the OS.

### 2.2 Messages (`engine/messages.py`)

Every message is a dict with `"type"` and `"worker"` (worker id like `"W3"`).

Scheduler → worker: `assign {jobs: [Job]}`, `steal {n, thief}`, `hang {seconds | None}`,
`speed {speed}`, `shutdown {}`.

Worker → scheduler: `ready {pid}`, `heartbeat {queued, running, completed, seq}`,
`started {job_id, expected_ms}`, `done {job_id, result, cpu_ms, wall_ms}`,
`stolen {thief, job_ids: [...], jobs: [Job]}` (may be empty), `idle {}`.
`thief` travels with the steal so the reply is credited correctly even if the thief died meanwhile.

A worker's receiver thread never blocks: `hang`, `speed` and `shutdown` take effect at once, even
while the worker is frozen (a new `hang` replaces the current one, counted from now; `None` =
until killed), and `assign` jobs are queued. Only replies wait: a `steal` received while frozen
is answered when the freeze ends. While frozen the worker sends no heartbeats and runs no jobs.

`Job` = `{id: int, kind: str, units: int, attempt: int}`.

### 2.3 Jobs and workload (`engine/jobs.py`, `engine/workload.py`)

- Job kinds, all deterministic and CPU-bound: `hash` (SHA-256 chain), `primes`
  (count primes in a range), `montecarlo` (seeded pi estimate), `matmul` (pure-Python
  matrix multiply). `mixed` picks kinds from the seed.
- **Units**: at startup the engine calibrates, per job kind, how much work equals 1 ms of CPU
  on this machine, so a job of `units = 40` takes about 40 ms here whatever its kind.
  The result (`units_per_ms = {hash, primes, montecarlo, matmul}`) is cached per process and
  exposed in `/api/system`.
- `speed` is a fraction of full CPU speed (0.1–1.0). A worker with `speed = 0.5` is a slower
  machine: after computing, it sleeps `cpu_ms * (1/speed - 1)`. Sleeping does not use CPU, so
  it simulates heterogeneity (L4) without stealing cores from other workers.
- `WorkloadSpec`: `kind`, `count` (1–5000), `size_dist` (`fixed | uniform | skewed`),
  `mean_units` (5–500), `arrival` (`burst` = all at t=0, `stream` = Poisson arrivals at
  `rate` jobs/s), `seed`. Same spec + seed always produces the same jobs.
  `skewed` is heavy-tailed (a few very large jobs), which is where load balancing matters.

### 2.4 Policies (`engine/policies.py`)

All policies decide **where a job goes when it is dispatched** (on arrival, on retry).
Each worker keeps a local FIFO queue.

| Policy | Rule |
|---|---|
| `round_robin` | Next alive worker in turn. Ignores load and speed. Every job is placed as soon as it arrives. |
| `least_loaded` | **Dynamic self-scheduling with a small prefetch window.** A worker holds at most `PREFETCH = 2` outstanding jobs (queued + running, as tracked by the scheduler): one running, one ready so it never waits for the scheduler. Further jobs stay in the **global queue** and are dispatched on later ticks, as soon as some worker has room, to the alive worker with the fewest outstanding jobs (ties to the lowest id). So a fast worker comes back for work often and a slow one rarely, even when all jobs arrive at t = 0. |
| `work_stealing` | Placement is round robin, every job at once. When a worker is idle, the scheduler picks the alive worker with the most queued (not started) jobs (must be ≥ 2) and sends it `steal {n = ceil(queued / 2)}`. The victim removes up to `n` jobs from the **tail** of its queue and replies `stolen`; the scheduler assigns them to the thief. One steal in flight per thief; a steal with no reply after `2 × heartbeat_ms` is given up (a frozen victim answers nothing), and a late reply is still handled. |

The contrast is the point of the policies experiment: round robin and work stealing push all
jobs out immediately (static placement, then repair by stealing); least loaded keeps them
centrally and hands them out on demand. With least loaded, `global_queue` in the snapshot holds
the jobs waiting for a free slot; with the other two it only holds jobs waiting for an alive
worker (e.g. re-queued jobs while the run is stalled).

A policy is a small class with `pick(job, workers) -> worker_id`, an optional `prefetch` limit
and, for work stealing, `on_idle(thief, workers) -> (victim, n) | None`. Adding a policy means
adding one class.

### 2.5 Fault tolerance (`engine/fault.py`)

- Every worker sends a heartbeat every `heartbeat_ms` (default 250) from its own thread (L7).
- Worker state from the scheduler's view: `starting → idle/busy → suspect → dead`, plus
  `hung` while an injected freeze has not yet timed out (shown as "Frozen" in the UI).
  `suspect` after `2 × heartbeat_ms` of silence, `dead` after `timeout_ms` (default 1000).
  Suspect workers get no new jobs until they recover.
- Limits: `timeout_ms ≥ max(4 × heartbeat_ms, 500)` (and ≤ 60000), enforced by both the API
  and `RunConfig`, so a busy machine (a worker's heartbeat thread waiting for the CPU, or the
  scheduler catching up) is not mistaken for a dead worker.
- The scheduler drains at most 500 messages per tick. If a tick hits that limit, it skips the
  silence checks (suspect / timeout) in that tick, because the unread backlog may hold the very
  heartbeats it would miss. Exits (`killed`) are still detected.
- A crashed process is also noticed directly when it exits (cause `killed`, detected in a few
  ms). A frozen process is still running, so only the heartbeat timeout can catch it (cause
  `timeout`). This is why kill detection is near 0 ms and freeze detection is about `timeout_ms`.
- When a worker is declared dead:
  1. **Fencing**: the scheduler terminates the process if it is still alive (a frozen worker
     must not come back and finish jobs nobody is waiting for), and from then on ignores every
     message still arriving from that worker (counted as `late_ignored`), including a `done` it
     sent just before it was terminated. Its `completed` and `busy_ms` are frozen at death.
  2. All its outstanding jobs (queued + running) go back to the global queue with
     `attempt + 1` and are re-dispatched by the policy (`job.requeued`).
  3. Optional `auto_restart`: spawn a replacement worker with the next free id. Its record is
     reserved under the engine lock; the process is started outside the lock (as for
     `add_worker` and start-up), so `snapshot()` never waits for the OS.
- **Exactly-once results**: the scheduler accepts the first `done` per job id and ignores
  later ones (`duplicates` counter). A job is never lost: `lost = total − completed` must be
  0 at the end of every finished run. A stopped run is not finished: its unfinished jobs are
  counted as `dropped`, not `lost`.
- Fault injection: `kill(worker)` = real `process.kill()`; `hang(worker, seconds)` = the
  worker stops heartbeats and work (a freeze or network partition); `speed(worker, s)`
  changes speed at runtime. Faults can also be scheduled in the config (`faults` list) so
  experiments are reproducible.
- If no worker is alive, jobs wait in the global queue and the run shows `stalled` until a
  worker is added or restarted.

### 2.6 Metrics (`engine/metrics.py`)

Per run:

| Metric | Meaning |
|---|---|
| `makespan_ms` | first submit → last completion |
| `throughput_jps` | completed / makespan |
| `latency_ms {mean, p50, p95, p99}` | completion − submit |
| `wait_ms {mean, p95}` | start − submit (time in queues) |
| `utilization {W1: 0.93, ...}` | busy time / time alive |
| `imbalance` | max busy ÷ mean busy over workers alive the whole run (1.0 = perfect) |
| `completed`, `lost`, `duplicates`, `late_ignored`, `reassigned`, `steals`, `stolen_jobs`, `failures` | counters (`late_ignored` = messages from workers already declared dead) |
| `lost` | jobs lost by a fault in a run that finished (`total − completed`); must be 0. Always 0 for a stopped run |
| `dropped` | jobs never completed because the run was stopped (status `stopped`): `total − completed`; 0 for any other status. Rows stored before this field existed lack it |
| `detection_ms {mean, max}` | fault time → declared dead; `null` without failures |
| `recovery_ms {mean, max}` | declared dead → last of its jobs completed elsewhere; a failure with no outstanding jobs has nothing to recover and is left out (`null` if no failure had any) |
| `checksum` | hash of all job results; equals the serial run's checksum (correctness) |

Experiment math (Wasay's part, `bench/`):
`speedup S(p) = T_serial / T(p)`, `efficiency E = S / p`,
Karp–Flatt serial fraction `e = (1/S − 1/p) / (1 − 1/p)`,
Amdahl curve `S(p) = 1 / (f + (1 − f) / p)` with `f` fitted from the measurements.
`T_serial` comes from `run_serial(workload)`: the same jobs, one process, no messaging.
Experiments (API and bench CLI alike) call `run_serial_isolated(workload, units_per_ms, cancel)`,
which runs it in a spawned child process with the same calibration as the engine runs: it does
not compete with the API process for the interpreter, and cancelling terminates it at once.
The scalability experiment always uses `arrival = "burst"` (forced by the API schema and by the
plan): with a stream, T(p) would measure the arrival rate, not the workers.

### 2.7 Python interface

```python
from taskgrid.engine import RunConfig, WorkerSpec, WorkloadSpec, FaultSpec, EngineRun, run_serial, run_blocking

run = EngineRun(config, on_event=callback)   # callback(event: dict), called from the engine thread
run.start()                                  # non-blocking
run.snapshot() -> dict                       # thread-safe, cheap (see §4.3)
run.kill_worker("W2"); run.hang_worker("W3", seconds=None); run.set_speed("W1", 0.5)
run.add_worker(speed=1.0) -> "W5"
run.stop()                                   # cancel; outstanding jobs are dropped, status "stopped"
run.wait(timeout=None) -> RunResult          # RunResult(metrics, jobs, workers, status)
run_blocking(config) -> RunResult            # start + wait, used by tests and bench
run_serial(workload) -> SerialResult         # makespan_ms, checksum
run_serial_isolated(workload, units_per_ms, cancel=None) -> SerialResult  # child process; raises SerialCancelled
```

`wait()` always returns: every clean-up step is guarded on its own, and if the full result
cannot be built the run ends with a minimal `RunResult` with status `failed`.
`calibrate()` is guarded by a lock, so concurrent first callers share one measurement; the API
passes its calibration to every `EngineRun` and serial baseline.

`RunConfig`: `policy`, `workers: list[WorkerSpec(speed=1.0)]` (1–16),
`workload: WorkloadSpec`, `heartbeat_ms` (20–5000), `timeout_ms` (max(4 × heartbeat_ms, 500)–60000), `auto_restart`,
`faults: list[FaultSpec(at_ms, action: "kill" | "hang", worker, seconds=None)]`.

Event dicts: `{"type", "t" (ms since run start), ...}`. Types:
`run.started`, `run.stalled`, `run.completed`, `run.stopped`, `run.failed`,
`worker.started`, `worker.suspect`, `worker.dead {cause: killed|timeout, outstanding}`,
`worker.recovered` (suspect → alive again), `worker.hung`, `worker.speed`, `worker.added`,
`job.submitted`, `job.assigned {reason: policy|steal|retry}`, `job.started`,
`job.completed {duplicate}`, `job.requeued`, `steal {thief, victim, jobs}`, `fault.injected`.
`job.*` events are high volume: the API does not forward or store them one by one.

## 3. Database

One database `taskgrid` (+ `taskgrid_test` for tests) on 127.0.0.1:5438, started with
`npm run db` (embedded PostgreSQL, data in `.pgdata/`, password written to `api/.env` on first
run). Migrations: Alembic (`api/migrations`). Queries: SQLAlchemy Core (no ORM).
Never drop or delete data from `taskgrid`. Tests use `taskgrid_test` only.

| Table | Columns |
|---|---|
| `experiments` | `id uuid pk`, `kind text` (scalability, policies, faults), `status text`, `params jsonb`, `results jsonb`, `progress jsonb`, `error text`, `created_at`, `started_at`, `finished_at` |
| `runs` | `id uuid pk`, `name text`, `status text` (running, completed, stopped, failed), `policy text`, `config jsonb`, `metrics jsonb`, `experiment_id uuid null fk`, `source text` (live, experiment), `created_at`, `finished_at` |
| `run_workers` | `run_id fk`, `worker_id text`, `speed real`, `pid int`, `completed int`, `busy_ms int`, `alive_ms int`, `final_state text`, `died_at_ms int null`, `cause text null`; pk (`run_id`, `worker_id`) |
| `run_jobs` | `run_id fk`, `job_id int`, `kind text`, `units int`, `attempts int`, `submitted_ms int`, `started_ms int`, `completed_ms int`, `worker_id text`, `steals int`; pk (`run_id`, `job_id`) |
| `run_events` | `id bigserial pk`, `run_id fk`, `t_ms int`, `type text`, `payload jsonb` (notable events only, never `job.*`) |

Rows are written in bulk when a run ends (jobs, workers, events) so the database never slows
the scheduler down.

## 4. API (port 8020, prefix `/api`)

No login: TaskGrid is a local lab tool. CORS allows `http://localhost:5190` and
`http://127.0.0.1:5190`.

### 4.1 Envelope

Success: `{"data": ...}`. Lists: `{"data": [...], "meta": {"page", "per_page", "total"}}`.
Errors: `{"error": {"code": "snake_case", "message": "Human sentence.", "details": {...}?}}`
with a matching HTTP status (400, 404, 409, 422, 500). Validation errors are 422 with
`details.fields = {"field.path": "message"}`.

### 4.2 Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `{status, db: "ok" \| "down", version}` |
| GET | `/api/system` | `{cpu_logical, cpu_physical, platform, python, units_per_ms, max_workers}` |
| GET | `/api/presets` | worker profiles (`equal`, `one_slow`, `mixed`, `slow_half`) and workload presets for the UI |
| POST | `/api/runs` | body = RunConfig JSON (+ optional `name`) → 201 run. 409 `engine_busy` if a run or experiment is active |
| GET | `/api/runs` | filters `status`, `policy`, `source`, `q` (one value per filter); `page`, `per_page` (10/25/50/100) |
| GET | `/api/runs/active` | current snapshot or `null` |
| GET | `/api/runs/{id}` | run with config, metrics, workers |
| GET | `/api/runs/{id}/jobs` | job rows (Gantt chart, latency histogram) |
| GET | `/api/runs/{id}/events` | stored notable events |
| PATCH | `/api/runs/{id}` | `{name}` rename |
| POST | `/api/runs/{id}/stop` | 409 if not running |
| POST | `/api/runs/{id}/workers` | `{speed}` add worker |
| POST | `/api/runs/{id}/workers/{wid}/kill` | |
| POST | `/api/runs/{id}/workers/{wid}/hang` | `{seconds \| null}` |
| POST | `/api/runs/{id}/workers/{wid}/speed` | `{speed}` (0.1–1.0) |
| POST | `/api/experiments` | `{kind, params}` → 202. 409 `engine_busy` |
| GET | `/api/experiments` | paginated, newest first |
| GET | `/api/experiments/{id}` | status, progress, results (chart-ready) |
| POST | `/api/experiments/{id}/cancel` | |

Nothing is ever deleted through the API.

Experiment params and results:

All experiment and run bodies take `heartbeat_ms` (50–2000, default 250) and `timeout_ms`
(≥ max(4 × heartbeat_ms, 500), ≤ 60000, default 1000).

- `scalability {workload, worker_counts: [1,2,4,...], repeats: 3}` (`workload.arrival` is always
  stored and run as `burst`) →
  `results.points = [{p, t_ms, t_ms_std, speedup, efficiency, karp_flatt}]`,
  `results.serial_ms`, `results.amdahl = {f, curve: [{p, speedup}]}` (curve up to max(worker counts, physical cores)),
  `results.cores_physical` (cores marked on charts, e.g. 6), `results.cores_logical` (hardware
  threads, e.g. 12) and `results.cores` (= `cores_logical`, kept for older readers).
- `policies {workload, profiles: ["equal", "mixed"], policies: [...], repeats: 3}` →
  `results.rows = [{policy, profile, makespan_ms, p95_ms, imbalance, steals}]`.
- `faults {workload, policy, kill_count: 1..3, at_fraction: 0.3, repeats: 3}` →
  `results.rows = [{scenario: "no_fault" | "kill_1" ..., makespan_ms, makespan_ms_std, overhead_pct, detection_ms, recovery_ms, reassigned, lost, duplicates}]`.
  `detection_ms` / `recovery_ms` are means over the repeats that measured one, `null` when none
  did (always `null` for `no_fault`); `reassigned` is the mean number of jobs moved off dead workers.

Every experiment run is also stored in `runs` with `source = "experiment"`.

### 4.3 WebSocket `ws://127.0.0.1:8020/api/ws`

Server → client only. Messages: `{"type": ..., "data": ...}`.

- `snapshot`: sent on connect and every 100 ms while a run is active (10 Hz). The API takes it in
  a worker thread (never on the event loop), one at a time: a slow snapshot delays the next
  tick instead of piling up.
- `event`: notable engine events (not `job.*`), for the activity feed.
- `run.finished`: `{run_id, status, metrics}`.
- `experiment.progress`: `{experiment_id, done, total, label}`; `experiment.finished`.

Snapshot shape:

```json
{
  "run_id": "uuid", "name": "Run 12", "status": "running", "policy": "work_stealing",
  "elapsed_ms": 4210,
  "totals": {"total": 400, "submitted": 400, "pending": 0, "queued": 37, "running": 4,
             "completed": 359, "reassigned": 6, "steals": 11, "duplicates": 0, "failures": 1},
  "throughput_jps": 85.2, "latency_ms": {"p50": 120, "p95": 410},
  "global_queue": [{"id": 371, "units": 40, "kind": "hash"}], "global_queue_len": 0,
  "workers": [{
    "id": "W1", "pid": 1234, "speed": 1.0, "state": "busy",
    "queue": [{"id": 380, "units": 35, "kind": "hash"}], "queue_len": 9,
    "current": {"id": 377, "kind": "hash", "units": 40, "started_ms": 4180, "expected_ms": 40},
    "completed": 92, "busy_ms": 3890, "heartbeat_age_ms": 40
  }]
}
```

`queue` and `global_queue` hold at most 24 items; the `_len` fields hold the real count.
`global_queue` is the scheduler's queue of submitted jobs not yet placed on a worker: with
`least_loaded` it is where jobs wait for a free prefetch slot, so it is usually long at the
start of a burst and drains as workers finish.

## 5. Dashboard (`web`)

Next.js App Router + TypeScript + Tailwind 3.4 (older iPad Safari). State with zustand, one
WebSocket connection shared by the whole app. REST calls go through `/api/*` (Next rewrite to
8020); the WebSocket connects straight to `NEXT_PUBLIC_WS_URL`.

Screens:

| Route | Purpose |
|---|---|
| `/` Live | Run setup panel, live worker grid (state, local queue tiles, current job progress, counters), global queue, KPI strip, live throughput chart, activity feed, fault buttons (kill, freeze, slow down, add worker) |
| `/experiments` | Start the three experiments, see progress, history |
| `/experiments/[id]` | Charts: speedup vs ideal and Amdahl, efficiency, Karp–Flatt; policy bars; fault recovery |
| `/runs` | History table: search, filters, pagination 10/25/50/100, mobile cards |
| `/runs/[id]` | Metrics, per-worker Gantt timeline, latency histogram, event timeline, config |
| `/guide` | Each PDC concept, where it shows in TaskGrid, and which lecture it comes from |

Design: calm, product-grade. Brand from the logo: ink `#14161B` and amber `#F2A33A`.
Amber is reserved for "work happening" (busy workers, running jobs, the primary brand mark),
not for every button. Worker states each have one fixed color, the same everywhere:
idle (neutral), busy (amber), suspect (orange), dead (red), frozen (violet), stolen
work (blue). Light theme plus a dark "Night" theme. No gradients, no scale-on-hover, no
emoji. Fonts: Geist Sans and Geist Mono (numbers, ids). Tokens live in
`web/src/styles/globals.css`; components use Tailwind role names, never raw hex.
Must work at 375 px, 768 px and desktop widths with no horizontal page scroll.

## 6. Running it

```
npm install            # root: embedded Postgres + concurrently
npm run db             # first run creates .pgdata and api/.env
npm run setup:api      # creates api/.venv and installs Python packages
npm run migrate        # Alembic upgrade head
npm run dev            # db + api (8020) + web (5190)
npm test               # pytest
npm run bench          # CLI experiments → reports/runs/<timestamp>/ (CSVs, charts, summary.md)
```
