"""Translate approved opportunity and task items into their manual workflow commands."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.changesets.schemas import (
    AddOpportunity,
    AddTask,
    ArchiveEffect,
    Compensation,
    EditOpportunity,
    EditTaskStatus,
    Effect,
    NodeRef,
    RestoreOpportunity,
    RestoreTask,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch_reviewed
from octopus.modules.graph.opportunities import require_opportunity
from octopus.modules.graph.opportunity_details import (
    CreateOpportunity,
    OpportunityCreateIn,
    OpportunityDetails,
    OpportunityUpdateIn,
    UpdateOpportunity,
    fetch_opportunity,
    handle_create_opportunity,
    handle_update_opportunity,
)
from octopus.modules.graph.schemas import ClaimIn
from octopus.modules.tasks.service import (
    CreateTask,
    TaskInput,
    TaskUpdateIn,
    UpdateTask,
    fetch_task,
    handle_create_task,
    handle_update_task,
)
from octopus.platform.errors import VersionConflict


def _id(ref: NodeRef, temporary: dict[UUID, UUID]) -> UUID:
    return temporary[ref.id] if ref.kind == "temporary" else ref.id


async def check_opportunity(
    session: AsyncSession, ws: UUID, item: EditOpportunity
) -> OpportunityDetails:
    await require_opportunity(session, ws, item.node.id)
    current = await fetch_opportunity(session, ws, item.node.id)
    if (
        current.version != item.expected_version
        or current.node_version != item.node.version
        or {entry.id for entry in current.champion} != set(item.previous_champion)
        or {entry.id for entry in current.economic_buyer} != set(item.previous_economic_buyer)
    ):
        raise VersionConflict("This opportunity changed. Review a new proposal.")
    return current


def _opportunity_restore(
    before: OpportunityDetails, after: OpportunityDetails
) -> RestoreOpportunity:
    return RestoreOpportunity(
        kind="node",
        id=after.id,
        version=after.node_version,
        body=OpportunityUpdateIn(
            display_name=before.display_name,
            notes=before.notes,
            champion=[entry.id for entry in before.champion],
            economic_buyer=[entry.id for entry in before.economic_buyer],
            expected_version=after.version,
            expected_node_version=after.node_version,
            previous_champion=[entry.id for entry in after.champion],
            previous_economic_buyer=[entry.id for entry in after.economic_buyer],
        ),
    )


async def apply_deal_item(
    session: AsyncSession,
    ctx: WorkspaceContext,
    source: str,
    item: AddOpportunity | EditOpportunity | AddTask | EditTaskStatus,
    temporary: dict[UUID, UUID],
) -> tuple[Effect, Compensation | None]:
    ws = ctx.workspace_id
    assert ws is not None
    if isinstance(item, AddOpportunity | EditOpportunity):
        opportunity = OpportunityCreateIn(
            display_name=item.display_name,
            notes=item.notes,
            champion=[_id(ref, temporary) for ref in item.champion],
            economic_buyer=[_id(ref, temporary) for ref in item.economic_buyer],
        )
        if isinstance(item, AddOpportunity):
            result = await dispatch_reviewed(
                session,
                ctx,
                CreateOpportunity(
                    body=opportunity,
                    claim=ClaimIn(claim_type="proposal") if item.suggestion else None,
                ),
                handle_create_opportunity,
                source=source,
            )
            created: OpportunityDetails = result.value
            temporary[item.id] = created.id
            return (
                Effect(kind="node", id=created.id, version=created.node_version),
                ArchiveEffect(kind="node", id=created.id, version=created.node_version),
            )
        before = await check_opportunity(session, ws, item)
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateOpportunity(
                opportunity_id=item.node.id,
                body=OpportunityUpdateIn(
                    **opportunity.model_dump(exclude={"acknowledge_duplicates", "starts_on"}),
                    expected_version=item.expected_version,
                    expected_node_version=item.node.version,
                    previous_champion=item.previous_champion,
                    previous_economic_buyer=item.previous_economic_buyer,
                ),
            ),
            handle_update_opportunity,
            source=source,
        )
        updated: OpportunityDetails = result.value
        return (
            Effect(kind="node", id=updated.id, version=updated.node_version),
            _opportunity_restore(before, updated),
        )

    if isinstance(item, AddTask):
        body = TaskInput(
            title=item.title,
            due_on=item.due_on,
            assignee_id=_id(item.assignee, temporary) if item.assignee else None,
            related_node_id=_id(item.related, temporary) if item.related else None,
        )
        result = await dispatch_reviewed(
            session,
            ctx,
            CreateTask(
                body=body,
                kind=item.kind,
                other_node_id=_id(item.other, temporary) if item.other else None,
                missing_keys=item.missing_keys,
                draft=item.draft,
            ),
            handle_create_task,
            source=source,
        )
        task = result.value
        undo = TaskUpdateIn(
            **body.model_dump(exclude={"status"}), status="archived", expected_version=task.version
        )
    else:
        old = await fetch_task(session, ws, item.task_id)
        fields = old.model_dump(include=set(TaskInput.model_fields))
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateTask(
                task_id=item.task_id,
                body=TaskUpdateIn.model_validate(
                    fields | {"status": item.status, "expected_version": item.version}
                ),
            ),
            handle_update_task,
            source=source,
        )
        task = result.value
        undo = TaskUpdateIn(**fields, expected_version=task.version)
    return Effect(kind="task", id=task.id, version=task.version), (
        RestoreTask(kind="task", id=task.id, version=task.version, body=undo)
        if result.audit
        else None
    )


async def undo_deal_item(
    session: AsyncSession,
    ctx: WorkspaceContext,
    item: RestoreOpportunity | RestoreTask,
) -> Effect:
    if isinstance(item, RestoreOpportunity):
        opportunity = (
            await dispatch_reviewed(
                session,
                ctx,
                UpdateOpportunity(opportunity_id=item.id, body=item.body),
                handle_update_opportunity,
                source="change_set_undo",
            )
        ).value
        return Effect(kind="node", id=item.id, version=opportunity.node_version)
    task = (
        await dispatch_reviewed(
            session,
            ctx,
            UpdateTask(task_id=item.id, body=item.body),
            handle_update_task,
            source="change_set_undo",
        )
    ).value
    return Effect(kind="task", id=item.id, version=task.version)
