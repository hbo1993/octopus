"""Create graph: one click turns a reviewed import into the graph.

The importer reviews the types, records and client information once, then confirms. This
applies the schema and every record, link, client entry and note through the Change Set
engine (ADR-0004): each batch is staged and applied at once as the importer, so it stays in the
history and can be undone. Whatever the file leaves missing becomes a task for the importer
instead of a question: an event without a date, a required field, a possible duplicate, or an
item the graph refused. Tasks come last, once the importer is linked to their own node.
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StringConstraints

from octopus.modules.bootstrap.models import SchemaProposal, Span
from octopus.modules.bootstrap.plan import _span, item_id  # pyright: ignore[reportPrivateUsage]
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
    get_run,
    missing_tasks,
    preview_resolution,
    question_task_title,
)
from octopus.modules.bootstrap.values import loose_key
from octopus.modules.changesets.schemas import (
    AddTask,
    ApplyIn,
    ChangeItem,
    ChangeSetOut,
    SourceSpan,
    StageIn,
)
from octopus.modules.changesets.schemas import ExistingNode as ExistingRef
from octopus.modules.changesets.service import (
    Apply,
    Stage,
    get_change_set,
    handle_apply,
    handle_stage,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.commands import CreateNode, handle_create_node
from octopus.modules.workspaces.commands import LinkSelfNode, handle_link_self_node
from octopus.modules.workspaces.queries import fetch_member, get_workspace
from octopus.platform.db import workspace_session
from octopus.platform.errors import (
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


# A task to add: its title, the passage it comes from, and the record it's about (by type
# key and name), once that record exists.
type Task = tuple[str, SourceSpan | None, tuple[str, str] | None]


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
            found: list[Task] = []
            for q in open_questions:
                label = _type_label(proposal, q.type_ref)
                title = question_task_title(q.name, q.other_name, label)
                found.append((title, _span(q.span), None))
            await _remember(ctx, run_id, found)
            tasks += found
            row = await _row(ctx, run_id)
            decisions = {**row["decisions"], **{q.id: "different" for q in open_questions}}
            await _save(ctx, run_id, row["version"], decisions=decisions)
            continue
        if not plan.items:
            break
        change_set = await _stage(ctx, row, plan.items, plan.keys)
        found = await _apply_all(ctx, change_set)
        await _remember(ctx, run_id, found)
        tasks += found
    else:
        raise VersionConflict("Create graph stopped early. Click Create graph again to continue.")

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
    }


def _task_from_json(task: dict[str, Any]) -> Task:
    span = SourceSpan.model_validate(task["span"]) if task["span"] else None
    about = (task["about"][0], task["about"][1]) if task["about"] else None
    return (task["title"], span, about)


async def _remember(ctx: WorkspaceContext, run_id: UUID, found: list[Task]) -> None:
    """Keep the tasks found while creating, so a resumed Create graph still adds them."""
    if not found:
        return
    row = await _row(ctx, run_id)
    state = row["create_state"]
    saved = [
        {
            "title": title,
            "span": span.model_dump(mode="json") if span else None,
            "about": list(about) if about else None,
        }
        for title, span, about in found
    ]
    await _save(
        ctx, run_id, row["version"], create_state={**state, "tasks": state["tasks"] + saved}
    )


def _from_need(need: dict[str, Any], type_keys: dict[str, str]) -> Task:
    about = None
    if need["record"] is not None and need["type_ref"] in type_keys:
        about = (type_keys[need["type_ref"]], need["record"])
    return (need["title"], _span(Span.model_validate(need["span"])), about)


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
    task, and the rest is applied."""
    failed: list[Task] = []
    approve = [item.id for item in change_set.items]
    for _ in range(len(approve) + 1):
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
            for item in applied.items:
                if item.id in blocked:
                    title = (
                        f"Add {_describe(item)} by hand: it depends on a record that wasn't created"
                    )
                    failed.append((title[:200], item.source_span, None))
            return failed
        except DomainError as exc:
            refused = exc.extra.get("item_id")
            item = next((i for i in current.items if str(i.id) == refused), None)
            if item is None or item.id not in approve:
                raise
            reason = (exc.detail or "it was refused").rstrip(".")
            title = f"Add {_describe(item)} by hand: {reason}"[:200]
            failed.append((title, item.source_span, None))
            approve = [i for i in approve if i != item.id]
    return failed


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
        # Required fields the importer hasn't given yet: saved as a draft.
        draft = any(p.required_for_complete for p in people[0].properties)
        created = await dispatch(
            ctx,
            CreateNode(
                node_type_key=people[0].key,
                display_name=member.display_name[:200],
                groups=[workspace.team_group] if workspace.team_group else [],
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


async def _add_tasks(ctx: WorkspaceContext, run_id: UUID, tasks: list[Task]) -> None:
    """Tasks for what the import could not do, assigned to the importer when known."""
    workspace = await get_workspace(ctx)
    existing, _ = await _snapshot(ctx)
    by_name = {(n.type_key, loose_key(n.display_name)): n for n in existing}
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
    for title, span, about in tasks:
        if span is None or title in seen or f"task:{title}" in done:
            continue
        seen.add(title)
        related = by_name.get((about[0], loose_key(about[1]))) if about else None
        identifier = item_id(run_id, f"task:{title}")
        items.append(
            AddTask(
                id=identifier,
                action="create_task",
                title=title,
                assignee=assignee,
                related=ExistingRef(kind="node", id=related.id, version=related.version)
                if related
                else None,
                source_span=span,
                rationale="Missing from the imported file.",
            )
        )
        keys[identifier] = f"task:{title}"
    for start in range(0, len(items), 20):
        row = await _row(ctx, run_id)
        change_set = await _stage(ctx, row, items[start : start + 20], keys)
        await _apply_all(ctx, change_set)
