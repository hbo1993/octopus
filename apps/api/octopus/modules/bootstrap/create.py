"""Create graph: one click turns a reviewed import into the graph.

The importer reviews the types, records and client information once, then confirms. This
applies the schema and every record, link, client entry and note through the Change Set
engine (ADR-0004): each batch is staged and applied at once as the importer, so it stays in the
history and can be undone. Whatever the file leaves missing becomes a task for the importer
instead of a question: an event without a date, a required field, a possible duplicate, or an
item the graph refused. Tasks come last, once the importer is linked to their own node.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Annotated, Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StringConstraints
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import text

from octopus.modules.bootstrap.categories import widen_categories
from octopus.modules.bootstrap.models import SchemaProposal, Span
from octopus.modules.bootstrap.plan import (
    Plan,
    _span,  # pyright: ignore[reportPrivateUsage]
    item_id,
)
from octopus.modules.bootstrap.resolve import ExistingNode
from octopus.modules.bootstrap.schema import fingerprint, pending_changes
from octopus.modules.bootstrap.service import (
    BootstrapApplyIn,
    BootstrapRunOut,
    TaskNeed,
    _member,  # pyright: ignore[reportPrivateUsage]
    _ontology,  # pyright: ignore[reportPrivateUsage]
    _plan,  # pyright: ignore[reportPrivateUsage]
    _row,  # pyright: ignore[reportPrivateUsage]
    _save,  # pyright: ignore[reportPrivateUsage]
    _snapshot,  # pyright: ignore[reportPrivateUsage]
    _type_label,  # pyright: ignore[reportPrivateUsage]
    apply_schema,
    date_task_title,
    get_run,
    missing_tasks,
    preview_resolution,
    question_need,
    question_task_title,
)
from octopus.modules.bootstrap.values import loose_key
from octopus.modules.changesets.schemas import (
    AddNode,
    AddTask,
    ApplyIn,
    ChangeItem,
    ChangeSetOut,
    EditIn,
    SourceSpan,
    StageIn,
)
from octopus.modules.changesets.schemas import ExistingNode as ExistingRef
from octopus.modules.changesets.service import (
    Apply,
    Edit,
    Stage,
    get_change_set,
    handle_apply,
    handle_edit,
    handle_stage,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.commands import CreateNode, handle_create_node
from octopus.modules.tasks.service import (
    CreatedTaskKind,
    TaskDraft,
    TaskDraftLink,
    list_tasks,
)
from octopus.modules.workspaces.commands import LinkSelfNode, handle_link_self_node
from octopus.modules.workspaces.queries import fetch_member, get_workspace
from octopus.platform.db import workspace_session
from octopus.platform.errors import (
    ConfirmationRequired,
    DomainError,
    ForbiddenAction,
    ValidationFailed,
    VersionConflict,
)

MAX_BATCHES = 200


class BootstrapCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int
    fingerprint: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
    # Who the importer is, so tasks can be assigned to them: "new" adds them as a person, a
    # record key picks them from the people in the file, None keeps things as they are.
    me: Annotated[str, StringConstraints(max_length=400)] | None = None


@dataclass(frozen=True)
class Task:
    """A task to add: its title, the passage it comes from, and the record it's about (by type
    key and name), once that record exists. ``same_records`` tasks also name the other record
    (an existing node by ID, or another record of the file by type key and name);
    ``missing_fields`` tasks list the property keys; ``add_dated`` tasks carry the draft of the
    event or milestone to add. ``related_id`` names the record by ID when it is known."""

    title: str
    span: SourceSpan | None
    about: tuple[str, str] | None = None
    kind: CreatedTaskKind = "general"
    other: tuple[str, str] | None = None
    other_id: UUID | None = None
    missing_keys: tuple[str, ...] = ()
    related_id: UUID | None = None
    draft: TaskDraft | None = None


async def create_graph(
    ctx: WorkspaceContext, run_id: UUID, body: BootstrapCreateIn
) -> BootstrapRunOut:
    role = await _member(ctx)
    row = await _row(ctx, run_id)
    state: dict[str, Any] | None = row["create_state"]
    if row["phase"] == "staging" and not (state and state.get("pending")):
        return await get_run(ctx, run_id)  # already created
    if row["phase"] not in ("schema_review", "staging"):
        raise VersionConflict("The file is still being read.")
    if row["phase"] == "schema_review":
        proposal = SchemaProposal.model_validate(row["proposal"])
        # Checked before anything is saved, as the schema step checks them again.
        if row["version"] != body.version or fingerprint(proposal) != body.fingerprint:
            raise VersionConflict("The import changed. Review it again before creating.")
        if pending_changes(proposal) and role != "admin":
            raise ForbiddenAction("An administrator must create a graph that adds new types.")
        resolution = await preview_resolution(ctx, row, proposal)
        chosen = resolution.clusters.get(body.me) if body.me not in (None, "new") else None
        if body.me not in (None, "new") and chosen is None:
            raise ValidationFailed("Pick yourself from the people in this file.")
        node_types = {t.key: t for t in (await _ontology(ctx))[0]}
        needs = missing_tasks(proposal, resolution, node_types, row["filename"])
        # Saved before anything is written, so a Create graph that stops part-way can resume.
        state = {
            "pending": True,
            "me": body.me,
            "me_name": chosen.name if chosen else None,
            "me_ref": chosen.type_ref if chosen else None,
            "needs": [_need_json(n) for n in needs],
            "tasks": [],
        }
        await _save(ctx, run_id, body.version, create_state=state)
        await apply_schema(
            ctx, run_id, BootstrapApplyIn(version=body.version + 1, fingerprint=body.fingerprint)
        )
    assert state is not None
    proposal = SchemaProposal.model_validate((await _row(ctx, run_id))["proposal"])
    type_keys = {n.ref: n.existing_key for n in proposal.node_types if n.existing_key}
    tasks: list[Task] = [_from_need(n, type_keys) for n in state["needs"]]
    tasks += [_task_from_json(t) for t in state["tasks"]]

    plan: Plan | None = None
    for _ in range(MAX_BATCHES):
        row = await _row(ctx, run_id)
        # Every item already staged by this import is done, applied or refused: notes have no
        # "already in the graph" check, so nothing may be planned twice.
        done = {key for entry in row["staged"] for key in entry["keys"].values()}
        plan = await _plan(ctx, row, done)
        open_questions = [q for q in plan.resolution.questions if q.id not in row["decisions"]]
        if open_questions:
            # Possible duplicates are kept apart, each with a task to check, instead of a
            # question that holds the import up.
            found = [
                _from_need(
                    _need_json(question_need(q, _type_label(proposal, q.type_ref))), type_keys
                )
                for q in open_questions
            ]
            await _remember(ctx, run_id, found)
            tasks += found
            row = await _row(ctx, run_id)
            decisions = {**row["decisions"], **{q.id: "different" for q in open_questions}}
            await _save(ctx, run_id, row["version"], decisions=decisions)
            continue
        if not plan.items:
            break
        await widen_categories(ctx, role, plan.items)
        change_set = await _stage(ctx, row, plan.items, plan.keys)
        found = await _apply_all(ctx, change_set)
        await _remember(ctx, run_id, found)
        tasks += found
    else:
        raise VersionConflict("Create graph stopped early. Click Create graph again to continue.")

    if plan is not None:
        tasks = _with_drafts(tasks, plan, row["filename"])
    await _link_me(ctx, proposal, state)
    if tasks:
        await _add_tasks(ctx, run_id, tasks)
    row = await _row(ctx, run_id)
    await _save(ctx, run_id, row["version"], create_state={**row["create_state"], "pending": False})
    return await get_run(ctx, run_id)


def _need_json(need: TaskNeed) -> dict[str, Any]:
    return {
        "title": need.title,
        "span": need.span.model_dump(mode="json"),
        "record": need.record,
        "type_ref": need.type_ref,
        "kind": need.kind,
        "missing_keys": list(need.missing_keys),
        "other_name": need.other_name,
        "other_node": str(need.other_node) if need.other_node else None,
    }


def _with_drafts(tasks: list[Task], plan: Plan, filename: str) -> list[Task]:
    """The task to add each undated event or milestone becomes actionable: it carries the
    record's name, type and the links to the records the import created or found."""
    drafts: dict[str, TaskDraft] = {}
    for u in plan.undated:
        try:
            drafts[date_task_title(u.record_kind, u.name, filename)] = TaskDraft(
                name=u.name[:200],
                node_type_id=u.node_type_id,
                links=[
                    TaskDraftLink(
                        node_id=link.node_id,
                        relationship_type_key=link.relationship_type_key,
                        direction=link.direction,
                    )
                    for link in u.links
                ],
            )
        except PydanticValidationError:
            continue  # a name the record command would refuse: the task stays a plain one
    return [
        replace(t, kind="add_dated", draft=drafts[t.title], about=None)
        if t.kind == "general" and t.title in drafts
        else t
        for t in tasks
    ]


