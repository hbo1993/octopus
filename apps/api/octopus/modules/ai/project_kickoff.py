"""Build a grounded project preview from a brief and stage compatible records for review."""

import re
from collections import defaultdict
from collections.abc import Iterator
from hashlib import sha256
from typing import Annotated, Literal, NamedTuple
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from octopus.modules.ai.project_provider import (
    EntityCandidate,
    LinkCandidate,
    ProjectExtraction,
    ProjectExtractor,
)
from octopus.modules.ai.proposals import proposal_receipt
from octopus.modules.ai.schemas import ProposalReceipt
from octopus.modules.changesets.schemas import (
    AddNode,
    AddRelationship,
    ChangeItem,
    ExistingNode,
    NodeDraft,
    NodeRef,
    SourceSpan,
    StageIn,
    TemporaryNode,
)
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.queries import list_node_relationships, list_nodes
from octopus.modules.graph.schemas import ClaimIn
from octopus.modules.ontology.compiler import ValueInput
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.ontology.schemas import NodeTypeOut, RelationshipTypeOut
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed
from octopus.platform.text import NoControlMultiline

MAX_BRIEF = 60_000
_SECTION_LENGTH = 10_000
_DRAFT_LIMIT = 20
_LOCAL_ROW = re.compile(r"^\s*(?:[-*] )?(Entity|Link):\s*([^|]+)\|([^|]+)\|(.*)$", re.IGNORECASE)


class KickoffIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    brief: Annotated[str, StringConstraints(min_length=1, max_length=MAX_BRIEF), NoControlMultiline]
    request_id: UUID
    use_claude: bool = False
    internal_only: bool = False
    stage_records: bool = False


class ProjectEntity(BaseModel):
    name: str
    entity_type: str
    description: str
    source: SourceSpan
    status: Literal["reuse", "create", "new_type", "review"]
    existing_id: UUID | None = None


class ProjectLink(BaseModel):
    source: str
    relationship: str
    target: str
    evidence: SourceSpan
    supporting_source: SourceSpan | None = None
    status: Literal["reuse", "create", "new_type", "review"]
    detail: str | None = None


class KickoffOut(BaseModel):
    method: Literal["local", "claude"]
    sections: int
    entities: list[ProjectEntity]
    links: list[ProjectLink]
    review: list[str]
    draft: ProposalReceipt | None


class _LocatedEntity(NamedTuple):
    candidate: EntityCandidate
    span: SourceSpan


class _LocatedLink(NamedTuple):
    candidate: LinkCandidate
    span: SourceSpan
    context: SourceSpan | None


def _key(value: str) -> str:
    return " ".join(value.split()).casefold()


