"""Stage and review proposals in one workspace. Apply and undo lock its write boundary."""

import json
from collections.abc import Hashable, Sequence
from datetime import date
from hashlib import sha256
from typing import ClassVar, Literal
from uuid import UUID

from pydantic import Field, TypeAdapter
from sqlalchemy import RowMapping, text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.changesets.graph import (
    apply_item,
    inspect_references,
    node_refs,
    proposed_distribution,
    undo_item,
)
from octopus.modules.changesets.schemas import (
    AddNode,
    AddOpportunity,
    AddTask,
    Application,
    ApplyIn,
    CaptureConflict,
    ChangeItem,
    ChangeSetOut,
    Compensation,
    EditIn,
    EditNodeFields,
    EditOpportunity,
    EditTaskStatus,
    Effect,
    ExistingNode,
    Fingerprint,
    RenameNode,
    SetRole,
    SetValidity,
    StageIn,
    Summary,
    TemporaryNode,
    UndoIn,
)
from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.schemas import Distribution
from octopus.platform.db import workspace_session
from octopus.platform.errors import (
    DomainError,
    ForbiddenAction,
    NotFound,
    ValidationFailed,
    VersionConflict,
)

_ITEMS = TypeAdapter(list[ChangeItem])
_AI_SOURCES = frozenset({"ai_command", "ai_inference", "capture_text"})
_STATUS = """
    CASE WHEN undone_by_id IS NOT NULL THEN 'undone'
         WHEN application IS NULL THEN 'draft'
         WHEN reverts_id IS NOT NULL OR jsonb_array_length(application->'applied') > 0
              THEN 'applied'
         ELSE 'rejected' END AS status
"""
_READ = f"""
    SELECT change_set.*, {_STATUS}
      FROM change_set WHERE workspace_id = :ws AND id = :id
"""  # noqa: S608 - static status projection
_LIST = text(f"""
    SELECT id, title, distribution, created_at, reverts_id, {_STATUS}
      FROM change_set WHERE workspace_id = :ws ORDER BY created_at DESC, id DESC LIMIT 100
""")  # noqa: S608 - static status projection


class Stage(Command):
    name: ClassVar[str] = "change_set.stage"
    body: StageIn
    source: Literal[
        "manual", "ai_command", "ai_inference", "capture_text", "import_csv", "schema_migration"
    ] = "manual"
    proposal_id: UUID | None = None
    capture_conflicts: list[CaptureConflict] = Field(default_factory=list, max_length=10)


class Edit(Command):
    name: ClassVar[str] = "change_set.edit"
    id: UUID
    body: EditIn


class ReviseTaskDraft(Command):
    name: ClassVar[str] = "change_set.revise_task_draft"
    id: UUID
    fingerprint: Fingerprint
    task_item_id: UUID
    assignee: ExistingNode | None = None
    due_on: date | None = None


class Apply(Command):
    name: ClassVar[str] = "change_set.apply"
    id: UUID
    body: ApplyIn


class Undo(Command):
    name: ClassVar[str] = "change_set.undo"
    id: UUID
    body: UndoIn


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


def _human(ctx: WorkspaceContext) -> None:
    if ctx.origin != "manual":
        raise ForbiddenAction()


def _hash(value: object) -> str:
    return sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    ).hexdigest()


def _check_json_strings(value: object) -> None:
    if isinstance(value, str):
        if "\x00" in value:
            raise ValueError("NUL is unsupported in JSONB")
        value.encode()
    elif isinstance(value, dict):
        for key, item in value.items():
            _check_json_strings(key)
            _check_json_strings(item)
    elif isinstance(value, list):
        for item in value:
            _check_json_strings(item)


def _serialize_items(items: list[ChangeItem]) -> str:
    try:
        value = _ITEMS.dump_python(items, mode="json")
        _check_json_strings(value)
        return json.dumps(value, allow_nan=False)
    except (ValueError, RecursionError):
        raise ValidationFailed(
            "An item contains an unsupported value.", code="invalid_item"
        ) from None


def _fingerprint(row: RowMapping) -> str:
    return _hash(
        [
            str(row["workspace_id"]),
            str(row["id"]),
            row["revision"],
            row["ontology_revision"],
            row["source"],
            row["distribution"],
            row["title"],
            row["items"],
            row["labels"],
        ]
    )


