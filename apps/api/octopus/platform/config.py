"""Application settings (environment variables prefixed with OCTOPUS_)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

_REPO_ROOT = Path(__file__).resolve().parents[4]
_CREATOR_ADDRESS = re.compile(r"[^@\s*]+@[^@\s*]+\.[^@\s*]+")
_CREATOR_DOMAIN = re.compile(r"\*@[^@\s*]+\.[^@\s*]+")
_DEV_SESSION_SECRET = "local-dev-session-secret-change-me"  # noqa: S105 - dev-only marker value
_DEV_DB = "postgresql+asyncpg://{role}:{role}_local_dev@localhost:5432/{db}"


_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def _is_loopback_url(url: str) -> bool:
    try:
        host = urlsplit(url).hostname
    except ValueError:
        return False
    return host is not None and host.lower() in _LOOPBACK_HOSTS


class Settings(BaseSettings):
    """Defaults are local, synthetic-only development values (see .env.example)."""

    model_config = SettingsConfigDict(
        env_prefix="OCTOPUS_",
        env_file=(_REPO_ROOT / ".env", Path(".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    environment: Literal["dev", "test", "prod"] = "dev"
    llm: Literal["fake", "anthropic", "disabled"] = "fake"
    anthropic_api_key: SecretStr | None = None
    anthropic_model: str | None = None
    # Default group for the team's own people; every workspace gets it, members' own nodes join it.
    team_group_name: str = "Unit8"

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
    def _environment_guards(self) -> Settings:
        if self.environment != "prod":
            # Fail closed: dev/test defaults (wildcard creators, dev secret, insecure cookies,
            # synthetic e-mail fallback) are only acceptable on a loopback host. A deployment
            # that forgets OCTOPUS_ENVIRONMENT=prod refuses to start instead.
            for name in ("app_base_url", "web_base_url"):
                if not _is_loopback_url(getattr(self, name)):
                    raise ValueError(
                        f"OCTOPUS_{name.upper()} must point to localhost/127.0.0.1 unless "
                        "OCTOPUS_ENVIRONMENT=prod"
                    )
            return self
        if self.session_secret == _DEV_SESSION_SECRET or len(self.session_secret) < 32:
            raise ValueError("OCTOPUS_SESSION_SECRET must be set to a strong value in prod")
        if not self.cookie_secure:
            raise ValueError("OCTOPUS_COOKIE_SECURE must be true in prod")
        if self.oidc_dev_email_domain:
            raise ValueError("OCTOPUS_OIDC_DEV_EMAIL_DOMAIN must be empty in prod")
        for creator in self.workspace_creators:
            # Exact addresses, or a whole domain as *@example.com; never a bare * in prod.
            if not (_CREATOR_ADDRESS.fullmatch(creator) or _CREATOR_DOMAIN.fullmatch(creator)):
                raise ValueError(
                    "OCTOPUS_WORKSPACE_CREATORS must list e-mail addresses or *@domain entries "
                    "in prod (no bare *)"
                )
        return self

    def can_create_workspaces(self, email: str) -> bool:
        address = email.lower()
        for creator in (c.lower() for c in self.workspace_creators):
            if creator == "*" or creator == address:
                return True
            # *@example.com matches name@example.com only, not sub.example.com or xexample.com.
            if creator.startswith("*@") and address.endswith(creator[1:]):
                return True
        return False


_current: Settings | None = None


def configure_settings(settings: Settings) -> None:
    global _current
    _current = settings


def get_settings() -> Settings:
    global _current
    if _current is None:
        _current = Settings()
    return _current