def _sections(brief: str) -> Iterator[tuple[int, str]]:
    start = 0
    while start < len(brief):
        end = min(start + _SECTION_LENGTH, len(brief))
        if end < len(brief):
            boundary = brief.rfind("\n", start + _SECTION_LENGTH // 2, end)
            if boundary != -1:
                end = boundary + 1
        yield start, brief[start:end]
        start = end


def _local_extract(section: str) -> ProjectExtraction:
    entities: list[EntityCandidate] = []
    links: list[LinkCandidate] = []
    for line in section.splitlines():
        match = _LOCAL_ROW.fullmatch(line)
        if match is None or len(line.strip()) > 500:
            continue
        kind, first, second, third = match.groups()
        try:
            if kind.casefold() == "entity":
                entities.append(
                    EntityCandidate(
                        name=second,
                        entity_type=first,
                        description=third,
                        quote=line.strip(),
                    )
                )
            else:
                links.append(
                    LinkCandidate(
                        source=first,
                        relationship=second,
                        target=third,
                        quote=line.strip(),
                    )
                )
        except ValidationError:
            continue
    return ProjectExtraction(entities=entities[:20], links=links[:20])


def _ontology_hint(
    node_types: list[NodeTypeOut], relationship_types: list[RelationshipTypeOut]
) -> dict[str, object]:
    # Only Standard schema metadata is sent. Workspace records and internal schema are resolved
    # locally after extraction.
    nodes = [
        node
        for node in node_types
        if node.distribution_default == "standard" and not node.is_association
    ]
    keys = {node.key for node in nodes}
    links = [
        rel
        for rel in relationship_types
        if rel.distribution_default == "standard"
        and all(
            endpoint.key in keys
            for endpoint in [*(rel.source_types or []), *(rel.target_types or [])]
        )
    ]
    return {
        "entity_types": [{"key": node.key, "label": node.label} for node in nodes],
        "relationship_types": [
            {
                "key": rel.key,
                "forward": rel.forward_label,
                "inverse": rel.inverse_label,
                "source_types": [item.key for item in rel.source_types]
                if rel.source_types
                else None,
                "target_types": [item.key for item in rel.target_types]
                if rel.target_types
                else None,
            }
            for rel in links
        ],
    }


def _mentions(quote: str, name: str) -> bool:
    return re.search(rf"(?<!\w){re.escape(name)}(?!\w)", quote) is not None


def _locate(section: str, offset: int, quote: str, *names: str) -> SourceSpan | None:
    # Text matching is case-sensitive. A name must appear as a whole mention, rather than as
    # part of a different name. The model supplies no offsets or workspace IDs.
    position = section.find(quote)
    if position == -1 or any(not _mentions(quote, name) for name in names):
        return None
    return SourceSpan(start=offset + position, end=offset + position + len(quote), quote=quote)


def _locate_link(section: str, offset: int, link: LinkCandidate) -> _LocatedLink | None:
    if span := _locate(section, offset, link.quote, link.source, link.target):
        return _LocatedLink(link, span, None)
    if link.context_quote is None:
        return None
    for mentioned, context_name in ((link.source, link.target), (link.target, link.source)):
        span = _locate(section, offset, link.quote, mentioned)
        context = _locate(section, offset, link.context_quote, context_name)
        # A context heading must precede and be close to the explicit role statement.
        if span and context and 0 <= span.start - context.end <= 1000:
            return _LocatedLink(link, span, context)
    return None


def _compatible(rel: RelationshipTypeOut, source_type: str, target_type: str) -> bool:
    return (rel.source_types is None or any(t.key == source_type for t in rel.source_types)) and (
        rel.target_types is None or any(t.key == target_type for t in rel.target_types)
    )


async def plan_project(
    ctx: WorkspaceContext, body: KickoffIn, extractor: ProjectExtractor | None
) -> KickoffOut:
    workspace = await get_workspace(ctx)
    if workspace.data_flag != "synthetic" or workspace.role not in ("admin", "editor"):
        raise ForbiddenAction()
    if not body.brief.strip():
        raise ValidationFailed("Enter a project brief.")
    if body.use_claude and (body.internal_only or extractor is None):
        raise ValidationFailed(
            "Claude requires an eligible synthetic brief and a configured provider."
        )
    sections = list(_sections(body.brief))
    result = KickoffOut(
        method="claude" if body.use_claude else "local",
        sections=len(sections),
        entities=[],
        links=[],
        review=[],
        draft=None,
    )
    namespace = uuid5(
        NAMESPACE_URL,
        f"octopus/project/{workspace.id}/{ctx.user_id}/{body.request_id}/"
        f"{body.internal_only}/{body.use_claude}/{sha256(body.brief.encode()).hexdigest()}",
    )
    if body.stage_records:
        try:
            existing_draft = await get_change_set(ctx, namespace)
        except NotFound:
            pass
        else:
            if existing_draft.proposed_by != ctx.user_id or existing_draft.source != "capture_text":
                raise NotFound()
            result.sections = 0
            result.review.append(
                "This request already staged a draft. Open it to review the records."
            )
            result.draft = proposal_receipt(existing_draft)
            return result
    ontology_nodes = await list_node_types(ctx, False)
    ontology_links = await list_relationship_types(ctx, False)
    hints = _ontology_hint(ontology_nodes, ontology_links)
    found_entities: dict[str, list[_LocatedEntity]] = defaultdict(list)
    found_links: dict[tuple[str, str, str], _LocatedLink] = {}
    omitted = 0
    for index, (offset, section) in enumerate(sections, start=1):
        if body.use_claude and extractor is not None:
            # Recheck membership and data policy before every outbound call on a long brief.
            latest = await get_workspace(ctx)
            if latest.data_flag != "synthetic" or latest.role not in ("admin", "editor"):
                raise ForbiddenAction()
            extracted = await extractor.extract_project(section, hints)
        else:
            extracted = _local_extract(section)
        if len(extracted.entities) == 20 or len(extracted.links) == 20:
            result.review.append(
                f"Section {index} reached the extraction limit. Review it for additional records."
            )
        for entity in extracted.entities:
            span = _locate(section, offset, entity.quote, entity.name)
            if span is None:
                omitted += 1
            else:
                found_entities[_key(entity.name)].append(_LocatedEntity(entity, span))
        for link in extracted.links:
            located = _locate_link(section, offset, link)
            if located is None:
                omitted += 1
            else:
                key = (_key(link.source), _key(link.relationship), _key(link.target))
                found_links.setdefault(key, located)
    if omitted:
        result.review.append(
            f"Excluded {omitted} candidates whose source quote could not be verified."
        )
    if not found_entities and not found_links:
        result.review.append(
            "No source-backed records were found. Local mode reads Entity and Link lines. "
            "Use Claude with a synthetic brief to analyze prose."
            if not body.use_claude
            else "No source-backed records were found. Check entity names and relationships."
        )

    refs: dict[str, tuple[NodeRef, str]] = {}
    unresolved: set[str] = set()
    drafts: list[ChangeItem] = []
    for key, evidence in found_entities.items():
        candidate, span = evidence[0]
        known_types = [
            node
            for node in ontology_nodes
            if _key(candidate.entity_type) in (_key(node.key), _key(node.label))
        ]
        descriptions = {_key(record.description) for record, _ in evidence if record.description}
        types = {_key(record.entity_type) for record, _ in evidence}
        model = ProjectEntity(
            name=candidate.name,
            entity_type=candidate.entity_type,
            description=candidate.description,
            source=span,
            status="review",
        )
        result.entities.append(model)
        if len(types) > 1 or len(descriptions) > 1:
            unresolved.add(key)
            result.review.append(
                f"Review the repeated descriptions or types for {model.name} before importing it."
            )
            continue
        page = await list_nodes(
            ctx,
            type_key=None,
            q=model.name,
            include_archived=True,
            limit=2,
            cursor=None,
            match_exact=True,
        )
        if page.items:
            node = page.items[0]
            if (
                len(page.items) == len(known_types) == 1
                and node.type.key == known_types[0].key
                and node.lifecycle == "active"
            ):
                model.status, model.existing_id = "reuse", node.id
                refs[key] = (
                    ExistingNode(kind="node", id=node.id, version=node.version),
                    node.type.key,
                )
            else:
                unresolved.add(key)
                result.review.append(
                    f"Resolve the name or alias match for {model.name} before importing it."
                )
        elif (
            len(known_types) == 1
            and not known_types[0].is_association
            and known_types[0].key != "opportunity"
        ):
            node_type = known_types[0]
            model.status = "create"
            item_id = uuid5(namespace, f"entity:{key}")
            node = NodeDraft(
                node_type_key=node_type.key,
                display_name=model.name,
                mode="draft",
                claim=ClaimIn(claim_type="proposal"),
            )
            if model.description and model.description in span.quote:
                for prop in node_type.properties:
                    if prop.key == "description" and prop.datatype in ("short_text", "long_text"):
                        limit = prop.constraints.get("max_length")
                        if limit is None or len(model.description) <= limit:
                            node.properties["description"] = ValueInput(
                                state="value", value=model.description
                            )
            if all(
                not prop.required_for_complete or prop.key in node.properties
                for prop in node_type.properties
            ):
                node.mode = "active"
            drafts.append(
                AddNode(
                    id=item_id,
                    action="create_node",
                    node=node,
                    source_span=span,
                    rationale="Named in the project brief.",
                )
            )
            refs[key] = TemporaryNode(kind="temporary", id=item_id), node_type.key
        elif not known_types and _key(model.entity_type) != "opportunity":
            model.status = "new_type"
        else:
            unresolved.add(key)
            result.review.append(f"Check the type for {model.name} or use its dedicated editor.")

    planned_edges: set[tuple[str, UUID, UUID]] = set()
    current_edges: dict[UUID, set[tuple[str, UUID]]] = {}
    for key, located in found_links.items():
        candidate, span, context = located
        model = ProjectLink(
            source=candidate.source,
            relationship=candidate.relationship,
            target=candidate.target,
            evidence=span,
            supporting_source=context,
            status="review",
        )
        result.links.append(model)
        existing = [
            rel
            for rel in ontology_links
            if _key(candidate.relationship)
            in (_key(rel.key), _key(rel.label), _key(rel.forward_label), _key(rel.inverse_label))
        ]
        if not existing:
            model.status = "new_type"
            if key[0] in unresolved or key[2] in unresolved:
                model.detail = "Resolve the endpoint names before applying this relationship."
            continue
        source_ref, target_ref = refs.get(key[0]), refs.get(key[2])
        if source_ref is None or target_ref is None:
            model.detail = "Both endpoints need a clear, compatible entity mapping."
            continue
        possibilities: list[tuple[RelationshipTypeOut, NodeRef, NodeRef]] = []
        for rel in existing:
            source, target = source_ref, target_ref
            if key[1] == _key(rel.inverse_label) and key[1] not in (
                _key(rel.key),
                _key(rel.forward_label),
            ):
                source, target = target, source
            if _compatible(rel, source[1], target[1]) and (
                source[0].id != target[0].id or rel.allow_self_loop
            ):
                possibilities.append((rel, source[0], target[0]))
        if len(possibilities) != 1:
            model.detail = (
                "Resolve relationship direction, endpoint types, or duplicate type labels."
            )
            continue
        rel, source, target = possibilities[0]
        if isinstance(source, ExistingNode) and isinstance(target, ExistingNode):
            if source.id not in current_edges:
                current_edges[source.id] = {
                    (edge.relationship_type.key, edge.other.id)
                    for edge in await list_node_relationships(
                        ctx, source.id, include_archived=False
                    )
                    if not edge.ended and edge.context is None and edge.direction != "incoming"
                }
            if (rel.key, target.id) in current_edges[source.id]:
                model.status = "reuse"
                continue
        ends = sorted((source.id, target.id)) if rel.is_symmetric else (source.id, target.id)
        edge = (rel.key, ends[0], ends[1])
        if edge in planned_edges:
            model.detail = "This relationship is covered by another cited statement in the plan."
            continue
        planned_edges.add(edge)
        model.status = "create"
        drafts.append(
            AddRelationship(
                id=uuid5(namespace, f"link:{key!r}"),
                action="create_relationship",
                relationship_type_key=rel.key,
                source=source,
                target=target,
                source_span=span,
                supporting_spans=[context] if context else [],
                claim=ClaimIn(claim_type="proposal"),
                rationale="Connection stated in the project brief.",
            )
        )

    latest = await get_workspace(ctx)
    if latest.data_flag != "synthetic" or latest.role not in ("admin", "editor"):
        raise ForbiddenAction()
    if not body.stage_records:
        return result
    if not drafts or len(drafts) > _DRAFT_LIMIT:
        result.review.append(
            "There are no compatible new records to stage."
            if not drafts
            else f"This draft has {len(drafts)} changes. Use a smaller section to stay "
            f"within the {_DRAFT_LIMIT}-item review limit."
        )
        return result
    try:
        staged = await dispatch(
            ctx.model_copy(update={"origin": "ai"}),
            Stage(
                body=StageIn(
                    title="Project kickoff",
                    items=drafts,
                    distribution="internal_only" if body.internal_only else "standard",
                ),
                source="capture_text",
                proposal_id=namespace,
            ),
            handle_stage,
        )
    except ValidationFailed as error:
        result.review.append(
            error.detail or "Review the workspace ontology before staging this draft."
        )
    else:
        result.draft = proposal_receipt(staged.value)
    return result
