"""Shared dependencies: DB connection, the engine manager, pagination, id parsing."""

from collections.abc import Iterator
from dataclasses import dataclass
from uuid import UUID

from fastapi import Query, Request
from sqlalchemy import Connection

from taskgrid.api.errors import ApiError, not_found
from taskgrid.api.manager import EngineManager
from taskgrid.db import get_engine

PER_PAGE_CHOICES = (10, 25, 50, 100)


def get_conn() -> Iterator[Connection]:
    with get_engine().begin() as conn:
        yield conn


def get_manager(request: Request) -> EngineManager:
    return request.app.state.manager


@dataclass
class Page:
    page: int
    per_page: int

    def meta(self, total: int) -> dict:
        return {"page": self.page, "per_page": self.per_page, "total": total}


def pagination(page: int = Query(1, ge=1, le=100_000), per_page: int = Query(25)) -> Page:
    if per_page not in PER_PAGE_CHOICES:
        raise ApiError(422, "validation_error", "Some fields are invalid.",
                       {"fields": {"per_page": "Must be one of 10, 25, 50, 100."}})
    return Page(page, per_page)


def parse_id(value: str, what: str) -> UUID:
    try:
        return UUID(value)
    except ValueError:
        raise not_found(what) from None
