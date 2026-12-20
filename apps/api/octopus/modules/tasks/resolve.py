"""``graph.resolve_task``: answer an actionable task (manual only, never an Octopilot tool).

- ``done``: any kind. A ``missing_fields`` task is refused (422 ``fields_still_missing``, with
  the property labels) while a listed property of its record is still unknown. A
  ``confirm_event`` task is only marked done: the event is not confirmed.
- ``different``: ``same_records`` only; the records stay apart and the task is done.
- ``same``: ``same_records`` only; the file's record (``related_node_id``) is merged into the
  other record through ``graph.merge_nodes`` (its own audit event) in the same transaction,
  then the task is done.
"""

from __future__ import annotations

from typing import Annotated, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext, dispatch_nested
from octopus.modules.graph.merge import MergeNodes, cannot_merge, handle_merge_nodes
from octopus.modules.tasks.service import fetch_task
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict

type Version = Annotated[int, Field(ge=1)]


class TaskResolveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answer: Literal["done", "different", "same"]
    related_version: Version | None = Field(
        default=None,
        description="Required for same: the related record's reviewed version (409 if changed).",
    )
    other_version: Version | None = Field(
        default=None,
        description="Required for same: the other record's reviewed version (409 if changed).",
    )


class ResolveTask(Command):
    name: ClassVar[str] = "graph.resolve_task"
    task_id: UUID
    expected_version: int
    body: TaskResolveIn


def _not_for_kind() -> ValidationFailed:
    return ValidationFailed("This answer does not apply to this task.", code="answer_not_allowed")


async def _still_missing(
    session: AsyncSession, ws: UUID, node_id: UUID | None, keys: list[str]
) -> list[str]:
    """Labels of the listed properties the record still has no answer for (deprecated ones and
    a deleted record do not hold the task open)."""
    if node_id is None or not keys:
        return []
    rows = await session.execute(
        text("""
        SELECT pd.label FROM node n
        JOIN property_def pd ON pd.workspace_id = n.workspace_id
            AND pd.node_type_id = n.node_type_id
        WHERE n.workspace_id = :ws AND n.id = :n AND pd.key = ANY(:keys)
          AND pd.deprecated_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM property_value pv
                          WHERE pv.workspace_id = n.workspace_id AND pv.node_id = n.id
                            AND pv.property_def_id = pd.id AND pv.lifecycle = 'active')
        ORDER BY pd.display_order NULLS LAST, pd.key
    """),
        {"ws": ws, "n": node_id, "keys": keys},
    )
    return [str(label) for label in rows.scalars()]


async def handle_resolve_task(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ResolveTask
) -> CommandResult:
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    locked = (
        await session.execute(
            text("SELECT version FROM task WHERE workspace_id = :ws AND id = :id FOR UPDATE"),
            {"ws": ws, "id": cmd.task_id},
        )
    ).scalar_one_or_none()
    if locked is None:
        raise NotFound()
    if locked != cmd.expected_version:
        raise VersionConflict("This task changed. Reload before answering.")
    task = await fetch_task(session, ws, cmd.task_id)
    if task.status in ("done", "archived"):
        raise ValidationFailed("This task is already closed.", code="task_closed")
    answer = cmd.body.answer
    target_ids = [task.id]
    if answer != "done" and task.kind != "same_records":
        raise _not_for_kind()
    if answer == "done" and task.kind == "missing_fields":
        labels = await _still_missing(session, ws, task.related_node_id, task.missing_keys)
        if labels:
            raise ValidationFailed(
                f"Fill in {', '.join(labels)} first.", code="fields_still_missing", labels=labels
            )
    if answer == "same":
        if task.related_node_id is None or task.other_node_id is None:
            raise cannot_merge("One of the records no longer exists.")
        if cmd.body.related_version is None or cmd.body.other_version is None:
            # The merge must run on exactly the records the person compared.
            raise ValidationFailed(
                "Review both records before merging them.", code="versions_required"
            )
        await dispatch_nested(
            session,
            ctx,
            MergeNodes(
                duplicate_id=task.related_node_id,
                kept_id=task.other_node_id,
                duplicate_version=cmd.body.related_version,
                kept_version=cmd.body.other_version,
            ),
            handle_merge_nodes,
        )
    await session.execute(
        text(
            "UPDATE task SET status = 'done', version = version + 1 "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"ws": ws, "id": task.id},
    )
    return CommandResult(
        value=await fetch_task(session, ws, task.id),
        target_ids=target_ids,
        field_keys=["status"],
    )
