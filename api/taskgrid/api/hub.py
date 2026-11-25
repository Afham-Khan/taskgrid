"""WebSocket fan-out. Each client has its own bounded queue and sender task,
so a slow or stuck client only drops its own old messages and never blocks the others."""

import asyncio
import json
import logging

from fastapi import WebSocket

log = logging.getLogger("taskgrid.api")

CLIENT_QUEUE_SIZE = 64


def encode(message: dict) -> str:
    return json.dumps(message, default=str, separators=(",", ":"))


class Client:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.queue: asyncio.Queue[str] = asyncio.Queue(CLIENT_QUEUE_SIZE)
        self.task: asyncio.Task | None = None

    def push(self, text: str) -> None:
        if self.queue.full():
            self.queue.get_nowait()  # drop the oldest message for this client only
        self.queue.put_nowait(text)

    async def pump(self) -> None:
        while True:
            text = await self.queue.get()
            await self.ws.send_text(text)


class Hub:
    """Must be used from the event loop thread."""

    def __init__(self) -> None:
        self.clients: set[Client] = set()

    def __len__(self) -> int:
        return len(self.clients)

    async def serve(self, ws: WebSocket, first_message: dict) -> None:
        """Run one connection until the client disconnects."""
        await ws.accept()
        client = Client(ws)
        client.push(encode(first_message))
        self.clients.add(client)
        client.task = asyncio.create_task(client.pump())
        client.task.add_done_callback(lambda _: self.clients.discard(client))
        try:
            await self._drain(ws)
        finally:
            self.clients.discard(client)
            client.task.cancel()
            await asyncio.wait({client.task})

    @staticmethod
    async def _drain(ws: WebSocket) -> None:
        """The protocol is server to client only; reading just notices the disconnect."""
        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                return

    def broadcast(self, message: dict) -> None:
        if not self.clients:
            return
        text = encode(message)
        for client in list(self.clients):
            client.push(text)
