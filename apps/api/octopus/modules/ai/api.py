"""Authenticated graph chat, Q&A and proposals that require Change Set review."""

import re
from asyncio import timeout
from collections.abc import Sequence
from datetime import date, datetime
from typing import cast

from fastapi import APIRouter, Request, Response

from octopus.modules.ai.anthropic import ProviderUnavailable
from octopus.modules.ai.budget import PilotBudget
from octopus.modules.ai.conversations import (
    clear_history,
    read_history,
    remember_turn,
    remembered_turn,
)
from octopus.modules.ai.fake import FakeProvider
from octopus.modules.ai.followups import draft_follow_up
from octopus.modules.ai.project_kickoff import KickoffIn, KickoffOut, plan_project
from octopus.modules.ai.proposals import explicit_chat_change, stage_request
from octopus.modules.ai.provider import LLMProvider
from octopus.modules.ai.schemas import (
    AiStatus,
    AskIn,
    AskOut,
    ChatAnswer,
    ChatClarification,
    ChatDraft,
    ChatDraftExplanation,
    ChatHistory,
    ChatIn,
    ChatMessage,
    ChatOut,
    ChatTimeline,
    ChatTurn,
    DraftIn,
    ProposalReceipt,
    ProviderMode,
)
from octopus.modules.ai.service import AiUnavailable, answer_graph_conversation, answer_question
from octopus.modules.ai.timeline import summarize_timeline_day, timeline_answer
from octopus.modules.graph import queries
from octopus.modules.graph.queries import TraversalTimeout
from octopus.modules.identity.deps import CsrfProtected, CurrentSession
from octopus.modules.workspaces.api import Member
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.db import workspace_session
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/ai", tags=["ai"])
_QUESTION = re.compile(
    r"^(?:please\s+|and\s+)?(?:who|what|where|when|why|how|which|is|are|does|do|did|has|have|"
    r"can|could|would|should|tell me|show(?: me)?|describe|explain|summari[sz]e|find|list|"
    r"brief me on|give me an overview of|"
    r"qui|quoi|quel(?:le|les|s)?|où|quand|pourquoi|comment|est-ce que|montre|explique)\b",
    re.IGNORECASE,
)
_ORDINARY_CHAT = re.compile(
    r"^(?:hi(?: there)?|hello(?: there)?|hey(?: there)?|good (?:morning|afternoon|evening)|"
    r"thanks?(?: a lot)?|thank you(?: very much)?|bye|goodbye|how are you(?: doing)?)[.!?]*$",
    re.IGNORECASE,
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


@router.post("/project-kickoff", dependencies=[CsrfProtected])
async def project_kickoff(
    body: KickoffIn, ctx: Member, request: Request, response: Response
) -> KickoffOut:
    if request.app.state.llm_mode == "disabled":
        raise AiUnavailable()
    provider = request.app.state.llm_provider
    extractor = (
        provider if isinstance(provider, PilotBudget) and provider.project_extractor else None
    )
    response.headers["Cache-Control"] = "no-store"
    try:
        async with timeout(65):
            return await plan_project(ctx, body, extractor)
    except ProviderUnavailable:
        raise AiUnavailable(
            "Claude could not finish analyzing the brief. Try a smaller section."
        ) from None
    except (TimeoutError, TraversalTimeout):
        raise AiUnavailable("The project brief took too long. Try a smaller section.") from None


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
async def chat(
    body: ChatIn, ctx: Member, request: Request, response: Response, auth: CurrentSession
) -> ChatOut:
    message = body.request.strip()
    if not message:
        raise ValidationFailed("Enter a message.")
    response.headers["Cache-Control"] = "no-store"
    remember = body.history_generation is not None
    if remember and (prior := await remembered_turn(ctx, body)) is not None:
        return prior

    try:
        result, capture = await _respond(
            body, ctx, request, response, message, auth.previous_login_at
        )
    except ProviderUnavailable as error:
        raise AiUnavailable(_chat_provider_error(error)) from None
    except TimeoutError:
        raise AiUnavailable("Claude took too long to answer. Try a narrower question.") from None
    if remember:
        # Raw notes and quoted excerpts stay in the review workflow.
        saved = result
        if isinstance(result, ChatDraftExplanation) and result.passages:
            saved = result.model_copy(
                update={
                    "passages": [],
                    "message": result.message
                    + " See the original Change Set for the source passages.",
                }
            )
        elif capture and isinstance(result, ChatClarification):
            saved = ChatClarification(
                message="The notes needed clarification before a draft could be created."
            )
        await remember_turn(
            ctx,
            body,
            ChatTurn(
                id=body.request_id,
                message="Meeting notes" if capture else message,
                result=saved,
                selection=body.selection_id,
            ),
        )
    return result


async def _respond(
    body: ChatIn,
    ctx: Member,
    request: Request,
    response: Response,
    message: str,
    previous_login: datetime | None,
) -> tuple[ChatOut, bool]:
    command = explicit_chat_change(message)
    single_statement = not re.search(r"[\r\n]|[.!?]\s+\S", message)
    use_claude = body.allow_chat_to_claude and request.app.state.llm_mode == "anthropic"
    if body.internal_only:
        use_claude = False
    focus = None
    if command is None and use_claude:
        if (await get_workspace(ctx)).data_flag != "synthetic":
            raise ForbiddenAction("Claude chat is available in synthetic workspaces only.")
        if body.focus_node_id is not None:
            focus = await queries.get_node(ctx, body.focus_node_id, stable_snapshot=True)
            if focus.lifecycle != "active":
                raise NotFound()
            if focus.claim.effective_distribution == "internal_only" or body.internal_only:
                use_claude = False
    if (
        command is None
        and single_statement
        and request.app.state.llm_mode != "disabled"
        and (timeline := await timeline_answer(ctx, message, previous_login, body.timeline_before))
    ):
        return timeline, False
    if (
        command is None
        and single_statement
        and request.app.state.llm_mode != "disabled"
        and (follow_up := await draft_follow_up(ctx, message, body.draft_context))
    ):
        response.headers["Cache-Control"] = "no-store"
        return follow_up, False
    is_question = bool(_QUESTION.match(message) or message.endswith("?"))
    ordinary_chat = bool(_ORDINARY_CHAT.fullmatch(message))
    capture_note = body.allow_model_capture and not is_question and not ordinary_chat
    if command is None and use_claude and not capture_note:
        if len(message) > 1000:
            raise ValidationFailed("Chat with Claude supports messages up to 1,000 characters.")
        provider = cast(LLMProvider, request.app.state.llm_provider)
        history = await _claude_history(ctx, (await read_history(ctx)).turns)
        async with timeout(50):
            result = await answer_graph_conversation(
                ctx,
                message,
                provider,
                focus_node_id=body.focus_node_id,
                history=history,
                allow_chat_response=ordinary_chat,
            )
        return result if isinstance(result, ChatMessage) else ChatAnswer(answer=result), False
    if command is None and single_statement and is_question:
        if len(message) > 1000:
            raise ValidationFailed("Ask a question of up to 1,000 characters.")
        mode = cast(ProviderMode, request.app.state.llm_mode)
        provider = cast(LLMProvider | None, request.app.state.llm_provider)
        if provider is None or mode == "disabled":
            raise AiUnavailable()
        if not use_claude:
            provider = FakeProvider()
            privacy_local = body.internal_only or (
                focus is not None and focus.claim.effective_distribution == "internal_only"
            )
            mode = (
                "local"
                if request.app.state.llm_mode == "anthropic"
                and body.allow_chat_to_claude
                and privacy_local
                else "fake"
            )
        return ChatAnswer(
            answer=await answer_question(
                ctx,
                AskIn(
                    question=message,
                    focus_node_id=body.focus_node_id,
                    internal_only=body.internal_only,
                ),
                provider,
                mode,
                use_model_interpretation=use_claude,
            )
        ), False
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
            ), True
        if command is not None or error.extra.get("code") != "unsupported_request":
            raise
        response.headers["Cache-Control"] = "no-store"
        return ChatClarification(
            message="I couldn't identify a question or a change in that message. Ask a question "
            "about the graph, or name the entities and describe the new role or relationship."
        ), True
    return ChatDraft(draft=receipt), command is None