def _kind(value: Any) -> CreatedTaskKind:
    return value if value in ("same_records", "missing_fields", "add_dated") else "general"


def _pair(value: Any) -> tuple[str, str] | None:
    return (str(value[0]), str(value[1])) if value else None


def _task_from_json(task: dict[str, Any]) -> Task:
    span = SourceSpan.model_validate(task["span"]) if task["span"] else None
    other_id, related_id, draft = task.get("other_id"), task.get("related_id"), task.get("draft")
    return Task(
        task["title"],
        span,
        _pair(task["about"]),
        kind=_kind(task.get("kind")),
        other=_pair(task.get("other")),
        other_id=UUID(other_id) if other_id else None,
        missing_keys=tuple(task.get("missing_keys", ())),
        related_id=UUID(related_id) if related_id else None,
        draft=TaskDraft.model_validate(draft) if draft else None,
    )


async def _remember(ctx: WorkspaceContext, run_id: UUID, found: list[Task]) -> None:
    """Keep the tasks found while creating, so a resumed Create graph still adds them."""
    if not found:
        return
    row = await _row(ctx, run_id)
    state = row["create_state"]
    saved = [
        {
            "title": t.title,
            "span": t.span.model_dump(mode="json") if t.span else None,
            "about": list(t.about) if t.about else None,
            "kind": t.kind,
            "other": list(t.other) if t.other else None,
            "other_id": str(t.other_id) if t.other_id else None,
            "missing_keys": list(t.missing_keys),
            "related_id": str(t.related_id) if t.related_id else None,
            "draft": t.draft.model_dump(mode="json") if t.draft else None,
        }
        for t in found
    ]
    await _save(
        ctx, run_id, row["version"], create_state={**state, "tasks": state["tasks"] + saved}
    )


