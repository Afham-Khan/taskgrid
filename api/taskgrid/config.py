"""Settings read from api/.env (database connection, CORS origins)."""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

API_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=API_DIR / ".env", extra="ignore")

    db_host: str = "127.0.0.1"
    db_port: int = 5438
    db_name: str = "taskgrid"
    db_test_name: str = "taskgrid_test"
    db_user: str = "taskgrid"
    db_password: str = ""

    # TASKGRID_TEST_DB=1 points the app (and Alembic) at the test database.
    taskgrid_test_db: bool = False

    cors_origins: list[str] = ["http://localhost:5190", "http://127.0.0.1:5190"]

    @property
    def database_name(self) -> str:
        return self.db_test_name if self.taskgrid_test_db else self.db_name

    @property
    def database_url(self) -> URL:
        return URL.create(
            "postgresql+psycopg",
            username=self.db_user,
            password=self.db_password,
            host=self.db_host,
            port=self.db_port,
            database=self.database_name,
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
