import asyncio
import json

from taskgrid.api.hub import CLIENT_QUEUE_SIZE, Client, Hub


class StuckSocket:
    """A client that never reads: send_text blocks forever."""

    async def send_text(self, text):
        await asyncio.Event().wait()


class FastSocket:
    def __init__(self):
        self.sent = []

    async def send_text(self, text):
        self.sent.append(json.loads(text))


def test_slow_client_drops_its_own_old_messages_and_does_not_block_others():
    async def scenario():
        hub = Hub()
        slow, fast = Client(StuckSocket()), Client(FastSocket())
        hub.clients |= {slow, fast}
        tasks = [asyncio.create_task(c.pump()) for c in (slow, fast)]
        for i in range(CLIENT_QUEUE_SIZE * 3):
            hub.broadcast({"type": "snapshot", "data": i})
            await asyncio.sleep(0)
        await asyncio.sleep(0.01)
        for task in tasks:
            task.cancel()
        return slow, fast

    slow, fast = asyncio.run(scenario())
    assert slow.queue.qsize() <= CLIENT_QUEUE_SIZE
    assert [m["data"] for m in fast.ws.sent] == list(range(CLIENT_QUEUE_SIZE * 3))