def _from_need(need: dict[str, Any], type_keys: dict[str, str]) -> Task:
    about = other = None
    type_key = type_keys.get(need["type_ref"]) if need["type_ref"] is not None else None
    if need["record"] is not None and type_key is not None:
        about = (type_key, need["record"])
    kind = _kind(need.get("kind"))
    if kind == "same_records" and type_key is not None and need.get("other_name"):
        other = (type_key, need["other_name"])
    other_node = need.get("other_node")
    return Task(
        need["title"],
        _span(Span.model_validate(need["span"])),
        about,
        kind=kind,
        other=other,
        other_id=UUID(other_node) if other_node else None,
        missing_keys=tuple(need.get("missing_keys") or ()),
    )


async def _stage(
    ctx: WorkspaceContext,
    row: dict[str, Any],
    items: list[ChangeItem],
    keys: dict[UUID, str],
) -> ChangeSetOut:
    number = len(row["staged"]) + 1
    staged = await dispatch(
        ctx.model_copy(update={"origin": "ai"}),
        Stage(
            body=StageIn(
                title=f"Import {row['filename']}"[:140] + f" · batch {number}", items=items
            ),
            source="capture_text",
            proposal_id=item_id(row["id"], f"batch:{number}"),
        ),
        handle_stage,
    )
    change_set: ChangeSetOut = staged.value
    entry = {
        "change_set_id": str(change_set.id),
        "keys": {str(i.id): keys[i.id] for i in change_set.items if i.id in keys},
    }
    await _save(ctx, row["id"], row["version"], staged=[*row["staged"], entry])
    return change_set


