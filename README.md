<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/taskgrid-logo-dark.svg">
    <img src="brand/taskgrid-logo.svg" alt="TaskGrid" width="300">
  </picture>
</p>

# TaskGrid

A fault-tolerant parallel task scheduler with load balancing and a live dashboard.
Semester project for Parallel & Distributed Computing, by Afham, Zain, Daniyal and Wasay.

When many jobs run on many workers, two things go wrong. The load becomes uneven: some
workers are slower, some jobs are much bigger, and a simple scheduler leaves fast workers
idle while slow ones fall behind. And workers fail: a process crashes or freezes, and the
jobs it was holding are lost. TaskGrid is a scheduler that hands CPU-heavy jobs to a pool
of worker processes of different speeds, balances the load with one of three policies,
detects crashed or frozen workers through heartbeats, safely re-runs their jobs elsewhere,
and guarantees every job's result is counted exactly once. It measures every run
(makespan, throughput, latency, imbalance, recovery time) and has a benchmark tool that
turns those measurements into speedup, efficiency and fault-recovery charts.

## Features

- Scheduler thread plus 1 to 16 worker **processes**, talking only through message queues
- Heterogeneous workers: each worker has a speed from 0.1 to 1.0, changeable at runtime
- Three load-balancing policies: round robin, least loaded, work stealing
- Heartbeat failure detection (alive, suspect, dead), fencing, automatic re-queue,
  optional auto-restart, exactly-once results
- Fault injection: kill a worker, freeze it, slow it down, add a worker; or schedule
  faults in the run config so experiments are reproducible
- Deterministic workloads (seeded): four CPU-bound job kinds, fixed / uniform / skewed
  sizes, burst or Poisson-stream arrivals
- Correctness check: every parallel run's result checksum equals the serial run's
- REST + WebSocket API (FastAPI) with run history and experiments stored in PostgreSQL
- Benchmark CLI that writes CSVs, six charts and a summary for the report
- Live dashboard (Next.js) that shows workers, queues and faults as they happen

## How it works

### Processes, threads and messages

```
API process (FastAPI, port 8020)
 └─ EngineRun thread  = the scheduler ("manager")
      │   owns the global queue, a mirror of every worker's queue,
      │   the load-balancing policy and the heartbeat monitor
      │
      ├─ inbox Queue ──►  Worker process W1   main thread:      runs jobs (FIFO)
      ├─ inbox Queue ──►  Worker process W2   receiver thread:  reads the inbox
      ├─ inbox Queue ──►  Worker process W3   heartbeat thread: "I am alive" every 250 ms
      └─ ...
      ◄────────── one shared outbox Queue (all workers → scheduler)
```

Workers share no memory with the scheduler. Every message is a small dict
(`assign`, `steal`, `hang`, `speed`, `shutdown` one way; `ready`, `heartbeat`, `started`,
`done`, `stolen`, `idle` the other) sent over a `multiprocessing.Queue`. Replacing the
queues with sockets would let the same protocol run across machines.

The scheduler loop, every few milliseconds: read messages from the outbox, apply commands
(kill, freeze, add worker), release jobs whose arrival time has come, check heartbeats,
dispatch queued jobs with the policy, and let idle workers steal.

### System

```mermaid
flowchart LR
    B["Dashboard (Next.js, :5190)"] -- "REST /api/*" --> A["API (FastAPI, :8020)"]
    A -- "WebSocket: snapshots 10 Hz, events" --> B
    A -- "start / stop / inject faults" --> E["Engine: scheduler + worker processes"]
    E -- "events, snapshots, final metrics" --> A
    A -- "runs, workers, jobs, events, experiments" --> D[("PostgreSQL :5438")]
    C["Benchmark CLI"] -- "runs directly" --> E
    C --> R["reports/runs/ (CSVs, charts, summary)"]
```

Only one run or experiment uses the CPU at a time; the API returns `409 engine_busy` for a
second one. Results are written to the database in bulk when a run ends, so the database
never slows the scheduler down.

### Load-balancing policies

| Policy | How it places a job | Strength | Weakness |
|---|---|---|---|
| `round_robin` | Next alive worker in turn | Simple, no state | Ignores load and speed; slow workers pile up jobs |
| `least_loaded` | Alive worker with the fewest outstanding jobs (queued + running) | Slow workers naturally get fewer jobs | Decides once; cannot fix a queue that is already too long |
| `work_stealing` | Round robin, then an idle worker takes half of the queued jobs of the busiest worker (from the tail of its queue) | Balancing is driven by idle workers, adapts to skewed job sizes and slow workers | Extra messages per steal |

