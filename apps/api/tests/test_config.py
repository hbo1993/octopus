"""Fail-closed configuration guards (security review M3). Synthetic values only."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from octopus.platform.config import Settings

STRONG_SECRET = "synthetic-test-secret-" + "x" * 32

PROD_OK: dict[str, Any] = {
    "environment": "prod",
    "app_base_url": "https://octopus.example.test",
    "web_base_url": "https://octopus.example.test",
    "session_secret": STRONG_SECRET,
    "cookie_secure": True,
    "oidc_dev_email_domain": "",
    "workspace_creators": "lead@synthetic.test",
}


def test_valid_prod_settings_are_accepted() -> None:
    s = Settings(**PROD_OK)
    assert s.workspace_creators == ["lead@synthetic.test"]


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"workspace_creators": "*"}, "WORKSPACE_CREATORS"),
        ({"workspace_creators": "lead@synthetic.test,*"}, "WORKSPACE_CREATORS"),
        ({"workspace_creators": "*@*"}, "WORKSPACE_CREATORS"),
        ({"workspace_creators": "*@com"}, "WORKSPACE_CREATORS"),
        ({"workspace_creators": "*unit8.co"}, "WORKSPACE_CREATORS"),
        ({"session_secret": "local-dev-session-secret-change-me"}, "SESSION_SECRET"),
        ({"session_secret": "short"}, "SESSION_SECRET"),
        ({"cookie_secure": False}, "COOKIE_SECURE"),
        ({"oidc_dev_email_domain": "synthetic.test"}, "DEV_EMAIL_DOMAIN"),
    ],
)
def test_prod_guards_reject_dev_values(override: dict[str, Any], message: str) -> None:
    with pytest.raises(ValidationError, match=message):
        Settings(**{**PROD_OK, **override})


@pytest.mark.parametrize("environment", ["dev", "test"])
@pytest.mark.parametrize("field", ["app_base_url", "web_base_url"])
def test_non_prod_environment_refuses_non_local_urls(environment: str, field: str) -> None:
    """If OCTOPUS_ENVIRONMENT is forgotten on a real host, start-up fails instead of running
    with dev defaults (wildcard creators, dev secret, insecure cookies)."""
    kwargs: dict[str, Any] = {"environment": environment, field: "https://octopus.example.test"}
    with pytest.raises(ValidationError, match="localhost"):
        Settings(**kwargs)


@pytest.mark.parametrize(
    "url",
    ["http://localhost:5173", "http://127.0.0.1:8000", "http://[::1]:5173", "http://localhost"],
)
def test_non_prod_environment_accepts_local_urls(url: str) -> None:
    s = Settings(environment="dev", app_base_url=url, web_base_url=url)
    assert s.app_base_url == url


def test_non_prod_rejects_lookalike_local_hosts() -> None:
    for url in ("http://localhost.example.test", "http://127.0.0.1.example.test"):
        with pytest.raises(ValidationError, match="localhost"):
            Settings(environment="dev", app_base_url=url)


def test_a_whole_domain_can_create_workspaces() -> None:
    s = Settings(**{**PROD_OK, "workspace_creators": "*@unit8.co, guest@partner.example"})
    assert s.workspace_creators == ["*@unit8.co", "guest@partner.example"]
    assert s.can_create_workspaces("Anna.Lee@Unit8.co")
    assert s.can_create_workspaces("guest@partner.example")
    for other in ("anna@sub.unit8.co", "anna@notunit8.co", "anna@unit8.co.evil.example"):
        assert not s.can_create_workspaces(other)