async def _apply_all(ctx: WorkspaceContext, change_set: ChangeSetOut) -> list[Task]:
    """Apply every item as the importer; an item the graph refuses is left out and becomes a
    task, and the rest is applied.

    A new record refused only because it may duplicate exactly one existing record is created
    anyway (the item is acknowledged through ``change_set.edit``, as a reviewer would) and gets
    a task to check whether the two are the same."""
    failed: list[Task] = []
    approve = [item.id for item in change_set.items]
    duplicates: dict[UUID, UUID] = {}  # create_node item -> the existing record it may duplicate
    for _ in range(2 * len(approve) + 1):
        current = await get_change_set(ctx, change_set.id)
        try:
            await dispatch(
                ctx,
                Apply(
                    id=current.id, body=ApplyIn(fingerprint=current.fingerprint, approve=approve)
                ),
                handle_apply,
            )
            # Items that depended on a refused one (its links, notes) are not applied either.
            applied = await get_change_set(ctx, change_set.id)
            blocked = set(applied.application.blocked) if applied.application else set()
            failed += await _duplicate_tasks(ctx, applied, duplicates)
            for item in applied.items:
                if item.id in blocked:
                    title = (
                        f"Add {_describe(item)} by hand: it depends on a record that wasn't created"
                    )
                    failed.append(Task(title[:200], item.source_span))
            return failed
        except DomainError as exc:
            refused = exc.extra.get("item_id")
            item = next((i for i in current.items if str(i.id) == refused), None)
            if item is None or item.id not in approve:
                raise
            other = _single_duplicate(exc, item)
            if other is not None:
                await _acknowledge(ctx, current, item.id)
                duplicates[item.id] = other
                continue
            reason = (exc.detail or "it was refused").rstrip(".")
            title = f"Add {_describe(item)} by hand: {reason}"[:200]
            failed.append(Task(title, item.source_span))
            approve = [i for i in approve if i != item.id]
    return failed


def _single_duplicate(exc: DomainError, item: ChangeItem) -> UUID | None:
    """The existing record a new record was refused for, when it is the only reason and names
    exactly one record."""
    if not (
        isinstance(exc, ConfirmationRequired)
        and exc.extra.get("code") == "possible_duplicate"
        and isinstance(item, AddNode)
        and not item.node.acknowledge_duplicates
    ):
        return None
    ids = exc.extra.get("conflicting_ids") or []
    return UUID(str(ids[0])) if len(ids) == 1 else None


async def _acknowledge(ctx: WorkspaceContext, current: ChangeSetOut, item_id: UUID) -> None:
    """Edit the staged item to create the record anyway (the same edit a reviewer makes)."""
    items = [
        i.model_copy(update={"node": i.node.model_copy(update={"acknowledge_duplicates": True})})
        if isinstance(i, AddNode) and i.id == item_id
        else i
        for i in current.items
    ]
    await dispatch(
        ctx,
        Edit(id=current.id, body=EditIn(fingerprint=current.fingerprint, items=items)),
        handle_edit,
    )