### Fault tolerance

| Step | What happens |
|---|---|
| 1. Heartbeat | Each worker's heartbeat thread reports every `heartbeat_ms` (default 250 ms). |
| 2. Suspect | Silent for 2 × `heartbeat_ms`: the worker is suspect and gets no new jobs. If it speaks again, it recovers. |
| 3. Dead | Silent for `timeout_ms` (default 1000 ms): declared dead, cause `timeout` (a frozen worker). A process that has exited is declared dead at once, cause `killed`. |
| 4. Fence | The scheduler terminates the process if it is still alive, so a frozen worker can never wake up and deliver stale results. |
| 5. Re-queue | All its outstanding jobs (queued + running) return to the global queue with `attempt + 1` and are re-dispatched by the policy. Optionally a replacement worker is started. |
| 6. Exactly-once | The first `done` for a job id is accepted; any later one is counted as a duplicate and ignored. At the end of every finished run `lost = 0`. |

This is why a killed worker is detected in a few milliseconds while a frozen one takes
about `timeout_ms`: a frozen process is still running, so only the heartbeat timeout can
catch it.

## PDC concepts in TaskGrid

| Concept | Where in TaskGrid | Lecture |
|---|---|---|
| Parallelism | Independent, deterministic CPU-bound jobs (`hash`, `primes`, `montecarlo`, `matmul`) run at the same time on separate processes (`engine/jobs.py`) | L1 |
| Fault tolerance | Heartbeats, suspect/dead detection, fencing, re-queue, exactly-once, fault injection (`engine/fault.py`, `engine/scheduler.py`) | L2 |
| Heterogeneity and load balancing | Per-worker speed, skewed job sizes, three policies (`engine/worker.py`, `engine/workload.py`, `engine/policies.py`) | L4 |
| Message passing | No shared memory; plain dict messages over inbox/outbox queues (`engine/messages.py`) | L6 |
| MIMD and multithreading | Each worker process runs its own jobs on its own core; inside it, three threads cooperate (`engine/worker.py`) | L7 |
| Performance analysis | Makespan, throughput, latency percentiles, utilization, imbalance, detection and recovery time; serial baseline (`engine/metrics.py`, `engine/serial.py`) | L10 |
| Scalability | Speedup, efficiency, Karp–Flatt serial fraction and fitted Amdahl curve over 1 to 12 workers (`bench/`) | L13 |
| Scheduling | Scheduler loop, global queue, dispatch policies, Poisson arrivals (`engine/scheduler.py`, `engine/workload.py`) | L14 |

## Tech stack

| Part | Technology | Port |
|---|---|---|
| Engine | Python 3.12, `multiprocessing`, `threading` | none |
| API | FastAPI, Uvicorn, WebSocket, Pydantic | **8020** |
| Database | PostgreSQL (embedded, started by `npm run db`), SQLAlchemy 2 Core, Alembic, psycopg 3 | **5438** |
| Benchmarks | Python CLI, matplotlib, NumPy | none |
| Dashboard | Next.js 15 (App Router), TypeScript, Tailwind CSS 3.4, zustand, Recharts | **5190** |
| Dev tooling | Node 22 scripts, `concurrently`, `embedded-postgres`, pytest | |

No Docker and no system-wide PostgreSQL install are needed: the database runs from the
`embedded-postgres` npm package and keeps its data in `.pgdata/`.

## Getting started (Windows)

Prerequisites: **Python 3.12**, **Node.js 22**, **Git**. Check with `python --version`
and `node --version`. More detail and troubleshooting: [docs/SETUP.md](docs/SETUP.md).

```
git clone <repo-url> TaskGrid
cd TaskGrid
npm install                # embedded PostgreSQL + concurrently
npm run db                 # terminal 1: start PostgreSQL, leave it running
```

The first `npm run db` creates `.pgdata/` and writes `api/.env` with a random database
password. Wait for `PostgreSQL ready on 127.0.0.1:5438`, then in a second terminal:

```
npm run setup:api          # creates api/.venv and installs the Python packages
npm run migrate            # creates the tables (Alembic upgrade head)
cd web && npm install && cd ..
```

Now start everything. `npm run dev` starts the database itself, so first stop terminal 1
with Ctrl+C, then:

