"""WebSocket /api/ws: server-to-client live updates (snapshot, event, run.finished, experiment.*)."""

from fastapi import APIRouter, WebSocket

router = APIRouter()


@router.websocket("/ws")
async def live(ws: WebSocket) -> None:
    manager = ws.app.state.manager
    await manager.hub.serve(ws, {"type": "snapshot", "data": manager.snapshot()})