async def _claude_history(ctx: Member, turns: Sequence[ChatTurn]) -> list[dict[str, str]]:
    if ctx.workspace_id is None:
        raise NotFound()

    eligible: list[tuple[str, str]] = []
    async with workspace_session(ctx.workspace_id, ctx.user_id, stable_snapshot=True) as session:
        for turn in reversed(turns):
            if len(eligible) >= 4:
                break
            result = turn.result
            if (
                not isinstance(result, ChatAnswer)
                or result.answer.provider != "anthropic"
                or result.answer.distribution != "standard"
                or not result.answer.findings
                or any(not finding.citations for finding in result.answer.findings)
            ):
                continue

            current_and_standard = True
            for finding in result.answer.findings:
                for citation in finding.citations:
                    try:
                        source = (
                            await queries.fetch_node(session, ctx.workspace_id, citation.id)
                            if citation.kind == "node"
                            else await queries.fetch_relationship(
                                session, ctx.workspace_id, citation.id
                            )
                        )
                    except NotFound:
                        current_and_standard = False
                        break
                    if (
                        source.lifecycle != "active"
                        or source.claim.effective_distribution != "standard"
                    ):
                        current_and_standard = False
                        break
                if not current_and_standard:
                    break
            if not current_and_standard:
                continue

            assistant = " ".join(
                [
                    result.answer.summary,
                    *(finding.statement for finding in result.answer.findings),
                ]
            ).strip()
            eligible.append((turn.message[:1000], assistant[:1200]))
    return [
        message
        for user, assistant in reversed(eligible)
        for message in (
            {"role": "user", "content": user},
            {"role": "assistant", "content": assistant},
        )
    ]