```
npm run dev                # PostgreSQL (5438) + API (8020) + dashboard (5190)
```

Open http://localhost:5190. The API is at http://127.0.0.1:8020/api/health.

Notes:

- There is one database server with two databases: `taskgrid` (your runs) and
  `taskgrid_test` (used only by the tests).
- `api/.env` holds the only copy of the database password. It is not committed. Do not
  delete it while `.pgdata/` exists, or the database cannot be opened.
- The dashboard lives in `web/`. `npm run dev:mock` inside `web/` runs it with simulated
  data and no backend, which is handy for UI work.

## Tests and benchmarks

Tests (188 pytest tests for the engine, the API and the benchmark CLI; about a minute).
PostgreSQL must be running (`npm run db`), because the API tests use `taskgrid_test`:

```
npm test
```

Benchmarks run the engine directly (no API, no database needed):

| Command | What it does | Time |
|---|---|---|
| `npm run bench` | Full run of all three experiments: scalability, policies, faults | several minutes |
| `npm run bench:quick` | Tiny smoke run to check everything works; numbers are not for the report | about a minute or less |
| `npm run bench -- scalability` | One experiment only (`scalability`, `policies` or `faults`) | |
| `npm run bench -- --help` | All options (`--workers`, `--pool`, `--repeats`, `--jobs`, `--mean-units`, `--seed`, `--out`) | |

Each run writes a new folder `reports/runs/<timestamp>/`:

| File | Content |
|---|---|
| `scalability.csv`, `policies.csv`, `faults.csv` | Raw numbers per experiment |
| `1_speedup.png` | Speedup vs ideal and the fitted Amdahl curve |
| `2_efficiency.png` | Efficiency vs worker count |
| `3_karp_flatt.png` | Karp–Flatt serial fraction |
| `4_policies.png` | Makespan per policy, equal and mixed worker speeds |
| `5_imbalance.png` | Load imbalance per policy |
| `6_faults.png` | Makespan overhead, detection and recovery time under faults |
| `summary.md` | Machine details, settings, result tables and a short interpretation |

For numbers that go into the report, close other programs and run `npm run bench` on an
idle machine (plugged in, not on battery saver). Timings change with background load.

## Project structure

```
TaskGrid/
├── api/                      Python backend
│   ├── taskgrid/
│   │   ├── engine/           the scheduler, workers, policies, fault tolerance (PDC core)
│   │   ├── api/              FastAPI app, REST routers, WebSocket hub, experiments runner
│   │   ├── db/               tables and repository (SQLAlchemy Core)
│   │   ├── bench/            benchmark CLI, analysis, charts, summary
│   │   └── config.py         settings read from api/.env
│   ├── migrations/           Alembic migrations
│   ├── tests/                pytest: engine/, api/, bench/
│   ├── requirements.txt
│   └── pyproject.toml
├── web/                      Next.js dashboard (dashboard branch)
├── docs/                     ARCHITECTURE.md (the contract), SETUP.md
├── scripts/                  db.mjs (embedded PostgreSQL), py.mjs (runs the venv Python)
├── reports/runs/             benchmark output (not committed)
├── brand/                    logo
└── package.json              all npm run commands
```

Engine modules (`api/taskgrid/engine/`):

| Module | Responsibility |
|---|---|
| `scheduler.py` | The manager thread: global queue, dispatch, heartbeat checks, re-queue, exactly-once, snapshots |
| `policies.py` | `RoundRobin`, `LeastLoaded`, `WorkStealing` |
| `worker.py` | Worker process with job, receiver and heartbeat threads; speed simulation; freeze |
| `messages.py` | Every scheduler ↔ worker message type |
| `jobs.py` | The four CPU-bound job kinds and per-machine calibration (1 unit ≈ 1 ms of CPU) |
| `workload.py` | Seeded job generation: sizes (fixed, uniform, skewed) and arrivals (burst, Poisson stream) |
| `fault.py` | Heartbeat monitor, failure records, detection and recovery times |
| `metrics.py` | Makespan, throughput, latency, utilization, imbalance, checksum |
| `serial.py` | Serial baseline: same jobs in one process (T_serial and reference checksum) |
| `config.py` | `RunConfig`, `WorkerSpec`, `WorkloadSpec`, `FaultSpec` with validation |

## Dashboard

The dashboard (`web/`) connects to the API over REST and one shared WebSocket. Its
screens, as specified in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md):

