"""WebSocket /api/ws: server-to-client live updates (snapshot, event, run.finished, experiment.*)."""

import asyncio

from fastapi import APIRouter, WebSocket

router = APIRouter()


@router.websocket("/ws")
async def live(ws: WebSocket) -> None:
    manager = ws.app.state.manager
    snapshot = await asyncio.to_thread(manager.snapshot)  # takes the engine lock: keep it off the event loop
    await manager.hub.serve(ws, {"type": "snapshot", "data": snapshot})