async def _duplicate_tasks(
    ctx: WorkspaceContext, applied: ChangeSetOut, duplicates: dict[UUID, UUID]
) -> list[Task]:
    """A same_records task for each record created despite a possible duplicate: the new record
    (related) and the existing one (other)."""
    if not duplicates or applied.application is None or ctx.workspace_id is None:
        return []
    created = {
        item_id: effect.id
        for item_id, effect in zip(
            applied.application.applied, applied.application.effects, strict=False
        )
        if effect.kind == "node"
    }
    pairs = {item: (created[item], other) for item, other in duplicates.items() if item in created}
    if not pairs:
        return []
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        rows = await session.execute(
            text(
                "SELECT n.id, n.display_name, t.label FROM node n JOIN node_type t "
                "ON t.workspace_id = n.workspace_id AND t.id = n.node_type_id "
                "WHERE n.workspace_id = :ws AND n.id = ANY(:ids) AND n.lifecycle = 'active'"
            ),
            {"ws": ctx.workspace_id, "ids": [i for pair in pairs.values() for i in pair]},
        )
        names = {r.id: (r.display_name, r.label) for r in rows}
    spans = {item.id: item.source_span for item in applied.items}
    tasks: list[Task] = []
    for item, (new, other) in pairs.items():
        if new not in names or other not in names:
            continue
        title = question_task_title(names[new][0], names[other][0], names[new][1])
        tasks.append(
            Task(title, spans.get(item), kind="same_records", other_id=other, related_id=new)
        )
    return tasks


def _describe(item: ChangeItem) -> str:
    if item.action == "create_node":
        return item.node.display_name or "a record"
    if item.action == "create_opportunity":
        return item.display_name
    if item.action == "create_relationship":
        return "a link from the file"
    if item.action == "create_client_entry":
        return f"the client entry {item.title}"
    return "a change from the file"


