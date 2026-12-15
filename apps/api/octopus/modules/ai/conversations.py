"""Private synthetic chat history, scoped to one member and workspace."""

from hashlib import sha256
from uuid import UUID

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.ai.schemas import ChatHistory, ChatIn, ChatOut, ChatTurn
from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, VersionConflict

_LIMIT = 50
_REPLY = TypeAdapter(ChatOut)
_MATCH = "workspace_id = :ws AND user_id = :uid"
_THREAD = f"SELECT generation FROM ai_chat_thread WHERE {_MATCH}"  # noqa: S608 - static scope
_CREATE = text("""
    INSERT INTO ai_chat_thread (workspace_id, user_id) VALUES (:ws, :uid) ON CONFLICT DO NOTHING
""")

_TURN = text("""
    SELECT digest, result FROM ai_chat_turn
    WHERE workspace_id = :ws AND user_id = :uid AND request_id = :id
""")
_RESET = text("""
    UPDATE ai_chat_thread SET generation = generation + 1
    WHERE workspace_id = :ws AND user_id = :uid RETURNING generation
""")


async def _scope(ctx: WorkspaceContext) -> dict[str, UUID]:
    if ctx.workspace_id is None or (await get_workspace(ctx)).data_flag != "synthetic":
        raise NotFound()
    return {"ws": ctx.workspace_id, "uid": ctx.user_id}


async def _generation(session: AsyncSession, params: dict[str, UUID], *, lock: bool = False) -> int:
    suffix = " FOR UPDATE" if lock else ""
    return (await session.execute(text(_THREAD + suffix), params)).scalar_one_or_none() or 0


def _check_generation(actual: int, expected: int | None) -> None:
    if actual != expected:
        raise VersionConflict("Your chat history changed. Try sending the message again.")


def _digest(body: ChatIn) -> str:
    return sha256(body.model_dump_json().encode()).hexdigest()


async def read_history(ctx: WorkspaceContext) -> ChatHistory:
    params = await _scope(ctx)
    async with workspace_session(params["ws"], ctx.user_id, stable_snapshot=True) as session:
        generation = await _generation(session, params)
        rows = (
            (
                await session.execute(
                    text(f"""
                    SELECT request_id AS id, message, result, selection_id AS selection
                    FROM ai_chat_turn WHERE {_MATCH} ORDER BY ordinal DESC LIMIT :limit
                """),  # noqa: S608 - static scope
                    {**params, "limit": _LIMIT},
                )
            )
            .mappings()
            .all()
        )
    turns: list[ChatTurn] = []
    for row in reversed(rows):
        try:
            turns.append(ChatTurn.model_validate(row))
        except ValidationError:
            continue  # A turn saved by a removed chat flow (timeline, clarification, notes).
    return ChatHistory(generation=generation, turns=turns)


async def remembered_turn(ctx: WorkspaceContext, body: ChatIn) -> ChatOut | None:
    params = await _scope(ctx)
    async with workspace_session(params["ws"], ctx.user_id, stable_snapshot=True) as session:
        _check_generation(await _generation(session, params), body.history_generation)
        row = (
            await session.execute(
                _TURN,
                {**params, "id": body.request_id},
            )
        ).one_or_none()
    if row is None:
        return None
    if row.digest != _digest(body):
        raise VersionConflict("This chat request ID was already used.")
    return _REPLY.validate_python(row.result)


async def remember_turn(ctx: WorkspaceContext, body: ChatIn, turn: ChatTurn) -> None:
    params = await _scope(ctx)
    async with workspace_session(params["ws"], ctx.user_id) as session:
        await session.execute(_CREATE, params)
        _check_generation(await _generation(session, params, lock=True), body.history_generation)
        prior = (await session.execute(_TURN, {**params, "id": body.request_id})).one_or_none()
        if prior is not None:
            if prior.digest != _digest(body):
                raise VersionConflict("This chat request ID was already used.")
            return
        await session.execute(
            text("""
                INSERT INTO ai_chat_turn (
                    workspace_id, user_id, request_id, digest, message, result, selection_id
                ) VALUES (:ws, :uid, :id, :digest, :message, CAST(:result AS jsonb), :selection)
            """),
            {
                **params,
                "id": turn.id,
                "digest": _digest(body),
                "message": turn.message,
                "result": turn.result.model_dump_json(),
                "selection": turn.selection,
            },
        )
        await session.execute(
            text(f"""
                DELETE FROM ai_chat_turn WHERE {_MATCH} AND request_id IN (
                    SELECT request_id FROM ai_chat_turn WHERE {_MATCH}
                    ORDER BY ordinal DESC OFFSET :limit
                )
            """),  # noqa: S608 - static scope
            {**params, "limit": _LIMIT},
        )


async def clear_history(ctx: WorkspaceContext) -> ChatHistory:
    params = await _scope(ctx)
    async with workspace_session(params["ws"], ctx.user_id) as session:
        await session.execute(_CREATE, params)
        generation = (await session.execute(_RESET, params)).scalar_one()
        await session.execute(text(f"DELETE FROM ai_chat_turn WHERE {_MATCH}"), params)  # noqa: S608
    return ChatHistory(generation=generation, turns=[])
