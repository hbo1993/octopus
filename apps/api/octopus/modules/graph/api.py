"""Graph routes. Reads need membership; writes go through the command bus (editor+)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request

from octopus.modules.commands.bus import dispatch
from octopus.modules.graph import queries
from octopus.modules.graph.channels import (
    CreateEventChannel,
    EventChannelIn,
    EventChannelOrderIn,
    EventChannelOut,
    EventChannelUpdateIn,
    ReorderEventChannels,
    UpdateEventChannel,
    create_event_channel,
    list_channels,
    reorder_event_channels,
    update_event_channel,
)
from octopus.modules.graph.claims import (
    ClaimRef,
    ReconfirmClaim,
    UpdateClaim,
    handle_reconfirm_claim,
    handle_update_claim,
)
from octopus.modules.graph.commands import (
    ArchiveNode,
    ArchiveRelationship,
    CreateNode,
    CreateRelationship,
    DeleteNode,
    DeleteRelationship,
    EndRelationship,
    RestoreNode,
    RestoreRelationship,
    UpdateNode,
    UpdateRelationship,
    handle_archive_node,
    handle_archive_relationship,
    handle_create_node,
    handle_create_relationship,
    handle_delete_node,
    handle_delete_relationship,
    handle_end_relationship,
    handle_restore_node,
    handle_restore_relationship,
    handle_update_node,
    handle_update_relationship,
)
from octopus.modules.graph.evidence import AttachEvidence, handle_attach_evidence, list_evidence
from octopus.modules.graph.groups import (
    CreateGroup,
    CreateGroupCategory,
    GroupCategoryIn,
    GroupCategoryOut,
    GroupCategoryUpdateIn,
    GroupCreateIn,
    GroupDefinitionIn,
    GroupDefinitionOut,
    GroupUpdateIn,
    UpdateGroup,
    UpdateGroupCategory,
    create_group,
    create_group_category,
    list_group_categories,
    list_groups,
    update_group,
    update_group_category,
)
from octopus.modules.graph.history import claim_history
from octopus.modules.graph.important import ImportantList, list_important
from octopus.modules.graph.milestones import MilestoneList, list_milestones
from octopus.modules.graph.opportunities import (
    MedpiccUpdate,
    SetMedpiccTags,
    get_medpicc_assignment,
    handle_set_medpicc_tags,
)
from octopus.modules.graph.opportunity_details import (
    CreateOpportunity,
    OpportunityCreateIn,
    OpportunityDetails,
    OpportunityUpdateIn,
    UpdateOpportunity,
    get_opportunity,
    handle_create_opportunity,
    handle_update_opportunity,
)
from octopus.modules.graph.replay import (
    ReplaySnapshot,
    ReplayTimeline,
    get_replay_snapshot,
    get_replay_timeline,
)
from octopus.modules.graph.schemas import (
    AttachEvidenceIn,
    ClaimChangeOut,
    ClaimHistory,
    ClaimKind,
    ClaimType,
    CreateNodeIn,
    CreateRelationshipIn,
    DeletedNodeOut,
    DeletedRelationshipOut,
    DeleteNodeIn,
    DeleteRelationshipIn,
    DuplicateCandidates,
    EndRelationshipIn,
    EvidenceList,
    EvidenceOut,
    GraphEdges,
    GraphPaths,
    LinkedEvents,
    MedpiccAssignment,
    Neighbourhood,
    NodeImpact,
    NodeOut,
    NodePage,
    NodeRelationshipOut,
    Origin,
    RelationshipOut,
    UpdateClaimIn,
    UpdateNodeIn,
    UpdateRelationshipIn,
    Verification,
)
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member
from octopus.platform.errors import ValidationFailed
from octopus.platform.http import parse_if_match
from octopus.platform.text import NoControl

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["graph"])

# NodeOut routes rely on per-field `exclude_if` (a property's value for empty/none,
# deprecated_option, ...) to omit absent optionals; nullable fields such as
# `claim.last_confirmed_at` (null = never) stay in the body.


# No response_model_exclude_none here: `next_cursor: null` is part of the page contract. The
# optional `properties` (and a value's absent optionals) drop themselves via `exclude_if`.
@router.get("/nodes")
async def list_nodes(
    ctx: Member,
    type: Annotated[str | None, Query(max_length=63), NoControl] = None,
    q: Annotated[
        str | None, Query(max_length=200, description="Match entity names or aliases."), NoControl
    ] = None,
    include_archived: Annotated[bool, Query()] = False,
    exclude_opportunities: bool = False,
    exclude_built_in: Annotated[
        bool, Query(description="Leave out records of event and milestone types.")
    ] = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    cursor: Annotated[str | None, Query(max_length=600), NoControl] = None,
    with_properties: Annotated[
        bool,
        Query(
            description=(
                "Add each item's active property values (`properties`). Requires `type`; "
                "otherwise 422 `type_required`."
            )
        ),
    ] = False,
    claim_type: Annotated[
        ClaimType | None, Query(description="Only nodes whose own claim has this claim type.")
    ] = None,
    verification: Annotated[
        Verification | None, Query(description="Only nodes with this verification.")
    ] = None,
    origin: Annotated[Origin | None, Query(description="Only nodes with this origin.")] = None,
) -> NodePage:
    return await queries.list_nodes(
        ctx,
        type_key=type,
        q=q,
        include_archived=include_archived,
        exclude_opportunities=exclude_opportunities,
        exclude_built_in=exclude_built_in,
        limit=limit,
        cursor=cursor,
        with_properties=with_properties,
        claim_type=claim_type,
        verification=verification,
        origin=origin,
    )


# Declared before /nodes/{node_id} so the literal segment is never parsed as a node ID.
@router.get("/nodes/possible-duplicates")
async def get_possible_duplicates(
    ctx: Member,
    type: Annotated[str, Query(max_length=63), NoControl],
    name: Annotated[str, Query(max_length=1000)],
    alias: Annotated[list[str] | None, Query(description="Repeatable, at most 20.")] = None,
) -> DuplicateCandidates:
    """Active entities of the type whose name or an alias has the same name key (case and
    spacing ignored) as `name` or an `alias`. An empty list means no match was found."""
    return await queries.possible_duplicates(ctx, type, name, alias or [])


@router.get("/nodes/{node_id}")
async def get_node(node_id: UUID, ctx: Member) -> NodeOut:
    return await queries.get_node(ctx, node_id)


@router.get("/milestones")
async def get_milestones(ctx: Member) -> MilestoneList:
    """Every active milestone with its status, owner, progress from linked events, next linked
    date and open dependencies, sorted by target date. Viewers can read it."""
    return await list_milestones(ctx)


@router.get("/timeline/important")
async def get_important(
    ctx: Member,
    start: Annotated[date | None, Query(alias="from")] = None,
    end: Annotated[date | None, Query(alias="to")] = None,
) -> ImportantList:
    """Important events (at their date) and important notes (at the day written), oldest first,
    for the replay timeline. Viewers can read it."""
    return await list_important(ctx, start, end)


@router.get("/events")
async def get_workspace_events(ctx: Member) -> LinkedEvents:
    """Every active event of the workspace (up to 500), upcoming plans first, then latest first.
    Viewers can read it."""
    return await queries.workspace_events(ctx)


@router.get("/nodes/{node_id}/events")
async def get_linked_events(
    node_id: UUID, ctx: Member, all_events: Annotated[bool, Query(alias="all")] = False
) -> LinkedEvents:
    """Events linked to a node: the first 5, or all of them (up to 500) with all=true."""
    return await queries.linked_events(ctx, node_id, all_events=all_events)


@router.get("/groups")
async def get_groups(ctx: Member) -> list[GroupDefinitionOut]:
    return await list_groups(ctx)


@router.post("/groups", status_code=201, dependencies=[CsrfProtected])
async def post_group(body: GroupCreateIn, ctx: Member) -> GroupDefinitionOut:
    definition = GroupDefinitionIn(name=body.name, orientation=body.orientation)
    cmd = CreateGroup(definition=definition, category_id=body.category_id)
    out: GroupDefinitionOut = (await dispatch(ctx, cmd, create_group)).value
    return out


@router.patch("/groups/{group_id}", dependencies=[CsrfProtected])
async def patch_group(
    group_id: UUID, body: GroupUpdateIn, request: Request, ctx: Member
) -> GroupDefinitionOut:
    cmd = UpdateGroup(
        group_id=group_id,
        expected_version=parse_if_match(request),
        definition=GroupDefinitionIn(name=body.name, orientation=body.orientation),
        category_id=body.category_id,
    )
    out: GroupDefinitionOut = (await dispatch(ctx, cmd, update_group)).value
    return out


@router.get("/group-categories")
async def get_group_categories(ctx: Member) -> list[GroupCategoryOut]:
    """Group categories with their values; the built-in Power & interest comes last."""
    return await list_group_categories(ctx)


@router.post("/group-categories", status_code=201, dependencies=[CsrfProtected])
async def post_group_category(body: GroupCategoryIn, ctx: Member) -> GroupCategoryOut:
    cmd = CreateGroupCategory(body=body)
    out: GroupCategoryOut = (await dispatch(ctx, cmd, create_group_category)).value
    return out


@router.patch("/group-categories/{category_id}", dependencies=[CsrfProtected])
async def patch_group_category(
    category_id: UUID, body: GroupCategoryUpdateIn, request: Request, ctx: Member
) -> GroupCategoryOut:
    cmd = UpdateGroupCategory(
        category_id=category_id, expected_version=parse_if_match(request), body=body
    )
    out: GroupCategoryOut = (await dispatch(ctx, cmd, update_group_category)).value
    return out


@router.get("/event-channels")
async def get_event_channels(ctx: Member) -> list[EventChannelOut]:
    """The workspace's event channels in order, archived ones included (flagged)."""
    return await list_channels(ctx)


