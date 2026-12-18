"""OIDC claim handling (security review M4): email_verified and the dev-only fallback."""

from __future__ import annotations

from typing import Any

import pytest

from octopus.modules.identity.oidc import OidcClient
from octopus.platform.config import Settings
from octopus.platform.errors import Unauthenticated
from tests.test_config import PROD_OK

ISSUER = "http://localhost:8080/default"


class _FakeAuthlibClient:
    def __init__(self, userinfo: dict[str, Any]) -> None:
        self._userinfo = userinfo

    async def authorize_access_token(self, _request: object) -> dict[str, Any]:
        return {"userinfo": self._userinfo}


async def _complete(settings: Settings, userinfo: dict[str, Any]) -> str:
    client = OidcClient(settings)
    client._client = _FakeAuthlibClient(userinfo)  # pyright: ignore[reportPrivateUsage]
    identity = await client.complete(None)  # pyright: ignore[reportArgumentType]
    return identity.email


def _prod() -> Settings:
    return Settings(**PROD_OK)


def _dev() -> Settings:
    return Settings(environment="dev", oidc_dev_email_domain="synthetic.test")


async def test_prod_requires_email_verified_true() -> None:
    base = {"iss": ISSUER, "sub": "carol", "email": "carol@synthetic.test"}
    for extra in ({}, {"email_verified": False}, {"email_verified": "true"}, {"email_verified": 1}):
        with pytest.raises(Unauthenticated):
            await _complete(_prod(), {**base, **extra})
    assert await _complete(_prod(), {**base, "email_verified": True}) == "carol@synthetic.test"


async def test_prod_rejects_missing_email() -> None:
    with pytest.raises(Unauthenticated):
        await _complete(_prod(), {"iss": ISSUER, "sub": "carol"})


async def test_dev_rejects_unverified_idp_email_but_allows_synthetic_fallback() -> None:
    with pytest.raises(Unauthenticated):
        await _complete(
            _dev(),
            {"iss": ISSUER, "sub": "carol", "email": "ceo@synthetic.test", "email_verified": False},
        )
    with pytest.raises(Unauthenticated):
        await _complete(_dev(), {"iss": ISSUER, "sub": "carol", "email": "ceo@synthetic.test"})
    # The existing mock-IdP fallback: no email claim -> <sub>@<dev domain>.
    assert await _complete(_dev(), {"iss": ISSUER, "sub": "carol"}) == "carol@synthetic.test"
    assert (
        await _complete(
            _dev(),
            {"iss": ISSUER, "sub": "dave", "email": "Dave@Synthetic.test", "email_verified": True},
        )
        == "dave@synthetic.test"
    )


async def test_prod_accepts_an_entra_verified_domain_instead_of_email_verified() -> None:
    base = {"iss": ISSUER, "sub": "erin", "email": "Erin@Example.com"}
    for extra in ({"xms_edov": False}, {"xms_edov": "true"}, {"xms_edov": 1}):
        with pytest.raises(Unauthenticated):
            await _complete(_prod(), {**base, **extra})
    assert await _complete(_prod(), {**base, "xms_edov": True}) == "erin@example.com"
    # Only from the configured issuer, and never against an explicit email_verified false.
    with pytest.raises(Unauthenticated):
        await _complete(_prod(), {**base, "iss": "https://other.example", "xms_edov": True})
    with pytest.raises(Unauthenticated):
        await _complete(_prod(), {**base, "xms_edov": True, "email_verified": False})


ENTRA = "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0"


def _entra() -> Settings:
    return Settings(
        **{**PROD_OK, "oidc_discovery_url": ENTRA + "/.well-known/openid-configuration"}
    )


async def test_entra_falls_back_to_the_upn_when_the_account_has_no_mailbox() -> None:
    # Entra sends `email` only for accounts with a mailbox; the UPN's domain is always one the
    # tenant has verified, so it stands in for the address, but only from the configured tenant.
    base = {"iss": ENTRA, "sub": "hani", "upn": "Hani@Unit8.example"}
    assert await _complete(_entra(), base) == "hani@unit8.example"
    for bad in (
        {**base, "iss": "https://login.microsoftonline.com/other-tenant/v2.0"},
        {**base, "upn": "guest_partner.example#EXT#@tenant.onmicrosoft.com"},
        {**base, "upn": "guest_partner.example_EXT_@tenant.onmicrosoft.com"},
        {**base, "upn": "not-an-address"},
        {**base, "upn": "a@b@unit8.example"},
        {**base, "upn": True},
    ):
        with pytest.raises(Unauthenticated):
            await _complete(_entra(), bad)
    # A non-Microsoft issuer never gets the UPN fallback, even when it is the configured one.
    with pytest.raises(Unauthenticated):
        await _complete(_prod(), {"iss": ISSUER, "sub": "x", "upn": "x@unit8.example"})
