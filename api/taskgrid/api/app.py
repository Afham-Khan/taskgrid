"""FastAPI application: routers, CORS, error envelope and the engine manager lifecycle."""

import asyncio
import logging
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from taskgrid.api.errors import install_error_handlers
from taskgrid.api.hub import Hub
from taskgrid.api.manager import EngineManager
from taskgrid.api.routers import experiments, runs, system, ws
from taskgrid.config import get_settings
from taskgrid.db import get_engine, ping, repo

log = logging.getLogger("taskgrid.api")


def _calibrate(manager: EngineManager) -> None:
    """Measure how much work of each job kind equals 1 ms of CPU here (cached by the engine)."""
    try:
        from taskgrid.engine.jobs import calibrate

        manager.units_per_ms = calibrate()
    except Exception:
        log.exception("Engine calibration failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    manager = EngineManager(get_engine(), Hub(), asyncio.get_running_loop())
    app.state.manager = manager
    threading.Thread(target=_calibrate, args=(manager,), name="calibrate", daemon=True).start()
    if await asyncio.to_thread(ping):
        await asyncio.to_thread(_close_interrupted)
    else:
        log.warning("Database is not reachable at startup; /api/health reports db=down.")
    yield
    await asyncio.to_thread(manager.shutdown)


def _close_interrupted() -> None:
    with get_engine().begin() as conn:
        repo.mark_interrupted(conn)


def create_app() -> FastAPI:
    app = FastAPI(title="TaskGrid API", version="1.0.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=get_settings().cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    install_error_handlers(app)
    for router in (system.router, runs.router, experiments.router, ws.router):
        app.include_router(router, prefix="/api")
    return app


app = create_app()