@router.post("/event-channels", status_code=201, dependencies=[CsrfProtected])
async def post_event_channel(body: EventChannelIn, ctx: Member) -> EventChannelOut:
    """Add a channel (administrators)."""
    out: EventChannelOut = (
        await dispatch(ctx, CreateEventChannel(body=body), create_event_channel)
    ).value
    return out


@router.patch("/event-channels/{channel_id}", dependencies=[CsrfProtected])
async def patch_event_channel(
    channel_id: UUID, body: EventChannelUpdateIn, request: Request, ctx: Member
) -> EventChannelOut:
    """Rename, change the icon, archive or restore a channel (administrators). Events keep it."""
    cmd = UpdateEventChannel(
        channel_id=channel_id, expected_version=parse_if_match(request), body=body
    )
    out: EventChannelOut = (await dispatch(ctx, cmd, update_event_channel)).value
    return out


@router.put("/event-channel-order", dependencies=[CsrfProtected])
async def put_event_channel_order(body: EventChannelOrderIn, ctx: Member) -> list[EventChannelOut]:
    """Set the order of every channel (administrators)."""
    cmd = ReorderEventChannels(channel_ids=body.channel_ids)
    out: list[EventChannelOut] = (await dispatch(ctx, cmd, reorder_event_channels)).value
    return out