def _out(row: RowMapping) -> ChangeSetOut:
    app = Application.model_validate(row["application"]) if row["application"] else None
    undo = None
    if app and app.compensation:
        # Keep this stable even after the undo so retries can resolve the same operation.
        undo = _hash([_fingerprint(row), app.model_dump(mode="json")])
    return ChangeSetOut.model_validate(
        dict(row) | {"fingerprint": _fingerprint(row), "undo_fingerprint": undo}
    )


async def _fetch(
    session: AsyncSession,
    ws: UUID,
    change_set_id: UUID,
    *,
    lock: bool = False,
) -> RowMapping:
    sql = text(_READ + (" FOR UPDATE" if lock else ""))
    row = (await session.execute(sql, {"ws": ws, "id": change_set_id})).mappings().one_or_none()
    if row is None:
        raise NotFound()
    return row


async def list_change_sets(ctx: WorkspaceContext) -> list[Summary]:
    async with workspace_session(_ws(ctx), ctx.user_id) as session:
        rows = (await session.execute(_LIST, {"ws": _ws(ctx)})).mappings().all()
        return [Summary.model_validate(row) for row in rows]


async def get_change_set(ctx: WorkspaceContext, change_set_id: UUID) -> ChangeSetOut:
    async with workspace_session(_ws(ctx), ctx.user_id) as session:
        return _out(await _fetch(session, _ws(ctx), change_set_id))


def _unique(values: Sequence[Hashable], code: str, detail: str) -> None:
    if len(set(values)) != len(values):
        raise ValidationFailed(detail, code=code)


def _dependencies(item: ChangeItem) -> set[UUID]:
    return {ref.id for ref in node_refs(item) if isinstance(ref, TemporaryNode)}


def _validate_items(items: list[ChangeItem]) -> None:
    _unique([item.id for item in items], "duplicate_item", "Item IDs must be unique.")
    _unique(
        [
            ("node", item.node.id)
            if isinstance(item, (RenameNode, SetRole, EditNodeFields, EditOpportunity))
            else ("task", item.task_id)
            if isinstance(item, EditTaskStatus)
            else ("relationship", item.relationship_id)
            for item in items
            if isinstance(
                item,
                (RenameNode, SetRole, EditNodeFields, EditOpportunity, EditTaskStatus, SetValidity),
            )
        ],
        "duplicate_edit",
        "A change set can update each existing record once.",
    )
    additions = {item.id for item in items if isinstance(item, AddNode | AddOpportunity)}
    if any(_dependencies(item) - additions for item in items):
        raise ValidationFailed(
            "A temporary reference must point to a new entity in this set.",
            code="unknown_temporary_node",
        )
    entities = {item.id for item in items if isinstance(item, AddNode)}
    if any(_dependencies(item) - entities for item in items if isinstance(item, AddOpportunity)):
        raise ValidationFailed("A new opportunity's temporary stakeholders must be new entities.")


def _floor(*values: Distribution) -> Distribution:
    return "internal_only" if "internal_only" in values else "standard"


async def _ontology_revision(session: AsyncSession, ws: UUID) -> int:
    return int(
        (
            await session.execute(
                text("SELECT ontology_revision FROM workspace WHERE id = :ws"), {"ws": ws}
            )
        ).scalar_one()
    )


async def _proposal(
    session: AsyncSession,
    ws: UUID,
    items: list[ChangeItem],
    floor: Distribution,
    *,
    capture_conflicts: list[CaptureConflict],
) -> tuple[Distribution, str]:
    _validate_items(items)
    refs, labels = await inspect_references(session, ws, items, preview=True)
    labels.capture_conflicts = capture_conflicts
    return _floor(
        floor, refs, await proposed_distribution(session, ws, items)
    ), labels.model_dump_json()


