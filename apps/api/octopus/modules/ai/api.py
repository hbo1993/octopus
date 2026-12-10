"""Authenticated Q&A and proposals that require Change Set review."""

from asyncio import timeout
from typing import cast

from fastapi import APIRouter, Request, Response

from octopus.modules.ai.anthropic import ProviderUnavailable
from octopus.modules.ai.proposals import stage_request
from octopus.modules.ai.provider import LLMProvider
from octopus.modules.ai.schemas import (
    AiStatus,
    AskIn,
    AskOut,
    DraftIn,
    ProposalReceipt,
    ProviderMode,
)
from octopus.modules.ai.service import AiUnavailable, answer_question
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member
from octopus.modules.workspaces.queries import get_workspace

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/ai", tags=["ai"])


@router.get("/status")
async def ai_status(ctx: Member, request: Request) -> AiStatus:
    workspace = await get_workspace(ctx)
    provider = cast(ProviderMode, request.app.state.llm_mode)
    return AiStatus(provider=provider if workspace.data_flag == "synthetic" else "disabled")


@router.post("/ask", dependencies=[CsrfProtected])
async def ask(body: AskIn, ctx: Member, request: Request, response: Response) -> AskOut:
    provider = cast(LLMProvider | None, request.app.state.llm_provider)
    mode = cast(ProviderMode, request.app.state.llm_mode)
    if provider is None or mode == "disabled":
        raise AiUnavailable()
    try:
        result = await answer_question(ctx, body, provider, mode)
    except ProviderUnavailable:
        raise AiUnavailable("The model provider could not complete this question.") from None
    response.headers["Cache-Control"] = "no-store"
    return result


async def _draft(
    body: DraftIn,
    ctx: Member,
    request: Request,
    response: Response,
    *,
    capture: bool,
) -> ProposalReceipt:
    if request.app.state.llm_mode == "disabled":
        raise AiUnavailable()
    try:
        async with timeout(8):
            result = await stage_request(ctx, body, capture=capture)
    except TimeoutError:
        raise AiUnavailable(
            "Octopus AI could not finish preparing this proposal in time."
        ) from None
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post("/propose", dependencies=[CsrfProtected])
async def propose(
    body: DraftIn, ctx: Member, request: Request, response: Response
) -> ProposalReceipt:
    return await _draft(body, ctx, request, response, capture=False)


@router.post("/capture", dependencies=[CsrfProtected])
async def capture(
    body: DraftIn, ctx: Member, request: Request, response: Response
) -> ProposalReceipt:
    return await _draft(body, ctx, request, response, capture=True)