@router.post("/nodes", status_code=201, dependencies=[CsrfProtected])
async def create_node(body: CreateNodeIn, ctx: Member) -> NodeOut:
    cmd = CreateNode(
        node_type_key=body.node_type_key,
        starts_on=body.starts_on,
        display_name=body.display_name,
        participants=body.participants,
        properties=body.properties,
        mode=body.mode,
        aliases=body.aliases,
        groups=body.groups,
        power_interest=body.power_interest,
        event_status=body.event_status,
        is_important=body.is_important,
        event_channel_id=body.event_channel_id,
        milestone_status=body.milestone_status,
        claim=body.claim,
        property_validity=body.property_validity,
        acknowledge_duplicates=body.acknowledge_duplicates,
    )
    out: NodeOut = (await dispatch(ctx, cmd, handle_create_node)).value
    return out


@router.patch("/nodes/{node_id}", dependencies=[CsrfProtected])
async def update_node(node_id: UUID, body: UpdateNodeIn, request: Request, ctx: Member) -> NodeOut:
    cmd = UpdateNode(
        node_id=node_id,
        expected_version=parse_if_match(request),
        display_name=body.display_name,
        properties=body.properties,
        mode=body.mode,
        aliases=body.aliases,
        groups=body.groups,
        power_interest=body.power_interest,
        event_status=body.event_status,
        is_important=body.is_important,
        event_channel_id=body.event_channel_id,
        milestone_status=body.milestone_status,
        starts_on=body.starts_on,
        property_validity=body.property_validity,
    )
    out: NodeOut = (await dispatch(ctx, cmd, handle_update_node)).value
    return out


@router.post("/nodes/{node_id}/archive", dependencies=[CsrfProtected])
async def archive_node(node_id: UUID, request: Request, ctx: Member) -> NodeOut:
    cmd = ArchiveNode(node_id=node_id, expected_version=parse_if_match(request))
    out: NodeOut = (await dispatch(ctx, cmd, handle_archive_node)).value
    return out


@router.post("/nodes/{node_id}/restore", dependencies=[CsrfProtected])
async def restore_node(node_id: UUID, request: Request, ctx: Member) -> NodeOut:
    cmd = RestoreNode(node_id=node_id, expected_version=parse_if_match(request))
    out: NodeOut = (await dispatch(ctx, cmd, handle_restore_node)).value
    return out


