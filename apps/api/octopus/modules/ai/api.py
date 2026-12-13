"""Authenticated graph chat, Q&A and proposals that require Change Set review."""

import re
from asyncio import timeout
from typing import cast

from fastapi import APIRouter, Request, Response

from octopus.modules.ai.anthropic import ProviderUnavailable
from octopus.modules.ai.followups import draft_follow_up
from octopus.modules.ai.proposals import explicit_chat_change, stage_request
from octopus.modules.ai.provider import LLMProvider
from octopus.modules.ai.schemas import (
    AiStatus,
    AskIn,
    AskOut,
    ChatAnswer,
    ChatClarification,
    ChatDraft,
    ChatIn,
    ChatOut,
    DraftIn,
    ProposalReceipt,
    ProviderMode,
)
from octopus.modules.ai.service import AiUnavailable, answer_question
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ValidationFailed

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/ai", tags=["ai"])
_QUESTION = re.compile(
    r"^(?:please\s+|and\s+)?(?:who|what|where|when|why|how|which|is|are|does|do|did|has|have|"
    r"can|could|would|should|tell me|show me|describe|explain|summari[sz]e|find|"
    r"qui|quoi|quel(?:le|les|s)?|où|quand|pourquoi|comment|est-ce que|montre|explique)\b",
    re.IGNORECASE,
)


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
    mode = request.app.state.llm_mode
    if mode == "disabled":
        raise AiUnavailable()
    model_capture = (
        capture and body.allow_model_capture and not body.internal_only and mode == "anthropic"
    )
    provider = cast(LLMProvider | None, request.app.state.llm_provider) if model_capture else None
    try:
        async with timeout(20 if provider else 8):
            result = await stage_request(ctx, body, capture=capture, note_provider=provider)
    except ProviderUnavailable:
        raise AiUnavailable("Claude could not complete the note extraction.") from None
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


@router.post("/chat", dependencies=[CsrfProtected])
async def chat(body: ChatIn, ctx: Member, request: Request, response: Response) -> ChatOut:
    message = body.request.strip()
    if not message:
        raise ValidationFailed("Enter a message.")
    command = explicit_chat_change(message)
    single_statement = not re.search(r"[\r\n]|[.!?]\s+\S", message)
    if (
        command is None
        and single_statement
        and request.app.state.llm_mode != "disabled"
        and (follow_up := await draft_follow_up(ctx, message, body.draft_context))
    ):
        response.headers["Cache-Control"] = "no-store"
        return follow_up
    if command is None and single_statement and (_QUESTION.match(message) or message.endswith("?")):
        if len(message) > 1000:
            raise ValidationFailed("Ask a question of up to 1,000 characters.")
        return ChatAnswer(
            answer=await ask(
                AskIn(
                    question=message,
                    focus_node_id=body.focus_node_id,
                    internal_only=body.internal_only,
                ),
                ctx,
                request,
                response,
            )
        )
    # Note capture has a dedicated provider contract and never routes into graph Q&A.
    try:
        receipt = await _draft(
            DraftIn(
                request=command or body.request,
                request_id=body.request_id,
                internal_only=body.internal_only,
                allow_model_capture=body.allow_model_capture,
            ),
            ctx,
            request,
            response,
            capture=command is None,
        )
    except ValidationFailed as error:
        if command is None and error.extra.get("code") == "capture_conflict":
            response.headers["Cache-Control"] = "no-store"
            return ChatClarification(
                message=error.detail or "Confirm the conflicting note details."
            )
        if command is not None or error.extra.get("code") != "unsupported_request":
            raise
        response.headers["Cache-Control"] = "no-store"
        return ChatClarification(
            message="I couldn't identify a question or a change in that message. Ask a question "
            "about the graph, or name the entities and describe the new role or relationship."
        )
    return ChatDraft(draft=receipt)
