"""Application factory."""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from starlette.middleware.sessions import SessionMiddleware

from octopus.modules.ai.api import router as ai_router
from octopus.modules.ai.budget import PilotBudget
from octopus.modules.ai.fake import FakeProvider
from octopus.modules.bootstrap.api import router as bootstrap_router
from octopus.modules.changesets.api import router as change_sets_router
from octopus.modules.client.api import router as client_router
from octopus.modules.graph.api import router as graph_router
from octopus.modules.identity.api import auth_router, me_router
from octopus.modules.identity.oidc import OIDC_STATE_COOKIE, OIDC_STATE_MAX_AGE, OidcClient
from octopus.modules.notes.api import router as notes_router
from octopus.modules.ontology.api import router as ontology_router
from octopus.modules.tasks.api import router as tasks_router
from octopus.modules.workspaces.api import router as workspaces_router
from octopus.modules.workspaces.demo import router as demo_router
from octopus.platform import db
from octopus.platform.access_log import install_access_log_filter
from octopus.platform.body_limit import BodySizeLimitMiddleware
from octopus.platform.config import Settings, configure_settings, get_settings
from octopus.platform.errors import install_error_handlers


@asynccontextmanager
async def _lifespan(_: FastAPI) -> AsyncGenerator[None]:
    yield
    await db.dispose()


def create_app(settings: Settings | None = None) -> FastAPI:
    if settings is not None:
        configure_settings(settings)
    settings = get_settings()

    app = FastAPI(title="Octopus API", version="0.1.0", lifespan=_lifespan)
    app.state.oidc = OidcClient(settings)
    app.state.llm_provider = None
    app.state.llm_mode = "disabled"
    if settings.environment != "prod" and settings.llm == "fake":
        app.state.llm_provider = FakeProvider()
        app.state.llm_mode = "fake"
    elif (
        settings.environment != "test"
        and settings.llm == "anthropic"
        and settings.anthropic_api_key
        and settings.anthropic_model
    ):
        from octopus.modules.ai.anthropic import AnthropicProvider

        anthropic = AnthropicProvider(settings.anthropic_api_key, settings.anthropic_model)
        app.state.llm_provider = PilotBudget(anthropic, bootstrap_extractor=anthropic)
        app.state.llm_mode = "anthropic"
    install_error_handlers(app)
    install_access_log_filter()

    # Short-lived signed cookie for OIDC state/nonce/PKCE verifier only (scoped to /auth).
    app.add_middleware(
        SessionMiddleware,
        secret_key=settings.session_secret,
        session_cookie=OIDC_STATE_COOKIE,
        max_age=OIDC_STATE_MAX_AGE,
        path="/auth",
        same_site="lax",
        https_only=settings.cookie_secure,
    )

    app.add_middleware(BodySizeLimitMiddleware)

    @app.middleware("http")
    async def request_id(  # pyright: ignore[reportUnusedFunction]
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # Server-generated only; never trusted from the client.
        request.state.request_id = uuid.uuid4().hex
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        return response

    @app.get("/api/v1/health", tags=["platform"])
    async def health() -> dict[str, str]:  # pyright: ignore[reportUnusedFunction]
        return {"status": "ok"}

    app.include_router(auth_router)
    app.include_router(me_router)
    app.include_router(workspaces_router)
    app.include_router(demo_router)
    app.include_router(ontology_router)
    app.include_router(graph_router)
    app.include_router(change_sets_router)
    app.include_router(tasks_router)
    app.include_router(notes_router)
    app.include_router(client_router)
    app.include_router(ai_router)
    app.include_router(bootstrap_router)
    return app
