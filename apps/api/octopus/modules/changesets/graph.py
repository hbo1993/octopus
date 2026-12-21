"""Translate reviewed proposals into the same graph commands used by the manual UI."""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.changesets.deals import apply_deal_item, check_opportunity, undo_deal_item
from octopus.modules.changesets.schemas import (
    AddClientEntryItem,
    AddNode,
    AddNodeNote,
    AddOpportunity,
    AddRelationship,
    AddTask,
    ArchiveEffect,
    ChangeItem,
    Compensation,
    EditClientEntryItem,
    EditNodeFields,
    EditOpportunity,
    EditTaskStatus,
    Effect,
    ExistingNode,
    NodeFields,
    NodeRef,
    ReferenceLabels,
    RenameNode,
    RestoreClientEntry,
    RestoreName,
    RestoreNodeFields,
    RestoreOpportunity,
    RestoreRole,
    RestoreTask,
    RestoreValidity,
    SetRole,
    SetValidity,
)
from octopus.modules.client.service import (
    AddClientEntry,
    ArchiveClientEntry,
    ClientEntryIn,
    ClientEntryOut,
    ClientEntryUpdateIn,
    UpdateClientEntry,
    fetch_entry,
    handle_add_client_entry,
    handle_archive_client_entry,
    handle_update_client_entry,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch_reviewed
from octopus.modules.graph.channels import check_assignable_channel
from octopus.modules.graph.claims import UpdateClaim, handle_update_claim
from octopus.modules.graph.commands import (
    ArchiveNode,
    ArchiveRelationship,
    CreateNode,
    CreateRelationship,
    UpdateNode,
    UpdateRelationship,
    handle_archive_node,
    handle_archive_relationship,
    handle_create_node,
    handle_create_relationship,
    handle_update_node,
    handle_update_relationship,
)
from octopus.modules.graph.evidence import AttachEvidence, handle_attach_evidence
from octopus.modules.graph.groups import resolve_groups
from octopus.modules.graph.opportunity_details import OpportunityDetails
from octopus.modules.graph.queries import fetch_node, fetch_relationship
from octopus.modules.graph.rules import (
    Candidate,
    canonical,
    load_rules,
    overlapping_relationship_ids,
)
from octopus.modules.graph.schemas import (
    ClaimRef,
    ClaimType,
    NodeOut,
    PropertyValueOut,
    RelationshipOut,
)
from octopus.modules.graph.validity import to_columns
from octopus.modules.notes.service import (
    AddNote,
    ArchiveNote,
    NoteIn,
    NoteOut,
    handle_add_note,
    handle_archive_note,
)
from octopus.modules.ontology.compiler import (
    EmptyInput,
    NoneInput,
    PropertyInput,
    ValueInput,
    get_compiled,
)
from octopus.modules.ontology.queries import fetch_node_type
from octopus.modules.tasks.service import TaskOut, fetch_task
from octopus.platform.errors import (
    ConfirmationRequired,
    NotFound,
    ValidationFailed,
    VersionConflict,
)


def node_refs(item: ChangeItem) -> list[NodeRef]:
    if isinstance(item, AddTask):
        return [ref for ref in (item.assignee, item.related, item.other) if ref is not None]
    if isinstance(item, AddOpportunity):
        refs = [*item.champion, *item.economic_buyer]
        if item.suggestion:
            refs.append(item.suggestion.topic)
            if item.suggestion.sponsor:
                refs.append(item.suggestion.sponsor)
        return refs
    if isinstance(item, EditOpportunity):
        return [item.node, *item.champion, *item.economic_buyer]
    if isinstance(item, AddRelationship):
        return [ref for ref in (item.source, item.target, item.context) if ref is not None]
    if isinstance(item, (RenameNode, SetRole, EditNodeFields, AddNodeNote)):
        return [item.node]
    return []


async def validate_proposed_items(
    session: AsyncSession,
    ws: UUID,
    items: list[ChangeItem],
) -> None:
    """Resolve what an add item names: its groups, its node type or its relationship type
    (``NotFound`` when the type does not exist)."""
    for item in items:
        if isinstance(item, AddNode):
            await resolve_groups(session, ws, item.node.groups)
            found = (
                await session.execute(
                    text("SELECT 1 FROM node_type WHERE workspace_id = :ws AND key = :key"),
                    {"ws": ws, "key": item.node.node_type_key},
                )
            ).scalar_one_or_none()
        elif isinstance(item, AddRelationship):
            found = (
                await session.execute(
                    text("SELECT 1 FROM relationship_type WHERE workspace_id = :ws AND key = :key"),
                    {"ws": ws, "key": item.relationship_type_key},
                )
            ).scalar_one_or_none()
        else:
            continue
        if found is None:
            raise NotFound()


async def inspect_references(
    session: AsyncSession,
    ws: UUID,
    items: list[ChangeItem],
    *,
    preview: bool = False,
) -> ReferenceLabels:
    nodes: dict[UUID, NodeOut] = {}
    relationships: dict[UUID, RelationshipOut] = {}
    opportunities: dict[UUID, OpportunityDetails] = {}
    tasks: dict[UUID, TaskOut] = {}
    client_entries: dict[UUID, ClientEntryOut] = {}
    for item in items:
        for ref in node_refs(item):
            if isinstance(ref, ExistingNode):
                if ref.id not in nodes:
                    nodes[ref.id] = await fetch_node(session, ws, ref.id)
                if nodes[ref.id].version != ref.version:
                    raise VersionConflict("An entity in this proposal has changed.")
        if isinstance(item, SetValidity):
            rel = relationships.get(item.relationship_id)
            if rel is None:
                rel = relationships[item.relationship_id] = await fetch_relationship(
                    session, ws, item.relationship_id
                )
            if rel.version != item.version:
                raise VersionConflict("A relationship in this proposal has changed.")
        if isinstance(item, EditOpportunity):
            opportunities[item.node.id] = await check_opportunity(session, ws, item)
        if isinstance(item, EditTaskStatus):
            task = await fetch_task(session, ws, item.task_id)
            if task.version != item.version:
                raise VersionConflict("A task in this proposal has changed.")
            tasks[task.id] = task
        if isinstance(item, EditClientEntryItem):
            entry = await fetch_entry(session, ws, item.entry_id)
            if entry.version != item.version:
                raise VersionConflict("A client entry in this proposal has changed.")
            if entry.archived:
                raise ValidationFailed(
                    "This client entry was removed.", code="client_entry_archived"
                )
            client_entries[entry.id] = entry
    node_fields: dict[UUID, NodeFields] = {}
    for item in items:
        if isinstance(item, SetRole):
            node = nodes[item.node.id]
            node_type = await fetch_node_type(session, ws, node.type.id)
            prop = next((p for p in node_type.properties if p.key == "role"), None)
            if prop is None or prop.datatype not in ("short_text", "long_text") or prop.is_temporal:
                raise ValidationFailed(
                    "This entity type needs a non-temporal text property with the key role."
                )
        elif isinstance(item, EditNodeFields):
            node = nodes[item.node.id]
            await _validate_node_fields(session, ws, node, item)
            node_fields[node.id] = _previous_node_fields(node, item)
    labels = ReferenceLabels(
        nodes={key: node.display_name for key, node in nodes.items()},
        relationships={
            key: f"{rel.source.display_name} · {rel.label_from_source} · {rel.target.display_name}"
            for key, rel in relationships.items()
        },
        relationship_validities={key: rel.validity for key, rel in relationships.items()},
        role_values={
            item.node.id: _property_input(nodes[item.node.id].properties.get("role"))
            for item in items
            if isinstance(item, SetRole)
        },
        node_fields=node_fields,
        opportunities=opportunities,
        tasks=tasks,
        client_entries=client_entries,
    )
    if preview:
        labels.overlapping_relationships = await _preview_overlaps(session, ws, items)
    return labels


def _property_input(value: PropertyValueOut | None) -> PropertyInput | None:
    if value is None:
        return None
    if value.state == "empty":
        return EmptyInput(state="empty")
    if value.state == "none":
        return NoneInput(state="none")
    return ValueInput(state="value", value=value.value)


def _previous_node_fields(node: NodeOut, item: EditNodeFields) -> NodeFields:
    return NodeFields(
        display_name=node.display_name if item.display_name is not None else None,
        groups=node.groups if item.groups is not None else None,
        power_interest=(node.power_interest or "clear")
        if item.power_interest is not None
        else None,
        event_status=node.event_status if item.event_status is not None else None,
        is_important=node.is_important if item.is_important is not None else None,
        event_channel_id=(node.event_channel_id or "clear")
        if item.event_channel_id is not None
        else None,
        milestone_status=node.milestone_status if item.milestone_status is not None else None,
        starts_on=node.starts_on if item.starts_on is not None else None,
        properties={key: _property_input(node.properties.get(key)) for key in item.properties},
    )


async def _validate_node_fields(
    session: AsyncSession, ws: UUID, node: NodeOut, item: EditNodeFields
) -> None:
    if node.lifecycle != "active":
        raise ValidationFailed("Choose an active entity.", code="node_archived")
    if item.groups is not None:
        await resolve_groups(session, ws, item.groups)
    node_type = await fetch_node_type(session, ws, node.type.id)
    if item.power_interest is not None and not node_type.has_power_interest:
        raise ValidationFailed(
            "This node type does not have power / interest.", code="power_interest_not_enabled"
        )
    if (
        item.event_status is not None or item.is_important or item.event_channel_id is not None
    ) and not node_type.is_event:
        raise ValidationFailed("This node type is not an event type.", code="event_not_enabled")
    if item.event_channel_id not in (None, "clear") and item.event_channel_id != (
        node.event_channel_id
    ):
        assert isinstance(item.event_channel_id, UUID)
        await check_assignable_channel(session, ws, item.event_channel_id)
    if item.milestone_status is not None and not node_type.is_milestone:
        raise ValidationFailed(
            "This node type is not a milestone type.", code="milestone_not_enabled"
        )
    if not item.properties:
        return
    by_key = {prop.key: prop for prop in node_type.properties}
    for key in item.properties:
        prop = by_key.get(key)
        if prop is None or prop.is_temporal or prop.datatype == "user_ref":
            raise ValidationFailed(
                "Choose a non-temporal attribute that does not reference a user."
            )
    compiled = await get_compiled(session, ws, node.type.id)
    compiled.validate_inputs(
        {
            key: value.model_dump() if value is not None else None
            for key, value in item.properties.items()
        },
        existing={key: value.value for key, value in node.properties.items()},
    )


async def _preview_overlaps(
    session: AsyncSession, ws: UUID, items: list[ChangeItem]
) -> dict[UUID, list[UUID]]:
    overlaps: dict[UUID, list[UUID]] = {}
    for item in items:
        if not isinstance(item, AddRelationship) or any(
            not isinstance(ref, ExistingNode) for ref in node_refs(item)
        ):
            continue
        policy = await load_rules(session, ws, key=item.relationship_type_key)
        source, target = canonical(policy, item.source.id, item.target.id)
        ids = await overlapping_relationship_ids(
            session,
            ws,
            policy,
            Candidate(
                source, target, item.context.id if item.context else None, to_columns(item.validity)
            ),
        )
        if ids:
            overlaps[item.id] = ids
    return overlaps


def _resolve(ref: NodeRef, temporary: dict[UUID, UUID]) -> UUID:
    return ref.id if isinstance(ref, ExistingNode) else temporary[ref.id]


def _check_duplicates(rel: RelationshipOut, acknowledged: bool) -> None:
    if not acknowledged and rel.possible_duplicate_ids:
        raise ConfirmationRequired(
            "Review the overlapping relationships before approving this change.",
            code="possible_duplicate_relationship",
            conflicting_ids=[str(i) for i in rel.possible_duplicate_ids],
        )


async def _set_role_claim_type(
    session: AsyncSession, ctx: WorkspaceContext, source: str, node: NodeOut, claim_type: ClaimType
) -> int:
    prop = node.properties["role"]
    if prop.claim.claim_type == claim_type:
        return node.version
    result = await dispatch_reviewed(
        session,
        ctx,
        UpdateClaim(
            target=ClaimRef(kind="property_value", id=prop.id),
            expected_version=node.version,
            claim_type=claim_type,
        ),
        handle_update_claim,
        source=source,
    )
    return result.value.owner_version


async def _attach_capture_quote(
    session: AsyncSession,
    ctx: WorkspaceContext,
    source: str,
    item: ChangeItem,
    target: ClaimRef,
) -> None:
    if ctx.claim_origin not in ("ai_extracted", "ai_inferred") or not item.source_span:
        return
    for span in [item.source_span, *item.supporting_spans]:
        await dispatch_reviewed(
            session,
            ctx,
            AttachEvidence(
                target=target,
                source_type="meeting_record",
                title="Meeting note excerpt",
                body=span.quote,
            ),
            handle_attach_evidence,
            source=source,
        )


async def apply_item(
    session: AsyncSession,
    ctx: WorkspaceContext,
    source: str,
    item: ChangeItem,
    temporary: dict[UUID, UUID],
) -> tuple[Effect, Compensation | None]:
    ws = ctx.workspace_id
    assert ws is not None
    if isinstance(item, AddOpportunity | EditOpportunity | AddTask | EditTaskStatus):
        effect, inverse = await apply_deal_item(session, ctx, source, item, temporary)
        if isinstance(item, AddOpportunity):
            await _attach_capture_quote(
                session, ctx, source, item, ClaimRef(kind="node", id=effect.id)
            )
        return effect, inverse
    if isinstance(item, AddNode):
        cmd = CreateNode.model_validate(item.node.model_dump())
        result = await dispatch_reviewed(session, ctx, cmd, handle_create_node, source=source)
        node: NodeOut = result.value
        temporary[item.id] = node.id
        await _attach_capture_quote(session, ctx, source, item, ClaimRef(kind="node", id=node.id))
        return (
            Effect(kind="node", id=node.id, version=node.version),
            ArchiveEffect(kind="node", id=node.id, version=node.version),
        )

    if isinstance(item, AddClientEntryItem):
        added = await dispatch_reviewed(
            session,
            ctx,
            AddClientEntry(
                body=ClientEntryIn(title=item.title, body=item.body, claim_type=item.claim_type)
            ),
            handle_add_client_entry,
            source=source,
        )
        entry: ClientEntryOut = added.value
        return (
            Effect(kind="client_entry", id=entry.id, version=entry.version),
            ArchiveEffect(kind="client_entry", id=entry.id, version=entry.version),
        )

    if isinstance(item, EditClientEntryItem):
        before = await fetch_entry(session, ws, item.entry_id)
        edited = await dispatch_reviewed(
            session,
            ctx,
            UpdateClientEntry(
                entry_id=item.entry_id,
                body=ClientEntryUpdateIn(
                    title=item.title,
                    body=item.body,
                    claim_type=item.claim_type,
                    expected_version=item.version,
                ),
            ),
            handle_update_client_entry,
            source=source,
        )
        after: ClientEntryOut = edited.value
        return (
            Effect(kind="client_entry", id=after.id, version=after.version),
            RestoreClientEntry(
                kind="client_entry",
                id=after.id,
                version=after.version,
                title=before.title,
                body=before.body,
                claim_type=before.claim_type,
            ),
        )

    if isinstance(item, AddNodeNote):
        result = await dispatch_reviewed(
            session,
            ctx,
            AddNote(
                node_id=_resolve(item.node, temporary),
                body=NoteIn(
                    body=item.body,
                    claim_type=item.claim_type,
                    personal=item.personal,
                    important=item.important,
                ),
            ),
            handle_add_note,
            source=source,
        )
        note: NoteOut = result.value
        return (
            Effect(kind="note", id=note.id, version=note.version),
            ArchiveEffect(kind="note", id=note.id, version=note.version),
        )

    if isinstance(item, AddRelationship):
        cmd = CreateRelationship(
            relationship_type_key=item.relationship_type_key,
            source_id=_resolve(item.source, temporary),
            target_id=_resolve(item.target, temporary),
            context_node_id=_resolve(item.context, temporary) if item.context else None,
            validity=item.validity,
            claim=item.claim,
        )
        result = await dispatch_reviewed(
            session, ctx, cmd, handle_create_relationship, source=source
        )
        rel: RelationshipOut = result.value
        _check_duplicates(rel, item.acknowledge_duplicates)
        await _attach_capture_quote(
            session, ctx, source, item, ClaimRef(kind="relationship", id=rel.id)
        )
        return (
            Effect(kind="relationship", id=rel.id, version=rel.version),
            ArchiveEffect(kind="relationship", id=rel.id, version=rel.version),
        )

    if isinstance(item, RenameNode):
        before = await fetch_node(session, ws, item.node.id)
        cmd = UpdateNode(
            node_id=item.node.id,
            expected_version=item.node.version,
            display_name=item.display_name,
            mode="draft" if before.saved_as_draft else "active",
        )
        result = await dispatch_reviewed(session, ctx, cmd, handle_update_node, source=source)
        node = result.value
        return (
            Effect(kind="node", id=node.id, version=node.version),
            RestoreName(
                kind="node",
                id=node.id,
                version=node.version,
                display_name=before.display_name,
                saved_as_draft=before.saved_as_draft,
            )
            if result.audit
            else None,
        )

    if isinstance(item, SetRole):
        before = await fetch_node(session, ws, item.node.id)
        previous = before.properties.get("role")
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateNode(
                node_id=before.id,
                expected_version=item.node.version,
                properties={"role": ValueInput(state="value", value=item.role)},
                mode="draft" if before.saved_as_draft else "active",
            ),
            handle_update_node,
            source=source,
        )
        node = result.value
        if not result.audit:
            return Effect(kind="node", id=node.id, version=node.version), None
        version = await _set_role_claim_type(session, ctx, source, node, "observation")
        await _attach_capture_quote(
            session,
            ctx,
            source,
            item,
            ClaimRef(kind="property_value", id=node.properties["role"].id),
        )
        return Effect(kind="node", id=node.id, version=version), RestoreRole(
            kind="node",
            id=node.id,
            version=version,
            previous=_property_input(previous),
            claim_type=previous.claim.claim_type if previous else None,
            saved_as_draft=before.saved_as_draft,
        )

    if isinstance(item, EditNodeFields):
        before = await fetch_node(session, ws, item.node.id)
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateNode(
                node_id=before.id,
                expected_version=item.node.version,
                display_name=item.display_name,
                groups=item.groups,
                power_interest=item.power_interest,
                event_status=item.event_status,
                is_important=item.is_important,
                event_channel_id=item.event_channel_id,
                milestone_status=item.milestone_status,
                starts_on=item.starts_on,
                properties=item.properties,
                mode="draft" if before.saved_as_draft else "active",
            ),
            handle_update_node,
            source=source,
        )
        node = result.value
        return Effect(kind="node", id=node.id, version=node.version), (
            RestoreNodeFields(
                kind="node",
                id=node.id,
                version=node.version,
                saved_as_draft=before.saved_as_draft,
                **_previous_node_fields(before, item).model_dump(),
            )
            if result.audit
            else None
        )

    before_rel = await fetch_relationship(session, ws, item.relationship_id)
    cmd = UpdateRelationship(
        relationship_id=item.relationship_id, expected_version=item.version, validity=item.validity
    )
    result = await dispatch_reviewed(session, ctx, cmd, handle_update_relationship, source=source)
    rel = result.value
    return (
        Effect(kind="relationship", id=rel.id, version=rel.version),
        RestoreValidity(
            kind="relationship", id=rel.id, version=rel.version, validity=before_rel.validity
        )
        if result.audit
        else None,
    )