@router.get("/nodes/{node_id}/impact")
async def get_node_impact(node_id: UUID, ctx: Member) -> NodeImpact:
    """Delete/archive preview: incident relationships, counts and the confirmation fingerprint."""
    return await queries.node_impact(ctx, node_id)


@router.post("/nodes/{node_id}/delete", dependencies=[CsrfProtected])
async def delete_node(
    node_id: UUID, request: Request, ctx: Member, body: DeleteNodeIn | None = None
) -> DeletedNodeOut:
    """Hard delete. Without `confirm_fingerprint`: 409 `confirmation_required`, code
    `preview_required`; with a fingerprint that no longer matches: code `preview_stale`."""
    cmd = DeleteNode(
        node_id=node_id,
        expected_version=parse_if_match(request),
        confirm_fingerprint=body.confirm_fingerprint if body else None,
    )
    out: DeletedNodeOut = (await dispatch(ctx, cmd, handle_delete_node)).value
    return out


@router.get("/relationships/{relationship_id}")
async def get_relationship(relationship_id: UUID, ctx: Member) -> RelationshipOut:
    return await queries.get_relationship(ctx, relationship_id)


@router.post("/relationships", status_code=201, dependencies=[CsrfProtected])
async def create_relationship(body: CreateRelationshipIn, ctx: Member) -> RelationshipOut:
    cmd = CreateRelationship(
        relationship_type_key=body.relationship_type_key,
        source_id=body.source_id,
        target_id=body.target_id,
        validity=body.validity,
        context_node_id=body.context_node_id,
        claim=body.claim,
    )
    out: RelationshipOut = (await dispatch(ctx, cmd, handle_create_relationship)).value
    return out


@router.patch("/relationships/{relationship_id}", dependencies=[CsrfProtected])
async def update_relationship(
    relationship_id: UUID, body: UpdateRelationshipIn, request: Request, ctx: Member
) -> RelationshipOut:
    """Correct validity and/or context in place (fields not sent are kept). Reruns the
    relationship rules (`cardinality_violation`, `duplicate_relationship`, ...)."""
    cmd = UpdateRelationship(
        relationship_id=relationship_id,
        expected_version=parse_if_match(request),
        **{name: getattr(body, name) for name in body.model_fields_set},
    )
    out: RelationshipOut = (await dispatch(ctx, cmd, handle_update_relationship)).value
    return out


@router.post("/relationships/{relationship_id}/delete", dependencies=[CsrfProtected])
async def delete_relationship(
    relationship_id: UUID, request: Request, ctx: Member, body: DeleteRelationshipIn | None = None
) -> DeletedRelationshipOut:
    """Hard delete for error correction (it was never true; to record that it stopped being
    true, end it instead). Without `confirm: true`: 409 `confirmation_required`, code
    `preview_required`."""
    cmd = DeleteRelationship(
        relationship_id=relationship_id,
        expected_version=parse_if_match(request),
        confirm=body.confirm if body else False,
    )
    out: DeletedRelationshipOut = (await dispatch(ctx, cmd, handle_delete_relationship)).value
    return out


@router.post("/relationships/{relationship_id}/archive", dependencies=[CsrfProtected])
async def archive_relationship(
    relationship_id: UUID, request: Request, ctx: Member
) -> RelationshipOut:
    cmd = ArchiveRelationship(
        relationship_id=relationship_id, expected_version=parse_if_match(request)
    )
    out: RelationshipOut = (await dispatch(ctx, cmd, handle_archive_relationship)).value
    return out


@router.post("/relationships/{relationship_id}/end", dependencies=[CsrfProtected])
async def end_relationship(
    relationship_id: UUID, body: EndRelationshipIn, request: Request, ctx: Member
) -> RelationshipOut:
    """It stopped being true: sets the validity's end in place. Not a delete and not an archive:
    the relationship stays active, in history and in as-of views."""
    cmd = EndRelationship(
        relationship_id=relationship_id,
        expected_version=parse_if_match(request),
        valid_to=body.valid_to,
    )
    out: RelationshipOut = (await dispatch(ctx, cmd, handle_end_relationship)).value
    return out


@router.post("/relationships/{relationship_id}/restore", dependencies=[CsrfProtected])
async def restore_relationship(
    relationship_id: UUID, request: Request, ctx: Member
) -> RelationshipOut:
    cmd = RestoreRelationship(
        relationship_id=relationship_id, expected_version=parse_if_match(request)
    )
    out: RelationshipOut = (await dispatch(ctx, cmd, handle_restore_relationship)).value
    return out


