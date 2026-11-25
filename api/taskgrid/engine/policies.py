"""Load-balancing policies: where a job goes when it is dispatched.

PDC concepts: load balancing on heterogeneous workers (L4) and scheduling (L14).

- RoundRobin: static, ignores load and speed. Cheap but blind.
- LeastLoaded: dynamic self-scheduling. Each worker holds at most a small prefetch window
  of jobs; the rest wait in the global queue and go to the worker with the fewest
  outstanding jobs as soon as one has room, so slow workers naturally receive less work.
- WorkStealing: places jobs round robin, then lets idle workers take ("steal") half of the
  queued jobs of the busiest worker. Balancing is driven by the idle workers themselves.

A policy sees the scheduler's worker records (objects with `id`, `num`, `queued` and
`outstanding`) sorted by worker number, and returns a worker id.
"""

from __future__ import annotations

import math


class Policy:
    name = "base"
    prefetch: int | None = None  # max outstanding jobs per worker; None = dispatch everything at once

    def has_room(self, worker) -> bool:
        return self.prefetch is None or worker.outstanding < self.prefetch

    def pick(self, job: dict, workers: list) -> str | None:
        raise NotImplementedError

    def on_idle(self, thief, workers: list) -> tuple[str, int] | None:
        """Only work stealing reacts to idle workers."""
        return None


class RoundRobin(Policy):
    name = "round_robin"

    def __init__(self) -> None:
        self._last_num = 0

    def pick(self, job: dict, workers: list) -> str | None:
        if not workers:
            return None
        after_last = [w for w in workers if w.num > self._last_num]
        chosen = after_last[0] if after_last else workers[0]
        self._last_num = chosen.num
        return chosen.id


class LeastLoaded(Policy):
    """Dynamic self-scheduling with a small prefetch window: a worker holds at most PREFETCH
    jobs (one running, one waiting); the rest stay in the global queue until someone has room.
    So a fast worker comes back for more often and a slow one rarely, even in a burst."""
    name = "least_loaded"
    PREFETCH = 2
    prefetch = PREFETCH

    def pick(self, job: dict, workers: list) -> str | None:
        if not workers:
            return None
        return min(workers, key=lambda w: (w.outstanding, w.num)).id


class WorkStealing(RoundRobin):
    name = "work_stealing"
    MIN_VICTIM_QUEUE = 2

    def on_idle(self, thief, workers: list) -> tuple[str, int] | None:
        victims = [w for w in workers if w.id != thief.id and w.queued >= self.MIN_VICTIM_QUEUE]
        if not victims:
            return None
        victim = max(victims, key=lambda w: (w.queued, -w.num))
        return victim.id, math.ceil(victim.queued / 2)


POLICIES: dict[str, type[Policy]] = {cls.name: cls for cls in (RoundRobin, LeastLoaded, WorkStealing)}


def make_policy(name: str) -> Policy:
    return POLICIES[name]()