async def undo_item(
    session: AsyncSession,
    ctx: WorkspaceContext,
    item: Compensation,
) -> Effect:
    ws = ctx.workspace_id
    assert ws is not None
    if isinstance(item, RestoreOpportunity | RestoreTask):
        return await undo_deal_item(session, ctx, item)
    source = "change_set_undo"
    if isinstance(item, RestoreClientEntry):
        restored = await dispatch_reviewed(
            session,
            ctx,
            UpdateClientEntry(
                entry_id=item.id,
                body=ClientEntryUpdateIn(
                    title=item.title,
                    body=item.body,
                    claim_type=item.claim_type,
                    expected_version=item.version,
                ),
            ),
            handle_update_client_entry,
            source=source,
        )
        return Effect(kind="client_entry", id=item.id, version=restored.value.version)
    if item.kind == "client_entry":
        removed = await dispatch_reviewed(
            session,
            ctx,
            ArchiveClientEntry(entry_id=item.id, expected_version=item.version),
            handle_archive_client_entry,
            source=source,
        )
        return Effect(kind="client_entry", id=item.id, version=removed.value.version)
    if isinstance(item, RestoreName):
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateNode(
                node_id=item.id,
                expected_version=item.version,
                display_name=item.display_name,
                mode="draft" if item.saved_as_draft else "active",
            ),
            handle_update_node,
            source=source,
        )
    elif isinstance(item, RestoreNodeFields):
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateNode(
                node_id=item.id,
                expected_version=item.version,
                display_name=item.display_name,
                groups=item.groups,
                power_interest=item.power_interest,
                event_status=item.event_status,
                is_important=item.is_important,
                event_channel_id=item.event_channel_id,
                milestone_status=item.milestone_status,
                starts_on=item.starts_on,
                properties=item.properties,
                mode="draft" if item.saved_as_draft else "active",
            ),
            handle_update_node,
            source=source,
        )
    elif isinstance(item, RestoreRole):
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateNode(
                node_id=item.id,
                expected_version=item.version,
                properties={"role": item.previous},
                mode="draft" if item.saved_as_draft else "active",
            ),
            handle_update_node,
            source=source,
        )
        node = result.value
        version = (
            await _set_role_claim_type(session, ctx, source, node, item.claim_type)
            if item.claim_type
            else node.version
        )
        return Effect(kind="node", id=item.id, version=version)
    elif isinstance(item, RestoreValidity):
        result = await dispatch_reviewed(
            session,
            ctx,
            UpdateRelationship(
                relationship_id=item.id, expected_version=item.version, validity=item.validity
            ),
            handle_update_relationship,
            source=source,
        )
    elif item.kind == "note":
        archived = await dispatch_reviewed(
            session,
            ctx,
            ArchiveNote(note_id=item.id, expected_version=item.version),
            handle_archive_note,
            source=source,
        )
        return Effect(kind="note", id=item.id, version=archived.value.version)
    elif item.kind == "relationship":
        result = await dispatch_reviewed(
            session,
            ctx,
            ArchiveRelationship(relationship_id=item.id, expected_version=item.version),
            handle_archive_relationship,
            source=source,
        )
    else:
        # The workspace lock excludes normal graph writers. Edges already archived by this
        # compensation are safe. Leave later work untouched if any active edge still uses the node.
        if (
            await session.execute(
                text(
                    "SELECT EXISTS (SELECT 1 FROM relationship WHERE workspace_id = :ws "
                    "AND lifecycle = 'active' AND :id IN (source_id, target_id, context_node_id))"
                ),
                {"ws": ws, "id": item.id},
            )
        ).scalar_one():
            raise VersionConflict(
                "An active relationship still uses an entity created by this change set."
            )
        result = await dispatch_reviewed(
            session,
            ctx,
            ArchiveNode(node_id=item.id, expected_version=item.version),
            handle_archive_node,
            source=source,
        )
    return Effect(kind=item.kind, id=item.id, version=result.value.version)
