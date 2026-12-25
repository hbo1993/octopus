"""Tasks share workspace authorization and link to existing graph entities."""

from datetime import date, timedelta
from typing import Annotated, Any, ClassVar, Literal
from uuid import UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.queries import fetch_node
from octopus.modules.graph.schemas import DisplayName, RelationshipTypeKeyStr
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl

type TaskStatus = Literal["open", "in_progress", "done", "archived"]
type TaskKind = Literal[
    "general", "confirm_event", "same_records", "missing_fields", "add_dated", "pick_self_node"
]
# Kinds a creator may set; confirm_event belongs to the event commands only.
type CreatedTaskKind = Literal["general", "same_records", "missing_fields", "add_dated"]
type PropertyKey = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,62}$")]
MAX_MISSING_KEYS = 50
MAX_DRAFT_LINKS = 50
type TaskTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200), NoControl
]


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: TaskTitle
    status: TaskStatus = "open"
    due_on: date | None = None
    assignee_id: UUID | None = None
    related_node_id: UUID | None = None


class TaskUpdateIn(TaskInput):
    expected_version: Annotated[int, Field(ge=1)]


class TaskDraftLink(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node_id: UUID
    relationship_type_key: RelationshipTypeKeyStr | None = Field(
        default=None, description="The link's relationship type; none: the link is not added."
    )
    direction: Literal["out", "in"] = Field(
        description="out: the new record is the source of the link; in: it is the target."
    )


class TaskDraft(BaseModel):
    """What an ``add_dated`` task adds once the person gives the date: an event or milestone
    record of ``node_type_id`` named ``name``, linked to ``links``."""

    model_config = ConfigDict(extra="forbid")

    name: DisplayName
    node_type_id: UUID
    links: list[TaskDraftLink] = Field(
        default_factory=lambda: list[TaskDraftLink](), max_length=MAX_DRAFT_LINKS
    )


class TaskDraftLinkOut(TaskDraftLink):
    display_name: str


class TaskDraftOut(BaseModel):
    name: str
    node_type_id: UUID
    record_kind: Literal["event", "milestone"]
    links: list[TaskDraftLinkOut] = Field(
        description="Only links whose record is still an active record of this workspace."
    )


class TaskOut(TaskInput):
    id: UUID
    version: int
    assignee_name: str | None
    related_node_name: str | None
    event_id: UUID | None = Field(
        default=None,
        description=(
            "Set on the task created for a planned event: confirming the event marks it done and "
            "moving the event moves its due date. Marking it done does not confirm the event."
        ),
    )
    kind: TaskKind = Field(
        description=(
            "general; confirm_event (a planned event's task); same_records (an import's possible "
            "duplicate: related_node_id is the file's record, other_node_id the record it may be "
            "the same as); missing_fields (related_node_id lacks the properties in missing_keys); "
            "add_dated (an event or milestone to add with its date, described by draft); "
            "pick_self_node (you haven't said which person record is you: listed only to you, "
            "never stored, and gone once you pick one with PUT /me/node)."
        )
    )
    other_node_id: UUID | None
    other_node_name: str | None
    missing_keys: list[str] = Field(description="Property keys (missing_fields tasks only).")
    draft: TaskDraftOut | None = Field(default=None, description="add_dated tasks only.")
    assignee_user_id: UUID | None = Field(
        default=None,
        description="The workspace member the task is for, when it is not a person record "
        "(pick_self_node tasks).",
    )


class CreateTask(Command):
    """``kind``, ``other_node_id`` and ``missing_keys`` are set by internal creators only (the
    import's Change Set items); the HTTP body is a plain ``TaskInput`` (always ``general``)."""

    name: ClassVar[str] = "graph.create_task"
    body: TaskInput
    kind: CreatedTaskKind = "general"
    other_node_id: UUID | None = None
    missing_keys: list[PropertyKey] = Field(
        default_factory=lambda: list[str](), max_length=MAX_MISSING_KEYS
    )
    draft: TaskDraft | None = None


class UpdateTask(Command):
    name: ClassVar[str] = "graph.update_task"
    task_id: UUID
    body: TaskUpdateIn


_SELECT = """
    SELECT t.id, t.title, t.status, t.due_on, t.assignee_id, t.related_node_id, t.version,
           t.event_id, t.kind, t.other_node_id, t.missing_keys, t.draft,
           assignee.display_name AS assignee_name, related.display_name AS related_node_name,
           other.display_name AS other_node_name
    FROM task t
    LEFT JOIN node assignee
        ON assignee.workspace_id = t.workspace_id AND assignee.id = t.assignee_id
    LEFT JOIN node related
        ON related.workspace_id = t.workspace_id AND related.id = t.related_node_id
    LEFT JOIN node other
        ON other.workspace_id = t.workspace_id AND other.id = t.other_node_id
    WHERE t.workspace_id = :ws
"""


async def list_tasks(
    ctx: WorkspaceContext,
    *,
    related_node_id: UUID | None = None,
    limit: int | None = None,
) -> list[TaskOut]:
    if ctx.workspace_id is None:
        raise NotFound()
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        rows = (
            await session.execute(
                text(
                    _SELECT
                    + """
                    AND t.status <> 'archived'
                    AND (CAST(:related AS uuid) IS NULL OR t.related_node_id = :related)
                    ORDER BY t.due_on NULLS LAST, t.title, t.id
                    LIMIT :limit
                """
                ),
                {"ws": ctx.workspace_id, "related": related_node_id, "limit": limit},
            )
        ).mappings()
        tasks = await _outs(session, ctx.workspace_id, [dict(row) for row in rows])
        if related_node_id is None:
            pick = await _pick_self_node_task(session, ctx.workspace_id, ctx.user_id)
            if pick is not None:
                tasks.insert(0, pick)
        return tasks[:limit] if limit is not None else tasks


PICK_SELF_NODE_TITLE = "Pick the person record that is you"


async def _pick_self_node_task(session: AsyncSession, ws: UUID, user_id: UUID) -> TaskOut | None:
    """Your own "pick your record" task while you have no person record linked as you. Computed,
    never stored: only you see it, any role can complete it (PUT /me/node), and it disappears
    once you have picked."""
    row = (
        (
            await session.execute(
                text(
                    "SELECT u.display_name, EXISTS (SELECT 1 FROM member_node m "
                    "WHERE m.workspace_id = :ws AND m.user_id = :uid) AS linked "
                    "FROM user_account u WHERE u.id = :uid"
                ),
                {"ws": ws, "uid": user_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None or row["linked"]:
        return None
    return TaskOut(
        id=uuid5(ws, f"pick_self_node:{user_id}"),
        title=PICK_SELF_NODE_TITLE,
        status="open",
        version=0,
        assignee_name=row["display_name"],
        assignee_user_id=user_id,
        related_node_name=None,
        kind="pick_self_node",
        other_node_id=None,
        other_node_name=None,
        missing_keys=[],
    )


async def _outs(session: AsyncSession, ws: UUID, rows: list[dict[str, Any]]) -> list[TaskOut]:
    """Tasks with their drafts: a draft's links are kept only while their node is an active node
    of this workspace (an ID from elsewhere is never named or used)."""
    drafts: dict[UUID, TaskDraft] = {}
    for row in rows:
        if row["draft"]:
            try:
                drafts[row["id"]] = TaskDraft.model_validate(row["draft"])
            except ValidationError:
                continue  # an unreadable draft shows the task without it, never breaks the list
    names: dict[UUID, str] = {}
    milestone_types: set[UUID] = set()
    if drafts:
        link_ids = list({link.node_id for d in drafts.values() for link in d.links})
        if link_ids:
            found = await session.execute(
                text(
                    "SELECT id, display_name FROM node WHERE workspace_id = :ws "
                    "AND id = ANY(:ids) AND lifecycle = 'active'"
                ),
                {"ws": ws, "ids": link_ids},
            )
            names = {r.id: r.display_name for r in found}
        milestone_types = set(
            (
                await session.execute(
                    text(
                        "SELECT id FROM node_type WHERE workspace_id = :ws AND id = ANY(:ids) "
                        "AND is_milestone"
                    ),
                    {"ws": ws, "ids": list({d.node_type_id for d in drafts.values()})},
                )
            ).scalars()
        )
    out: list[TaskOut] = []
    for row in rows:
        draft = drafts.get(row["id"])
        draft_out = None
        if draft is not None:
            draft_out = TaskDraftOut(
                name=draft.name,
                node_type_id=draft.node_type_id,
                record_kind="milestone" if draft.node_type_id in milestone_types else "event",
                links=[
                    TaskDraftLinkOut(**link.model_dump(), display_name=names[link.node_id])
                    for link in draft.links
                    if link.node_id in names
                ],
            )
        out.append(TaskOut.model_validate({**row, "draft": draft_out}))
    return out


async def fetch_task(session: AsyncSession, ws: UUID, task_id: UUID) -> TaskOut:
    found = (
        (await session.execute(text(_SELECT + " AND t.id = :id"), {"ws": ws, "id": task_id}))
        .mappings()
        .one_or_none()
    )
    if found is None:
        raise NotFound()
    return (await _outs(session, ws, [dict(found)]))[0]


async def _validate_links(
    session: AsyncSession, ws: UUID, body: TaskInput, current: TaskOut | None = None
) -> None:
    if body.assignee_id and (current is None or current.assignee_id != body.assignee_id):
        assignee = await fetch_node(session, ws, body.assignee_id)
        if assignee.lifecycle != "active":
            raise ValidationFailed("Choose an active entity as the assignee.")
    if body.related_node_id and (
        current is None or current.related_node_id != body.related_node_id
    ):
        related = await fetch_node(session, ws, body.related_node_id)
        if related.lifecycle != "active":
            raise ValidationFailed("Choose an active related entity.")


async def _validate_kind(session: AsyncSession, ws: UUID, cmd: CreateTask) -> None:
    """A same_records task names two distinct active records of one type; a missing_fields task
    names its record's property keys. A general task carries neither."""
    related = cmd.body.related_node_id
    if cmd.kind != "add_dated" and cmd.draft is not None:
        raise ValidationFailed("Only a task to add an event or milestone has a draft.")
    if cmd.kind == "general":
        if cmd.other_node_id is not None or cmd.missing_keys:
            raise ValidationFailed("A general task has no second record or missing fields.")
        return
    if cmd.kind == "add_dated":
        await _validate_draft(session, ws, cmd)
        return
    if related is None:
        raise ValidationFailed("This task needs a related record.")
    first = await fetch_node(session, ws, related)
    if cmd.kind == "same_records":
        if cmd.other_node_id is None or cmd.other_node_id == related or cmd.missing_keys:
            raise ValidationFailed("Name two different records to compare.")
        second = await fetch_node(session, ws, cmd.other_node_id)
        if second.lifecycle != "active" or second.type.id != first.type.id:
            raise ValidationFailed("Compare two active records of the same type.")
        return
    if cmd.other_node_id is not None or not cmd.missing_keys:
        raise ValidationFailed("Name the missing fields of the related record.")
    known = set(
        (
            await session.execute(
                text(
                    "SELECT key FROM property_def WHERE workspace_id = :ws AND node_type_id = :nt "
                    "AND deprecated_at IS NULL"
                ),
                {"ws": ws, "nt": first.type.id},
            )
        ).scalars()
    )
    if not set(cmd.missing_keys) <= known:
        raise ValidationFailed("A missing field is not a property of the related record.")


async def _validate_draft(session: AsyncSession, ws: UUID, cmd: CreateTask) -> None:
    """An add_dated task names an active event or milestone type and active records of this
    workspace to link to, and no other record."""
    draft = cmd.draft
    if draft is None or cmd.other_node_id is not None or cmd.missing_keys:
        raise ValidationFailed("Describe the event or milestone to add.")
    if cmd.body.related_node_id is not None:
        raise ValidationFailed("The event or milestone doesn't exist yet: no related record.")
    dated = (
        await session.execute(
            text(
                "SELECT 1 FROM node_type WHERE workspace_id = :ws AND id = :id "
                "AND archived_at IS NULL AND (is_event OR is_milestone)"
            ),
            {"ws": ws, "id": draft.node_type_id},
        )
    ).first()
    if dated is None:
        raise ValidationFailed("Choose an active event or milestone type.")
    ids = {link.node_id for link in draft.links}
    distinct = {(lk.node_id, lk.relationship_type_key, lk.direction) for lk in draft.links}
    if len(distinct) != len(draft.links):
        raise ValidationFailed("A link is listed twice.")
    if ids:
        found = (
            await session.execute(
                text(
                    "SELECT count(*) FROM node WHERE workspace_id = :ws AND id = ANY(:ids) "
                    "AND lifecycle = 'active'"
                ),
                {"ws": ws, "ids": list(ids)},
            )
        ).scalar_one()
        if found != len(ids):
            raise ValidationFailed("Link the event or milestone to active records only.")


async def handle_create_task(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateTask
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    if cmd.body.status == "archived":
        raise ValidationFailed("Choose an active status for a new task.")
    await _validate_links(session, ws, cmd.body)
    await _validate_kind(session, ws, cmd)
    task_id = (
        await session.execute(
            text("""
        INSERT INTO task (workspace_id, title, status, due_on, assignee_id, related_node_id,
                          kind, other_node_id, missing_keys, draft)
        VALUES (:ws, :title, :status, :due_on, :assignee_id, :related_node_id,
                :kind, :other_node_id, CAST(:missing_keys AS text[]), CAST(:draft AS jsonb))
        RETURNING id
    """),
            {
                "ws": ws,
                **cmd.body.model_dump(),
                "kind": cmd.kind,
                "other_node_id": cmd.other_node_id,
                "missing_keys": sorted(set(cmd.missing_keys)),
                "draft": cmd.draft.model_dump_json() if cmd.draft else None,
            },
        )
    ).scalar_one()
    return CommandResult(
        value=await fetch_task(session, ws, task_id),
        target_ids=[task_id, *([cmd.other_node_id] if cmd.other_node_id else [])],
        field_keys=(["kind"] if cmd.kind != "general" else []) + (["draft"] if cmd.draft else []),
    )


async def handle_update_task(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateTask
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    current = await fetch_task(session, ws, cmd.task_id)
    if current.version != cmd.body.expected_version:
        raise VersionConflict("This task changed. Reload before editing.")
    if current.kind != "general" and cmd.body.related_node_id != current.related_node_id:
        # The task's answer acts on these records (a merge for same_records): keep them fixed.
        raise ValidationFailed(
            "This task is about a specific record and can't be moved to another one.",
            code="task_record_fixed",
        )
    await _validate_links(session, ws, cmd.body, current)
    values = cmd.body.model_dump(exclude={"expected_version"})
    if values == current.model_dump(include=set(values)):
        return CommandResult(value=current, target_ids=[cmd.task_id], audit=False)
    result = await session.execute(
        text("""
        UPDATE task SET title = :title, status = :status, due_on = :due_on,
            assignee_id = :assignee_id, related_node_id = :related_node_id, version = version + 1
        WHERE workspace_id = :ws AND id = :id AND version = :expected_version
        RETURNING id
    """),
        {"ws": ws, "id": cmd.task_id, **cmd.body.model_dump()},
    )
    if result.scalar_one_or_none() is None:
        raise VersionConflict("This task changed. Reload before editing.")
    return CommandResult(value=await fetch_task(session, ws, cmd.task_id), target_ids=[cmd.task_id])


# --- Event confirmation tasks: created and kept in step by the node commands (same transaction).

EVENT_TASK_PREFIX = "Confirm: "


def event_task_due(event_date: date | None) -> date | None:
    """Due the day after the event's business date."""
    return event_date + timedelta(days=1) if event_date else None


async def create_event_task(
    session: AsyncSession,
    ws: UUID,
    *,
    event_id: UUID,
    event_title: str,
    event_date: date | None,
    assignee_id: UUID | None,
) -> UUID:
    title = (EVENT_TASK_PREFIX + event_title)[:200]
    return (
        await session.execute(
            text("""
        INSERT INTO task (workspace_id, title, status, due_on, assignee_id, related_node_id,
                          event_id, kind)
        VALUES (:ws, :title, 'open', :due_on, :assignee_id, :event_id, :event_id,
                'confirm_event')
        RETURNING id
    """),
            {
                "ws": ws,
                "title": title,
                "due_on": event_task_due(event_date),
                "assignee_id": assignee_id,
                "event_id": event_id,
            },
        )
    ).scalar_one()


async def sync_event_task(
    session: AsyncSession,
    ws: UUID,
    event_id: UUID,
    *,
    event_date: date | None,
    status: str,
    status_changed: bool,
) -> UUID | None:
    """Move the task's due date with the event; confirming closes it, un-confirming reopens it.

    Never touches an archived task. Returns the task ID when the task changed.
    """
    return (
        await session.execute(
            text("""
        UPDATE task SET
            due_on = :due_on,
            status = CASE
                WHEN :changed AND :status = 'confirmed' THEN 'done'
                WHEN :changed AND :status = 'planned' AND status = 'done' THEN 'open'
                ELSE status END,
            version = version + 1
        WHERE workspace_id = :ws AND event_id = :event_id AND status <> 'archived'
            AND (due_on IS DISTINCT FROM :due_on
                 OR (:changed AND :status = 'confirmed' AND status <> 'done')
                 OR (:changed AND :status = 'planned' AND status = 'done'))
        RETURNING id
    """),
            {
                "ws": ws,
                "event_id": event_id,
                "due_on": event_task_due(event_date),
                "status": status,
                "changed": status_changed,
            },
        )
    ).scalar_one_or_none()


async def has_event_task(session: AsyncSession, ws: UUID, event_id: UUID) -> bool:
    return (
        await session.execute(
            text("SELECT 1 FROM task WHERE workspace_id = :ws AND event_id = :event_id"),
            {"ws": ws, "event_id": event_id},
        )
    ).first() is not None