async def handle_stage(session: AsyncSession, ctx: WorkspaceContext, cmd: Stage) -> CommandResult:
    ws = _ws(ctx)
    if cmd.source != "capture_text" and (
        cmd.capture_conflicts
        or any(
            item.source_span
            or item.supporting_spans
            or (isinstance(item, AddOpportunity) and item.suggestion)
            for item in cmd.body.items
        )
    ):
        raise ValidationFailed("Source quotes can be added by note capture.")
    if cmd.source in _AI_SOURCES:
        flag = (
            await session.execute(
                text("SELECT data_flag FROM workspace WHERE id = :ws"), {"ws": ws}
            )
        ).scalar_one()
        if flag != "synthetic" or ctx.origin != "ai" or cmd.proposal_id is None:
            raise ForbiddenAction()
    if cmd.proposal_id is not None:
        try:
            existing = await _fetch(session, ws, cmd.proposal_id)
        except NotFound:
            pass
        else:
            return _stage_replay(ctx, cmd, existing)
    items = cmd.body.items
    if cmd.source == "capture_text":
        items = [_stamp_provenance(item) for item in items]
    floor = _floor(cmd.body.distribution, ctx.derived_from)
    distribution, labels = await _proposal(
        session, ws, items, floor, capture_conflicts=cmd.capture_conflicts
    )
    change_set_id = (
        await session.execute(
            text("""
            INSERT INTO change_set (
                workspace_id, id, proposed_by, ontology_revision, source, distribution, title,
                items, labels
            ) VALUES (:ws, COALESCE(CAST(:id AS uuid), gen_random_uuid()), :uid, :ont, :source,
                      CAST(:dist AS distribution), :title, CAST(:items AS jsonb),
                      CAST(:labels AS jsonb))
            ON CONFLICT (workspace_id, id) DO NOTHING RETURNING id
        """),
            {
                "ws": ws,
                "id": cmd.proposal_id,
                "uid": ctx.user_id,
                "ont": await _ontology_revision(session, ws),
                "source": cmd.source,
                "dist": distribution,
                "title": cmd.body.title,
                "items": _serialize_items(items),
                "labels": labels,
            },
        )
    ).scalar_one_or_none()
    if change_set_id is None:
        assert cmd.proposal_id is not None
        return _stage_replay(ctx, cmd, await _fetch(session, ws, cmd.proposal_id))
    return CommandResult(
        value=_out(await _fetch(session, ws, change_set_id)),
        target_ids=[change_set_id],
        field_keys=["items"],
    )


def _stage_replay(ctx: WorkspaceContext, cmd: Stage, row: RowMapping) -> CommandResult:
    if row["proposed_by"] != ctx.user_id or row["source"] != cmd.source:
        raise VersionConflict("The proposal ID is in use.")
    return CommandResult(value=_out(row), audit=False)


def _item_fingerprint(item: ChangeItem) -> str:
    data = item.model_dump(
        mode="json", exclude={"source_span", "supporting_spans", "rationale", "suggestion"}
    )
    if isinstance(item, AddNode) and item.node.starts_on is None:
        # Preserve evidence fingerprints stamped before the optional start date was added.
        data["node"].pop("starts_on", None)
    return _hash(data)


def _provenance(item: ChangeItem) -> tuple[object, ...]:
    return (
        item.source_span,
        item.supporting_spans,
        item.suggestion if isinstance(item, AddOpportunity) else None,
    )


def _stamp_provenance(item: ChangeItem) -> ChangeItem:
    span = item.source_span
    if span is None:
        raise ValidationFailed("Each captured item requires a source quote.")
    return item.model_copy(
        update={
            "source_span": span.model_copy(
                update={"original_item_fingerprint": _item_fingerprint(item)}
            )
        }
    )


def _check_draft(row: RowMapping, fingerprint: str) -> None:
    if row["application"] is not None or _fingerprint(row) != fingerprint:
        raise VersionConflict("The proposal has changed. Reload it before reviewing.")


async def handle_edit(session: AsyncSession, ctx: WorkspaceContext, cmd: Edit) -> CommandResult:
    _human(ctx)
    ws = _ws(ctx)
    row = await _fetch(session, ws, cmd.id, lock=True)
    _check_draft(row, cmd.body.fingerprint)
    previous = _out(row)
    prior_spans = {item.id: _provenance(item) for item in previous.items}
    if any(
        _provenance(item) != prior_spans.get(item.id, (None, [], None)) for item in cmd.body.items
    ):
        raise ValidationFailed("Source quotes are preserved during review.")
    return await _save_revision(session, ws, previous, cmd.body.items)