@router.patch("/claims/{kind}/{claim_id}", dependencies=[CsrfProtected])
async def update_claim(
    kind: ClaimKind, claim_id: UUID, body: UpdateClaimIn, request: Request, ctx: Member
) -> ClaimChangeOut:
    """Change the claim type and/or verification of a node,
    relationship or property value in place. `If-Match` is the owner's version (the node for
    node and property-value claims, the relationship for relationship claims). A superseded or
    archived value is 422 `claim_not_current`; an archived node `node_archived`; an archived
    relationship `relationship_archived`."""
    cmd = UpdateClaim(
        target=ClaimRef(kind=kind, id=claim_id),
        expected_version=parse_if_match(request),
        claim_type=body.claim_type,
        verification=body.verification,
        note=body.note,
    )
    out: ClaimChangeOut = (await dispatch(ctx, cmd, handle_update_claim)).value
    return out


@router.post("/claims/{kind}/{claim_id}/reconfirm", dependencies=[CsrfProtected])
async def reconfirm_claim(
    kind: ClaimKind, claim_id: UUID, request: Request, ctx: Member
) -> ClaimChangeOut:
    """Record that the claim still holds (`last_confirmed_at` = now). `If-Match` as for
    `PATCH`."""
    cmd = ReconfirmClaim(
        target=ClaimRef(kind=kind, id=claim_id), expected_version=parse_if_match(request)
    )
    out: ClaimChangeOut = (await dispatch(ctx, cmd, handle_reconfirm_claim)).value
    return out


@router.post("/evidence", status_code=201, dependencies=[CsrfProtected])
async def attach_evidence(body: AttachEvidenceIn, ctx: Member) -> EvidenceOut:
    """Attach one new evidence item to a node, relationship or property value (one evidence
    row and one link, atomically). Does not change the target's version."""
    cmd = AttachEvidence(
        target=body.target,
        source_type=body.source_type,
        title=body.title,
        body=body.body,
        reference=body.reference,
        observed_on=body.observed_on,
    )
    out: EvidenceOut = (await dispatch(ctx, cmd, handle_attach_evidence)).value
    return out


@router.get("/nodes/{node_id}/evidence")
async def list_node_evidence(node_id: UUID, ctx: Member) -> EvidenceList:
    """The node's evidence and its property values' (every lifecycle: `target.lifecycle`
    `superseded` marks evidence on a previous value), newest first, at most 200."""
    return await list_evidence(ctx, ClaimRef(kind="node", id=node_id))


@router.get("/relationships/{relationship_id}/evidence")
async def list_relationship_evidence(relationship_id: UUID, ctx: Member) -> EvidenceList:
    """The relationship's evidence, newest first, at most 200."""
    return await list_evidence(ctx, ClaimRef(kind="relationship", id=relationship_id))


@router.get("/nodes/{node_id}/history")
async def get_node_history(node_id: UUID, ctx: Member) -> ClaimHistory:
    """What the node and its property values said before (renames, superseded and cleared
    values, claim dimension changes), newest first, at most 200."""
    return await claim_history(ctx, ClaimRef(kind="node", id=node_id))


@router.get("/relationships/{relationship_id}/history")
async def get_relationship_history(relationship_id: UUID, ctx: Member) -> ClaimHistory:
    """The relationship's corrections, supersedes, end and claim dimension changes, newest
    first, at most 200."""
    return await claim_history(ctx, ClaimRef(kind="relationship", id=relationship_id))


@router.get("/nodes/{node_id}/relationships")
async def list_node_relationships(
    node_id: UUID,
    ctx: Member,
    include_archived: Annotated[bool, Query()] = False,
    as_of: Annotated[
        str | None,
        Query(
            pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
            description=(
                "One ISO day. Lists the active relationships whose business validity contains "
                "it, each with `as_of_certainty`. Rows with unknown bounds are included as "
                "`possible`. Not combinable with `include_archived` (`as_of_excludes_archived`)."
            ),
        ),
    ] = None,
) -> list[NodeRelationshipOut]:
    day: date | None = None
    if as_of is not None:
        try:
            day = date.fromisoformat(as_of)
        except ValueError:
            raise ValidationFailed(
                errors=[{"loc": ["query", "as_of"], "code": "invalid_date"}]
            ) from None
    return await queries.list_node_relationships(
        ctx, node_id, include_archived=include_archived, as_of=day
    )