async def _link_me(ctx: WorkspaceContext, proposal: SchemaProposal, state: dict[str, Any]) -> None:
    """Link the importer to their node, so the import's tasks are assigned to them. If that is
    refused (say another member already chose that person), the tasks stay unassigned."""
    workspace = await get_workspace(ctx)
    me = state.get("me")
    if workspace.self_node is not None or me is None or ctx.workspace_id is None:
        return
    node_id: UUID | None = None
    if me != "new":
        type_key = next(
            (n.existing_key for n in proposal.node_types if n.ref == state.get("me_ref")), None
        )
        existing, _ = await _snapshot(ctx)
        wanted = loose_key(state.get("me_name") or "")
        node_id = next(
            (
                n.id
                for n in existing
                if n.type_key == type_key and loose_key(n.display_name) == wanted
            ),
            None,
        )
    else:
        people = [t for t in (await _ontology(ctx))[0] if t.has_power_interest]
        if not people:
            return
        async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
            member = await fetch_member(session, ctx.workspace_id, ctx.user_id)
            role = await session.execute(
                text("SELECT role FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
                {"ws": ctx.workspace_id, "uid": ctx.user_id},
            )
        team = [workspace.team_group] if workspace.team_group else []
        # The team group's category applies to the people type (added for an administrator);
        # otherwise the importer's node is created without it rather than refused.
        await widen_categories(ctx, str(role.scalar_one()), [], [(g, people[0].key) for g in team])
        if team and not await _group_applies(ctx, team[0], people[0].id):
            team = []
        # Required fields the importer hasn't given yet: saved as a draft.
        draft = any(p.required_for_complete for p in people[0].properties)
        created = await dispatch(
            ctx,
            CreateNode(
                node_type_key=people[0].key,
                display_name=member.display_name[:200],
                groups=team,
                mode="draft" if draft else "active",
                acknowledge_duplicates=True,
            ),
            handle_create_node,
        )
        node_id = created.value.id
    if node_id is not None:
        try:
            await dispatch(ctx, LinkSelfNode(node_id=node_id), handle_link_self_node)
        except DomainError:
            return


async def _group_applies(ctx: WorkspaceContext, label: str, type_id: UUID) -> bool:
    assert ctx.workspace_id is not None
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        found = (
            await session.execute(
                text(
                    "SELECT CAST(:nt AS uuid) = ANY(c.node_type_ids) FROM node_group g "
                    "JOIN group_category c ON c.workspace_id = g.workspace_id "
                    "AND c.id = g.category_id WHERE g.workspace_id = :ws "
                    "AND lower(g.name) = lower(:label)"
                ),
                {"ws": ctx.workspace_id, "nt": type_id, "label": label},
            )
        ).scalar_one_or_none()
    return bool(found)


async def _add_tasks(ctx: WorkspaceContext, run_id: UUID, tasks: list[Task]) -> None:
    """Tasks for what the import could not do, assigned to the importer when known."""
    workspace = await get_workspace(ctx)
    existing, _ = await _snapshot(ctx)
    by_id = {n.id: n for n in existing}
    by_name: dict[tuple[str, str], list[ExistingNode]] = {}
    for n in existing:
        by_name.setdefault((n.type_key, loose_key(n.display_name)), []).append(n)

    def named(ref: tuple[str, str] | None, other_than: UUID | None = None) -> ExistingNode | None:
        if ref is None:
            return None
        found = [n for n in by_name.get((ref[0], loose_key(ref[1])), []) if n.id != other_than]
        return found[0] if len(found) == 1 else None

    def node_ref(node: ExistingNode | None) -> ExistingRef | None:
        return ExistingRef(kind="node", id=node.id, version=node.version) if node else None

    assignee = None
    if workspace.self_node is not None:
        me = next((n for n in existing if n.id == workspace.self_node.id), None)
        if me is not None:
            assignee = ExistingRef(kind="node", id=me.id, version=me.version)
    items: list[ChangeItem] = []
    keys: dict[UUID, str] = {}
    seen: set[str] = set()
    row = await _row(ctx, run_id)
    done = {key for entry in row["staged"] for key in entry["keys"].values()}
    # One task per title; an actionable version wins over a plain one (a question can be found
    # both before and while creating).
    best: dict[str, Task] = {}
    for task in tasks:
        if task.span is None:
            continue
        if (
            task.title not in best
            or best[task.title].kind == "general"
            or (task.kind != "general" and best[task.title].related_id is None and task.related_id)
        ):
            best[task.title] = task
    for task in best.values():
        title, span = task.title, task.span
        if span is None or title in seen or f"task:{title}" in done:
            continue
        seen.add(title)
        related = (
            by_id.get(task.related_id) if task.related_id else named(task.about, task.other_id)
        )
        other = by_id.get(task.other_id) if task.other_id else named(task.other)
        if task.kind == "same_records" and (related is None or other is None or other == related):
            task = replace(task, kind="general")
        if task.kind == "missing_fields" and related is None:
            task = replace(task, kind="general")
        if task.kind == "add_dated" and task.draft is None:
            task = replace(task, kind="general")
        if task.kind == "add_dated":
            related = None  # the event or milestone doesn't exist yet
        identifier = item_id(run_id, f"task:{title}")
        items.append(
            AddTask(
                id=identifier,
                action="create_task",
                title=title,
                assignee=assignee,
                related=node_ref(related),
                kind=task.kind,
                other=node_ref(other) if task.kind == "same_records" else None,
                missing_keys=list(task.missing_keys) if task.kind == "missing_fields" else [],
                draft=task.draft if task.kind == "add_dated" else None,
                source_span=span,
                rationale="Missing from the imported file.",
            )
        )
        keys[identifier] = f"task:{title}"
    for start in range(0, len(items), 20):
        batch = items[start : start + 20]
        row = await _row(ctx, run_id)
        change_set = await _stage(ctx, row, batch, keys)
        if not await _apply_all(ctx, change_set):
            continue
        # A task the graph refused (say its record was archived meanwhile) is never dropped: it is
        # added again as a plain task with the same title.
        made = {task.title for task in await list_tasks(ctx)}
        plain: list[ChangeItem] = []
        for item in batch:
            if not isinstance(item, AddTask) or item.title in made:
                continue
            identifier = item_id(run_id, f"task-plain:{item.title}")
            plain.append(
                AddTask(
                    id=identifier,
                    action="create_task",
                    title=item.title,
                    assignee=item.assignee,
                    source_span=item.source_span,
                    rationale=item.rationale,
                )
            )
            keys[identifier] = f"task-plain:{item.title}"
        if plain:
            row = await _row(ctx, run_id)
            await _apply_all(ctx, await _stage(ctx, row, plain, keys))