async def handle_revise_task_draft(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ReviseTaskDraft
) -> CommandResult:
    if ctx.origin != "ai":
        raise ForbiddenAction()
    ws = _ws(ctx)
    row = await _fetch(session, ws, cmd.id, lock=True)
    previous = _out(row)
    if previous.proposed_by != ctx.user_id or previous.source not in _AI_SOURCES:
        raise NotFound()
    if previous.status != "draft":
        raise VersionConflict("This Change Set has already been reviewed.")
    item = next((item for item in previous.items if item.id == cmd.task_item_id), None)
    if not isinstance(item, AddTask):
        raise VersionConflict("The task is no longer in the draft. Review the Change Set.")
    if (cmd.assignee is None or item.assignee == cmd.assignee) and (
        cmd.due_on is None or item.due_on == cmd.due_on
    ):
        return CommandResult(value=previous, audit=False)

    _check_draft(row, cmd.fingerprint)
    updated = item.model_copy(
        update={
            "assignee": cmd.assignee or item.assignee,
            "due_on": cmd.due_on or item.due_on,
            "rationale": "Task details revised in chat.",
        }
    )
    items = [updated if prior.id == item.id else prior for prior in previous.items]
    return await _save_revision(session, ws, previous, items)


async def _save_revision(
    session: AsyncSession, ws: UUID, previous: ChangeSetOut, items: list[ChangeItem]
) -> CommandResult:
    distribution, labels = await _proposal(
        session,
        ws,
        items,
        previous.distribution,
        capture_conflicts=previous.labels.capture_conflicts,
    )
    await session.execute(
        text("""
            UPDATE change_set SET items = CAST(:items AS jsonb), labels = CAST(:labels AS jsonb),
                revision = revision + 1, ontology_revision = :ont,
                distribution = CAST(:dist AS distribution)
            WHERE workspace_id = :ws AND id = :id
        """),
        {
            "ws": ws,
            "id": previous.id,
            "items": _serialize_items(items),
            "ont": await _ontology_revision(session, ws),
            "dist": distribution,
            "labels": labels,
        },
    )
    return CommandResult(
        value=_out(await _fetch(session, ws, previous.id)),
        target_ids=[previous.id],
        field_keys=["items"],
    )


