"""Health, machine information and UI presets."""

import platform
import sys

import psutil
from fastapi import APIRouter, Depends

from taskgrid.api.deps import get_manager
from taskgrid.api.manager import EngineManager
from taskgrid.api.presets import MAX_WORKERS, presets
from taskgrid.db import ping

router = APIRouter(tags=["system"])


def _version() -> str:
    try:
        import taskgrid

        return getattr(taskgrid, "__version__", "1.0.0")
    except ImportError:
        return "1.0.0"


@router.get("/health")
def health() -> dict:
    return {"data": {"status": "ok", "db": "ok" if ping() else "down", "version": _version()}}


@router.get("/system")
def system(manager: EngineManager = Depends(get_manager)) -> dict:
    return {
        "data": {
            "cpu_logical": psutil.cpu_count(logical=True),
            "cpu_physical": psutil.cpu_count(logical=False),
            "platform": platform.platform(),
            "python": sys.version.split()[0],
            "units_per_ms": manager.units_per_ms,
            "max_workers": MAX_WORKERS,
        }
    }


@router.get("/presets")
def get_presets() -> dict:
    return {"data": presets()}