| Page | Purpose |
|---|---|
| `/` Live | Set up a run, watch the worker grid (state, local queue, current job), global queue, KPIs, live throughput and activity feed; kill, freeze, slow down or add workers |
| `/experiments` | Start the scalability, policies and faults experiments; progress and history |
| `/experiments/[id]` | Speedup with ideal and Amdahl lines, efficiency, Karp–Flatt, policy comparison, fault recovery |
| `/runs` | Run history with search, filters and pagination |
| `/runs/[id]` | Metrics, per-worker Gantt timeline, latency histogram, event timeline, config |
| `/guide` | Each PDC concept, where it shows in TaskGrid, and its lecture |

## Team

| Member | Modules (explained at the viva) |
|---|---|
| Afham | `engine/scheduler.py`, `engine/policies.py` |
| Zain | `engine/worker.py`, `engine/jobs.py`, `engine/messages.py`, `engine/workload.py` |
| Daniyal | `engine/fault.py` (heartbeats, failure detection, recovery, fencing) |
| Wasay | `engine/metrics.py`, `bench/` (experiments, speedup, Amdahl, graphs) |

## Results

Measured on 2026-11-25 on one Windows 11 PC (6 physical cores, 12 logical CPUs, Python 3.12),
idle machine, 3 repeats per point (5 for the policy comparison), 200 jobs of about 30 ms
CPU each. Raw numbers are in [docs/results](docs/results).

### Scalability (least loaded, burst of fixed-size jobs)

| Workers | Time | Speedup | Efficiency | Karp–Flatt e |
|---:|---:|---:|---:|---:|
| 1 | 9.08 s | 1.00× | 100 % | – |
| 2 | 4.96 s | 1.84× | 92 % | 8.8 % |
| 4 | 2.98 s | 3.06× | 76 % | 10.2 % |
| 6 | 2.32 s | 3.93× | 66 % | 10.5 % |
| 8 | 2.06 s | 4.43× | 55 % | 11.5 % |
| 12 | 1.58 s | 5.79× | 48 % | 9.8 % |

Serial baseline 9.11 s. The fitted Amdahl serial fraction is f ≈ 0.10, which caps speedup
near 9.6×. Gains shrink after 6 workers because the machine has 6 physical cores; workers
7–12 share cores through hyper-threading.

<p><img src="docs/results/1_speedup.png" alt="Speedup vs workers" width="49%"> <img src="docs/results/2_efficiency.png" alt="Efficiency vs workers" width="49%"></p>

### Scheduling policies (4 workers, skewed job sizes)

| Workers | Round robin | Least loaded | Work stealing |
|---|---:|---:|---:|
| Equal speeds | 2.92 s (imbalance 1.15) | **2.20 s** (1.03) | 2.78 s (1.05) |
| Mixed speeds (1, 1, 0.5, 0.25) | 11.62 s (2.07) | 3.63 s (1.05) | **3.35 s** (1.03) |

With mixed speeds, round robin gives the quarter-speed worker as many jobs as the others,
so everyone waits for it (imbalance 2.07). Least loaded and work stealing react to the
real queues and finish about 3.5× faster.

<p><img src="docs/results/4_policies.png" alt="Policy comparison" width="49%"> <img src="docs/results/5_imbalance.png" alt="Load imbalance" width="49%"></p>

### Fault tolerance (4 workers, work stealing, faults at 30 % of the run)

| Scenario | Time | Overhead | Detection | Jobs moved | Lost | Duplicates |
|---|---:|---:|---:|---:|---:|---:|
| No fault | 2.18 s | – | – | – | 0 | 0 |
| Kill 1 worker | 2.73 s | +25 % | 9 ms | 37 | 0 | 0 |
| Kill 2 workers | 3.66 s | +68 % | 9 ms | 74 | 0 | 0 |
| Freeze 1 worker | 2.82 s | +29 % | 1,071 ms | 37 | 0 | 0 |

A killed process is noticed as soon as it exits; a frozen one is still running, so only the
1 s heartbeat timeout can catch it. No job was lost or counted twice in any run.

<p><img src="docs/results/6_faults.png" alt="Fault tolerance" width="70%"></p>

## Further reading

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the full contract (messages, events,
  metrics, database tables, API endpoints, WebSocket snapshot shape)
- [docs/SETUP.md](docs/SETUP.md): detailed setup and troubleshooting
