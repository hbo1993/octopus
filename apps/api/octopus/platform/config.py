"""Application settings (environment variables prefixed with OCTOPUS_)."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

_REPO_ROOT = Path(__file__).resolve().parents[4]
_DEV_SESSION_SECRET = "local-dev-session-secret-change-me"  # noqa: S105 - dev-only marker value
_DEV_DB = "postgresql+asyncpg://{role}:{role}_local_dev@localhost:5432/{db}"


class Settings(BaseSettings):
    """Defaults are local, synthetic-only development values (see .env.example)."""

    model_config = SettingsConfigDict(
        env_prefix="OCTOPUS_",
        env_file=(_REPO_ROOT / ".env", Path(".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    environment: Literal["dev", "test", "prod"] = "dev"

    database_url_app: str = _DEV_DB.format(role="octopus_app", db="octopus")
    database_url_migrator: str = _DEV_DB.format(role="octopus_migrator", db="octopus")
    test_database_url_app: str = _DEV_DB.format(role="octopus_app", db="octopus_test")
    test_database_url_migrator: str = _DEV_DB.format(role="octopus_migrator", db="octopus_test")

    oidc_discovery_url: str = "http://localhost:8080/default/.well-known/openid-configuration"
    oidc_client_id: str = "octopus-local"
    oidc_client_secret: str = "local-dev-not-a-secret"  # noqa: S105 - mock IdP only
    oidc_dev_email_domain: str = "synthetic.test"

    app_base_url: str = "http://localhost:5173"
    web_base_url: str = "http://localhost:5173"

    session_secret: str = _DEV_SESSION_SECRET
    cookie_secure: bool = False
    session_idle_hours: int = 8
    session_absolute_days: int = 7

    workspace_creators: Annotated[list[str], NoDecode] = ["*"]

    @field_validator("workspace_creators", mode="before")
    @classmethod
    def _split_creators(cls, value: object) -> object:
        if isinstance(value, str):
            return [item.strip().lower() for item in value.split(",") if item.strip()]
        return value

    @model_validator(mode="after")
    def _prod_guards(self) -> Settings:
        if self.environment == "prod":
            if self.session_secret == _DEV_SESSION_SECRET or len(self.session_secret) < 32:
                raise ValueError("OCTOPUS_SESSION_SECRET must be set to a strong value in prod")
            if not self.cookie_secure:
                raise ValueError("OCTOPUS_COOKIE_SECURE must be true in prod")
            if self.oidc_dev_email_domain:
                raise ValueError("OCTOPUS_OIDC_DEV_EMAIL_DOMAIN must be empty in prod")
        return self

    def can_create_workspaces(self, email: str) -> bool:
        creators = [c.lower() for c in self.workspace_creators]
        return "*" in creators or email.lower() in creators


_current: Settings | None = None


def configure_settings(settings: Settings) -> None:
    global _current
    _current = settings


def get_settings() -> Settings:
    global _current
    if _current is None:
        _current = Settings()
    return _current