@router.get("/graph/neighbourhood")
async def get_neighbourhood(
    ctx: Member,
    focus: UUID,
    depth: Annotated[int, Query(ge=1, le=2)] = 1,
    types: Annotated[str | None, Query(max_length=3200), NoControl] = None,
    limit: Annotated[int, Query(ge=1, le=300)] = 300,
    opportunity_id: UUID | None = None,
    medpicc_overview: bool = False,
    show_all: Annotated[
        bool,
        Query(
            description=(
                "After the focus and its neighbours, add the most-connected other records, up "
                "to `limit` in total (at most 300). `truncated` says when more exist."
            )
        ),
    ] = False,
) -> Neighbourhood:
    keys = [k.strip() for k in types.split(",") if k.strip()] if types else None
    return await queries.get_neighbourhood(
        ctx,
        focus,
        depth=depth,
        type_keys=keys,
        limit=limit,
        opportunity_id=opportunity_id,
        medpicc_overview=medpicc_overview,
        show_all=show_all,
    )


@router.post("/opportunities", status_code=201, dependencies=[CsrfProtected])
async def create_opportunity(ctx: Member, body: OpportunityCreateIn) -> OpportunityDetails:
    return (await dispatch(ctx, CreateOpportunity(body=body), handle_create_opportunity)).value


@router.get("/opportunities/{opportunity_id}")
async def read_opportunity(ctx: Member, opportunity_id: UUID) -> OpportunityDetails:
    return await get_opportunity(ctx, opportunity_id)


@router.patch("/opportunities/{opportunity_id}", dependencies=[CsrfProtected])
async def update_opportunity(
    ctx: Member, opportunity_id: UUID, body: OpportunityUpdateIn
) -> OpportunityDetails:
    cmd = UpdateOpportunity(opportunity_id=opportunity_id, body=body)
    return (await dispatch(ctx, cmd, handle_update_opportunity)).value


@router.get("/opportunities/{opportunity_id}/medpicc/{node_id}")
async def read_medpicc(opportunity_id: UUID, node_id: UUID, ctx: Member) -> MedpiccAssignment:
    return await get_medpicc_assignment(ctx, opportunity_id, node_id)


@router.patch("/opportunities/{opportunity_id}/medpicc/{node_id}", dependencies=[CsrfProtected])
async def set_medpicc(
    opportunity_id: UUID, node_id: UUID, body: MedpiccUpdate, ctx: Member
) -> MedpiccAssignment:
    cmd = SetMedpiccTags(opportunity_id=opportunity_id, node_id=node_id, update=body)
    return (await dispatch(ctx, cmd, handle_set_medpicc_tags)).value


@router.get("/graph/paths")
async def get_graph_paths(
    ctx: Member,
    from_id: UUID,
    to_id: UUID,
    max_length: Annotated[int, Query(ge=1, le=4)] = 4,
    limit: Annotated[int, Query(ge=1, le=5)] = 3,
    types: Annotated[str | None, Query(max_length=3200), NoControl] = None,
    as_of: date | None = None,
) -> GraphPaths:
    """Up to ``limit`` shortest connections between two entities (plan M1.5 decision 6). An
    empty result with ``truncated`` means "not found within the search limits"."""
    keys = [k.strip() for k in types.split(",") if k.strip()] if types else None
    return await queries.find_paths(
        ctx, from_id, to_id, max_length=max_length, limit=limit, type_keys=keys, as_of=as_of
    )


@router.get("/graph/edges")
async def get_graph_edges(
    ctx: Member,
    ids: Annotated[str, Query(min_length=1, max_length=300 * 37), NoControl],
) -> GraphEdges:
    """Active relationships among the given node IDs (comma-separated, 1-300)."""
    parts = [p.strip() for p in ids.split(",") if p.strip()]
    try:
        node_ids = [UUID(p) for p in parts]
    except ValueError:
        raise ValidationFailed(
            errors=[{"loc": ["query", "ids"], "code": "invalid_format"}]
        ) from None
    return await queries.get_graph_edges(ctx, node_ids)


@router.get("/graph/replay/timeline")
async def replay_timeline(ctx: Member, before: datetime | None = None) -> ReplayTimeline:
    return await get_replay_timeline(ctx, before)


@router.get("/graph/replay/snapshot")
async def replay_snapshot(at: datetime, ctx: Member) -> ReplaySnapshot:
    return await get_replay_snapshot(ctx, at)