async def handle_apply(session: AsyncSession, ctx: WorkspaceContext, cmd: Apply) -> CommandResult:
    _human(ctx)
    ws = _ws(ctx)
    row = await _fetch(session, ws, cmd.id, lock=True)
    out = _out(row)
    requested = sorted(set(cmd.body.approve))
    if out.application is not None:
        if (
            out.reviewed_by == ctx.user_id
            and out.application.fingerprint == cmd.body.fingerprint
            and out.application.requested == requested
        ):
            return CommandResult(value=out, audit=False)
        raise VersionConflict("This proposal has already been reviewed.")
    _check_draft(row, cmd.body.fingerprint)

    if set(requested) - {item.id for item in out.items}:
        raise ValidationFailed("An approval refers to an unknown item.", code="unknown_item")

    approved_ids = set(requested)
    eligible = approved_ids.copy()
    while blocked_now := {
        item.id for item in out.items if item.id in eligible and _dependencies(item) - eligible
    }:
        eligible -= blocked_now
    blocked = [item.id for item in out.items if item.id in approved_ids - eligible]
    items = [item for item in out.items if item.id in eligible]
    if items:
        if out.source in _AI_SOURCES:
            flag = (
                await session.execute(
                    text("SELECT data_flag FROM workspace WHERE id = :ws"), {"ws": ws}
                )
            ).scalar_one()
            if flag != "synthetic":
                raise ForbiddenAction()
        if row["ontology_revision"] != await _ontology_revision(session, ws):
            raise VersionConflict(
                "The ontology changed. Review the proposal against the current schema."
            )
        refs, labels = await inspect_references(session, ws, items)
        if _floor(out.distribution, refs) != out.distribution:
            raise VersionConflict(
                "The proposal's distribution changed. Review an updated proposal."
            )
        if any(out.labels.nodes.get(key) != label for key, label in labels.nodes.items()) or any(
            out.labels.relationships.get(key) != label
            for key, label in labels.relationships.items()
        ):
            raise VersionConflict("A referenced label changed. Review an updated proposal.")

    effective = ctx.model_copy(update={"derived_from": out.distribution})
    temporary: dict[UUID, UUID] = {}
    effects: list[Effect] = []
    compensation: list[Compensation] = []
    # Only new entities can be dependency targets. Create those before any relationship using them.
    ordered = sorted(
        items,
        key=lambda item: (
            0 if isinstance(item, AddNode) else 1 if isinstance(item, AddOpportunity) else 2
        ),
    )
    for item in ordered:
        claim_origin = "ai_inferred" if out.source == "ai_inference" else "manual"
        span = item.source_span
        if (
            out.source == "capture_text"
            and span
            and span.original_item_fingerprint == _item_fingerprint(item)
        ):
            claim_origin = (
                "ai_inferred"
                if isinstance(item, AddOpportunity) and item.suggestion
                else "ai_extracted"
            )
        item_context = effective.model_copy(update={"claim_origin": claim_origin})
        try:
            effect, inverse = await apply_item(session, item_context, out.source, item, temporary)
        except DomainError as exc:
            exc.extra["item_id"] = str(item.id)
            raise
        effects.append(effect)
        if inverse is not None:
            compensation.append(inverse)

    application = Application(
        fingerprint=cmd.body.fingerprint,
        requested=requested,
        applied=[item.id for item in ordered],
        blocked=blocked,
        effects=effects,
        compensation=list(reversed(compensation)),
    )
    await session.execute(
        text("""
            UPDATE change_set SET application = CAST(:app AS jsonb), reviewed_by = :uid
            WHERE workspace_id = :ws AND id = :id
        """),
        {"ws": ws, "id": cmd.id, "app": application.model_dump_json(), "uid": ctx.user_id},
    )
    return CommandResult(
        value=_out(await _fetch(session, ws, cmd.id)),
        target_ids=[cmd.id, out.proposed_by],
        field_keys=["application", "reviewed_by"],
    )


async def handle_undo(session: AsyncSession, ctx: WorkspaceContext, cmd: Undo) -> CommandResult:
    _human(ctx)
    ws = _ws(ctx)
    row = await _fetch(session, ws, cmd.id, lock=True)
    original = _out(row)
    if cmd.body.fingerprint != original.undo_fingerprint:
        raise VersionConflict("This undo preview is no longer current.")
    if original.undone_by_id is not None:
        return CommandResult(
            value=_out(await _fetch(session, ws, original.undone_by_id)), audit=False
        )
    assert original.application is not None
    effects: list[Effect] = []
    effective = ctx.model_copy(update={"derived_from": original.distribution})
    for inverse in original.application.compensation:
        try:
            effects.append(await undo_item(session, effective, inverse))
        except NotFound:
            raise VersionConflict("A record changed after this proposal was applied.") from None
    application = Application(
        fingerprint=cmd.body.fingerprint,
        requested=[],
        applied=[],
        blocked=[],
        effects=effects,
        compensation=[],
    )
    undo_id = (
        await session.execute(
            text("""
            INSERT INTO change_set (
                workspace_id, proposed_by, ontology_revision, source, distribution, title,
                items, labels, reviewed_by, application, reverts_id
            ) VALUES (:ws, :uid, :ont, 'change_set_undo', CAST(:dist AS distribution), :title,
                      '[]'::jsonb, '{"nodes":{},"relationships":{}}'::jsonb,
                      :uid, CAST(:app AS jsonb), :id)
            RETURNING id
        """),
            {
                "ws": ws,
                "uid": ctx.user_id,
                "ont": await _ontology_revision(session, ws),
                "dist": original.distribution,
                "title": f"Undo {original.title}"[:160],
                "app": application.model_dump_json(),
                "id": cmd.id,
            },
        )
    ).scalar_one()
    await session.execute(
        text("UPDATE change_set SET undone_by_id = :undo WHERE workspace_id = :ws AND id = :id"),
        {"ws": ws, "id": cmd.id, "undo": undo_id},
    )
    return CommandResult(
        value=_out(await _fetch(session, ws, undo_id)),
        target_ids=[cmd.id, undo_id],
        field_keys=["undone_by_id"],
    )
