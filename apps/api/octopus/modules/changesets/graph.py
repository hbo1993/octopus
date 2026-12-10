"""Translate reviewed proposals into the same graph commands used by the manual UI."""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.changesets.schemas import (
    AddNode,
    AddRelationship,
    ArchiveEffect,
    ChangeItem,
    Compensation,
    Effect,
    ExistingNode,
    NodeRef,
    RenameNode,
    RestoreName,
    RestoreValidity,
    SetValidity,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch_reviewed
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
from octopus.modules.graph.queries import fetch_node, fetch_relationship
from octopus.modules.graph.schemas import Distribution, NodeOut, RelationshipOut
from octopus.platform.errors import (
    ConfirmationRequired,
    NotFound,
    ValidationFailed,
    VersionConflict,
)


def node_refs(item: ChangeItem) -> list[NodeRef]:
    if isinstance(item, AddRelationship):
        return [ref for ref in (item.source, item.target, item.context) if ref is not None]
    if isinstance(item, RenameNode):
        return [item.node]
    return []


async def proposed_distribution(
    session: AsyncSession,
    ws: UUID,
    items: list[ChangeItem],
) -> Distribution:
    """Protect proposals containing records and values with Internal Only defaults."""
    distribution: Distribution = "standard"
    for item in items:
        if isinstance(item, AddNode):
            default = (
                await session.execute(
                    text("""
                    SELECT nt.distribution_default = 'internal_only' OR EXISTS (
                        SELECT 1 FROM property_def p
                        WHERE p.workspace_id = :ws AND p.node_type_id = nt.id
                          AND p.key = ANY(CAST(:keys AS text[]))
                          AND p.distribution_default = 'internal_only'
                    )
                    FROM node_type nt WHERE nt.workspace_id = :ws AND nt.key = :key
                """),
                    {"ws": ws, "key": item.node.node_type_key, "keys": list(item.node.properties)},
                )
            ).scalar_one_or_none()
            requested = item.node.distribution
        elif isinstance(item, AddRelationship):
            default = (
                await session.execute(
                    text("""
                    SELECT distribution_default = 'internal_only' FROM relationship_type
                    WHERE workspace_id = :ws AND key = :key
                """),
                    {"ws": ws, "key": item.relationship_type_key},
                )
            ).scalar_one_or_none()
            requested = item.distribution
        else:
            continue
        if default is None:
            raise NotFound()
        if default or requested == "internal_only":
            distribution = "internal_only"
    return distribution


async def inspect_references(
    session: AsyncSession,
    ws: UUID,
    items: list[ChangeItem],
) -> tuple[Distribution, dict[UUID, str], dict[UUID, str]]:
    nodes: dict[UUID, NodeOut] = {}
    relationships: dict[UUID, RelationshipOut] = {}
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
    distribution = (
        "internal_only"
        if any(
            obj.claim.effective_distribution == "internal_only"
            for obj in [*nodes.values(), *relationships.values()]
        )
        else "standard"
    )
    return (
        distribution,
        {key: node.display_name for key, node in nodes.items()},
        {
            key: f"{rel.source.display_name} · {rel.label_from_source} · {rel.target.display_name}"
            for key, rel in relationships.items()
        },
    )


def _resolve(ref: NodeRef, temporary: dict[UUID, UUID]) -> UUID:
    return ref.id if isinstance(ref, ExistingNode) else temporary[ref.id]


def _check_duplicates(rel: RelationshipOut, acknowledged: bool) -> None:
    if not acknowledged and rel.possible_duplicate_ids:
        raise ConfirmationRequired(
            "Review the overlapping relationships before approving this change.",
            code="possible_duplicate_relationship",
            conflicting_ids=[str(i) for i in rel.possible_duplicate_ids],
        )


def _check_private_update(ctx: WorkspaceContext, record: Distribution) -> None:
    if ctx.derived_from == "internal_only" and record != "internal_only":
        raise ValidationFailed(
            "Mark this record Internal only before applying this change.",
            code="distribution_below_source",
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
    if isinstance(item, AddNode):
        cmd = CreateNode.model_validate(item.node.model_dump())
        result = await dispatch_reviewed(session, ctx, cmd, handle_create_node, source=source)
        node: NodeOut = result.value
        temporary[item.id] = node.id
        return (
            Effect(kind="node", id=node.id, version=node.version),
            ArchiveEffect(kind="node", id=node.id, version=node.version),
        )

    if isinstance(item, AddRelationship):
        cmd = CreateRelationship(
            relationship_type_key=item.relationship_type_key,
            source_id=_resolve(item.source, temporary),
            target_id=_resolve(item.target, temporary),
            context_node_id=_resolve(item.context, temporary) if item.context else None,
            validity=item.validity,
            claim=item.claim,
            distribution=item.distribution,
        )
        result = await dispatch_reviewed(
            session, ctx, cmd, handle_create_relationship, source=source
        )
        rel: RelationshipOut = result.value
        _check_duplicates(rel, item.acknowledge_duplicates)
        return (
            Effect(kind="relationship", id=rel.id, version=rel.version),
            ArchiveEffect(kind="relationship", id=rel.id, version=rel.version),
        )

    if isinstance(item, RenameNode):
        before = await fetch_node(session, ws, item.node.id)
        _check_private_update(ctx, before.claim.distribution)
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

    before_rel = await fetch_relationship(session, ws, item.relationship_id)
    _check_private_update(ctx, before_rel.claim.distribution)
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
    source = "change_set_undo"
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
