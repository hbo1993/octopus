"""OIDC Authorization Code + PKCE (S256) client via Authlib.

state, nonce and the PKCE verifier live in a short-lived signed cookie (Starlette
SessionMiddleware, path /auth, 10 minutes) and are consumed on callback.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, cast

from authlib.integrations.starlette_client import OAuth, OAuthError  # pyright: ignore[reportMissingTypeStubs]
from starlette.requests import Request
from starlette.responses import RedirectResponse

from octopus.platform.config import Settings
from octopus.platform.errors import Unauthenticated

OIDC_STATE_COOKIE = "octopus_oidc"
OIDC_STATE_MAX_AGE = 600


@dataclass(frozen=True)
class OidcIdentity:
    issuer: str
    subject: str
    email: str
    display_name: str


class OidcClient:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        # The issuer the discovery URL names, e.g. https://login.microsoftonline.com/<tenant>/v2.0.
        self._issuer = settings.oidc_discovery_url.removesuffix("/.well-known/openid-configuration")
        oauth: Any = OAuth()
        oauth.register(
            name="octopus",
            client_id=settings.oidc_client_id,
            client_secret=settings.oidc_client_secret,
            server_metadata_url=settings.oidc_discovery_url,
            client_kwargs={"scope": "openid email profile", "code_challenge_method": "S256"},
        )
        self._client: Any = oauth.octopus

    @property
    def redirect_uri(self) -> str:
        return self._settings.app_base_url.rstrip("/") + "/auth/callback"

    async def authorize_redirect(self, request: Request) -> RedirectResponse:
        response = await self._client.authorize_redirect(request, self.redirect_uri)
        return cast(RedirectResponse, response)

    def _entra_upn(self, claims: dict[str, Any]) -> bool:
        """True when `upn` is a member's sign-in name from the configured Entra tenant."""
        upn = claims.get("upn")
        return (
            self._issuer.startswith("https://login.microsoftonline.com/")
            and str(claims["iss"]) == self._issuer
            and isinstance(upn, str)
            and "#EXT#" not in upn.upper()
            and "_EXT_@" not in upn.upper()
            and upn.count("@") == 1
            and "." in upn.split("@")[1]
        )

    async def complete(self, request: Request) -> OidcIdentity:
        try:
            token = cast(dict[str, Any], await self._client.authorize_access_token(request))
        except OAuthError as exc:  # pyright: ignore[reportUnknownVariableType]
            raise Unauthenticated("Sign-in failed") from exc
        claims = cast(dict[str, Any] | None, token.get("userinfo"))
        if not claims or not claims.get("sub") or not claims.get("iss"):
            raise Unauthenticated("Sign-in failed")
        subject = str(claims["sub"])
        email = claims.get("email")
        if email:
            # E-mail drives workspace-creator checks and add-member lookups, so only an address
            # the IdP has verified is accepted (strict boolean True, never a truthy string).
            # Microsoft Entra ID sends no email_verified; its optional xms_edov claim says the
            # address's domain is verified by the tenant that owns it (ADR-0024). It counts only
            # from the configured issuer, and never against an explicit email_verified false.
            verified = claims.get("email_verified")
            entra_verified = (
                claims.get("xms_edov") is True
                and verified is None
                and str(claims["iss"]) == self._issuer
            )
            if verified is not True and not entra_verified:
                raise Unauthenticated("Identity provider did not return a verified email address")
        elif self._entra_upn(claims):
            # Entra sends `email` only for accounts with a mailbox. The UPN's domain is always
            # one the tenant has verified, so it stands in for the address (ADR-0024).
            email = claims["upn"]
        elif self._settings.environment != "prod" and self._settings.oidc_dev_email_domain:
            # Dev/test only (mock IdP): derive a synthetic address from the typed username.
            email = f"{subject}@{self._settings.oidc_dev_email_domain}"
        if not email:
            raise Unauthenticated("Identity provider did not return an email address")
        email = str(email).strip().lower()
        display_name = str(claims.get("name") or email.split("@")[0])
        return OidcIdentity(
            issuer=str(claims["iss"]), subject=subject, email=email, display_name=display_name
        )
