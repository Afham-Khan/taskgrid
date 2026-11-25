# TaskGrid setup (Windows)

The short version is in the [README](../README.md#getting-started-windows). This page
explains each step and what to do when something goes wrong.

## 1. Prerequisites

| Tool | Version | Check | Notes |
|---|---|---|---|
| Python | 3.12 | `python --version` | Tick "Add python.exe to PATH" in the installer. `npm run setup:api` uses the `python` command. |
| Node.js | 22 | `node --version` | Includes npm. |
| Git | any recent | `git --version` | |

No Docker and no PostgreSQL installation are needed.

If `python --version` shows a different version (for example 3.11 or 3.13) because several
are installed, create the virtual environment with 3.12 yourself before step 3:

```
py -3.12 -m venv api\.venv
```

`npm run setup:api` reuses an existing `api\.venv` and only installs the packages.

## 2. Install and start the database

```
npm install
npm run db
```

`npm install` (in the repo root) downloads the embedded PostgreSQL binaries and
`concurrently`.

`npm run db` (`scripts/db.mjs`) starts PostgreSQL on `127.0.0.1:5438`. On the **first**
run it also:

- creates the data folder `.pgdata/`,
- generates a random password and writes `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_TEST_NAME`,
  `DB_USER` and `DB_PASSWORD` into `api/.env`,
- creates two databases: `taskgrid` (your runs and experiments) and `taskgrid_test`
  (used only by `npm test`).

Wait for `PostgreSQL ready on 127.0.0.1:5438 ...` and leave this terminal open.
Ctrl+C stops the server; the data stays in `.pgdata/`.

Both `.pgdata/` and `api/.env` are git-ignored. `api/.env` holds the only copy of the
password: never delete it while `.pgdata/` exists.

## 3. Python environment and tables

In a second terminal, from the repo root:

```
npm run setup:api
npm run migrate
```

`setup:api` creates `api/.venv` and installs `api/requirements.txt`. `migrate` runs
`alembic upgrade head` against `taskgrid` and needs the database from step 2 to be running.

All Python commands go through `node scripts/py.mjs ...`, which runs `api/.venv`'s Python
from inside `api/`. You can also call it directly, for example from `api/`:

```
.venv\Scripts\python.exe -m taskgrid.bench --help
```

## 4. Dashboard packages

```
cd web
npm install
cd ..
```

The dashboard needs no `.env` file: it calls the API through `/api/*` (forwarded to
`http://127.0.0.1:8020`) and opens its WebSocket at `ws://127.0.0.1:8020/api/ws` by default.

## 5. Run

`npm run dev` starts the database, the API and the dashboard together in one terminal,
so stop the `npm run db` terminal first (Ctrl+C); two copies of the database cannot run at
once. Then:

```
npm run dev
```

Open http://localhost:5190. Ctrl+C stops all three.

If you prefer separate terminals (easier to read the logs), run each of these in its own
terminal instead of `npm run dev`:

| Terminal | Command | Port |
|---|---|---|
| 1 | `npm run db` | 5438 |
| 2 | `npm run api` | 8020 |
| 3 | `npm run web` | 5190 |

Check the API with http://127.0.0.1:8020/api/health (`db` should be `"ok"`).

## 6. Every day after the first setup

```
git pull
npm run migrate            # only if new migrations arrived (needs the database running)
npm run dev
```

If `api/requirements.txt` changed, run `npm run setup:api` again. If `web/package.json`
changed, run `npm install` inside `web/`.

## Troubleshooting

| Problem | Cause and fix |
|---|---|
| `api/.venv is missing. Run npm run setup:api first.` | Step 3 was skipped. |
| `api/.env has no DB_PASSWORD but .pgdata exists` | `api/.env` was deleted or edited. Restore it from where you backed it up. If you have no copy and no data you need, rename `.pgdata` (for example to `.pgdata-old`) and run `npm run db` again to create a fresh database, then `npm run migrate`. |
| `npm run dev` stops right away, or the db part fails | Another `npm run db` is still running. Stop it, or use the three-terminal setup above. |
| Port 5438, 8020 or 5190 already in use | Something else is using it, often an older TaskGrid terminal. Close it, or find it with `netstat -ano \| findstr :8020`. |
| `npm run migrate` or `npm test` fails to connect | PostgreSQL is not running. Start `npm run db`. |
| API returns `409 engine_busy` | A run or experiment is already active. Only one may use the CPU at a time; stop it or wait. |
| Benchmark numbers vary a lot | Other programs are using the CPU. Close them and run on an idle, plugged-in machine. |
