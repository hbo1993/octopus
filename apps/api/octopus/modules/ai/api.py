"""Octopus AI: one chat entry point, saved chat history and the replay recap."""

from asyncio import timeout
from datetime import date
from typing import cast

from fastapi import APIRouter, Request, Response
from sqlalchemy.exc import DBAPIError

from octopus.modules.ai.agent import history_messages, run_agent
from octopus.modules.ai.conversations import (
    clear_history,
    read_history,
    remember_turn,
    remembered_turn,
)
from octopus.modules.ai.provider import LLMProvider, ProviderUnavailable
from octopus.modules.ai.schemas import (
    AiStatus,
    ChatHistory,
    ChatIn,
    ChatMessage,
    ChatOut,
    ChatTimeline,
    ChatTurn,
    ProviderMode,
)
from octopus.modules.ai.service import AiUnavailable
from octopus.modules.ai.timeline import summarize_timeline_day
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, ValidationFailed

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/ai", tags=["ai"])
_TURN_SECONDS = 50
NOT_CONFIGURED = (
    "Octopus AI needs Claude to be configured. Set OCTOPUS_LLM=anthropic together with an "
    "Anthropic API key and model, then restart the API."
)


def _chat_provider_error(error: ProviderUnavailable) -> str:
    status_code = error.status_code
    if status_code is None:
        return "The model provider could not complete this chat message."
    if status_code in {401, 403}:
        return (
            f"Claude rejected the configured credentials or account access (HTTP {status_code}). "
            "Check the synthetic Anthropic account configuration."
        )
    if status_code == 404:
        return "Claude could not find the configured model (HTTP 404)."
    if status_code == 429:
        return "Claude is rate-limited or the account has reached its usage limit (HTTP 429)."
    if status_code >= 500:
        return f"Claude is temporarily unavailable (HTTP {status_code}). Try again later."
    return f"Claude rejected the request (HTTP {status_code}). Check the model configuration."


@router.get("/status")
async def ai_status(ctx: Member, request: Request) -> AiStatus:
    workspace = await get_workspace(ctx)
    provider = cast(ProviderMode, request.app.state.llm_mode)
    return AiStatus(provider=provider if workspace.data_flag == "synthetic" else "disabled")


@router.get("/timeline/recap")
async def timeline_recap(day: date, ctx: Member, response: Response) -> ChatTimeline:
    response.headers["Cache-Control"] = "no-store"
    return await summarize_timeline_day(ctx, day)


@router.get("/chat/history")
async def chat_history(ctx: Member, response: Response) -> ChatHistory:
    response.headers["Cache-Control"] = "no-store"
    return await read_history(ctx)


@router.delete("/chat/history", dependencies=[CsrfProtected])
async def reset_chat_history(ctx: Member, response: Response) -> ChatHistory:
    response.headers["Cache-Control"] = "no-store"
    return await clear_history(ctx)


@router.post("/chat", dependencies=[CsrfProtected])
async def chat(body: ChatIn, ctx: Member, request: Request, response: Response) -> ChatOut:
    message = body.request.strip()
    if not message:
        raise ValidationFailed("Enter a message.")
    response.headers["Cache-Control"] = "no-store"
    mode = request.app.state.llm_mode
    provider = cast(LLMProvider | None, request.app.state.llm_provider)
    if mode == "disabled" or provider is None:
        raise AiUnavailable()
    if (await get_workspace(ctx)).data_flag != "synthetic":
        raise ForbiddenAction("Claude chat is available in synthetic workspaces only.")
    remember = body.history_generation is not None
    if remember and (prior := await remembered_turn(ctx, body)) is not None:
        return prior
    if mode != "anthropic":
        return ChatMessage(message=NOT_CONFIGURED)

    history = history_messages((await read_history(ctx)).turns)
    try:
        async with timeout(_TURN_SECONDS):
            result = await run_agent(ctx, body, provider, history)
    except ProviderUnavailable as error:
        raise AiUnavailable(_chat_provider_error(error)) from None
    except TimeoutError:
        raise AiUnavailable("Claude took too long to answer. Try a narrower request.") from None
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) == "57014":
            raise AiUnavailable(
                "Octopus AI could not finish searching the graph in time."
            ) from None
        raise
    if remember:
        await remember_turn(
            ctx,
            body,
            ChatTurn(
                id=body.request_id, message=message, result=result, selection=body.selection_id
            ),
        )
    return result
