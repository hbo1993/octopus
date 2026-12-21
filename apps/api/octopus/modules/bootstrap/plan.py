"""Plan reviewable Change Set batches from resolved import records.

The plan is recomputed from the stored records and the live graph each time, so a batch that
was applied, partly approved or rejected never produces duplicates: existing records are
reused, filled values are skipped, and items the reviewer declined are not proposed again.
Order: new records, opportunities, missing values and groups on existing records, links.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import ValidationError

from octopus.modules.bootstrap.models import (
    OPPORTUNITY_KEY,
    ClientEntryCandidate,
    LinkCandidate,
    NoteCandidate,
    RecordCandidate,
    SchemaProposal,
    Span,
)
from octopus.modules.bootstrap.resolve import Cluster, Decision, ExistingNode, Resolution, resolve
from octopus.modules.bootstrap.values import key, loose_key, to_input
from octopus.modules.changesets.schemas import (
    AddClientEntryItem,
    AddNode,
    AddNodeNote,
    AddOpportunity,
    AddRelationship,
    ChangeItem,
    EditNodeFields,
    NodeDraft,
    NodeRef,
    SourceSpan,
    TemporaryNode,
)
from octopus.modules.changesets.schemas import (
    ExistingNode as ExistingRef,
)
from octopus.modules.graph.opportunity_details import OpportunityNotes
from octopus.modules.graph.schemas import ClaimIn
from octopus.modules.ontology.schemas import NodeTypeOut, RelationshipTypeOut

BATCH = 20
NOTE_LIMIT = 2000


@dataclass(frozen=True)
class ExistingEdge:
    type_key: str
    source: UUID
    target: UUID


@dataclass
class PropertyTarget:
    key: str
    datatype: str
    options: dict[str, str]
    currency: str | None
    max_length: int | None


@dataclass
class Progress:
    records: int = 0
    existing: int = 0
    to_create: int = 0
    waiting_for_answers: int = 0
    not_in_schema: int = 0
    values_to_fill: int = 0
    values_not_converted: int = 0
    conflicts: int = 0
    links: int = 0
    links_existing: int = 0
    links_ready: int = 0
    links_waiting: int = 0
    links_unresolved: int = 0
    skipped: int = 0


@dataclass(frozen=True)
class UndatedLink:
    """A link of an undated event or milestone, to a record that exists in the workspace."""

    node_id: UUID
    relationship_type_key: str
    direction: Literal["out", "in"]  # out: the event or milestone is the source


@dataclass(frozen=True)
class Undated:
    """An event or milestone the file gives no date for: left out of the plan, and what's
    needed to add it later from its task."""

    name: str
    type_key: str
    node_type_id: UUID
    record_kind: Literal["event", "milestone"]
    links: tuple[UndatedLink, ...]


@dataclass
class Plan:
    items: list[ChangeItem]
    keys: dict[UUID, str]
    progress: Progress
    resolution: Resolution
    notes: list[str] = field(default_factory=lambda: list[str]())
    undated: list[Undated] = field(default_factory=lambda: list[Undated]())


def one_per_category(
    labels: list[str], categories: dict[str, UUID], held: tuple[str, ...] | list[str] = ()
) -> list[str]:
    """At most one value per group category: the first wins, and a category the record already
    has a value in gets no new one (never overwrite)."""
    taken = {categories[key(g)] for g in held if key(g) in categories}
    out: list[str] = []
    for label in labels:
        category = categories.get(key(label))
        if category is not None:
            if category in taken:
                continue
            taken.add(category)
        out.append(label)
    return out


def item_id(run_id: UUID, item_key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"octopus/bootstrap/{run_id}/{item_key}")


def _span(span: Span) -> SourceSpan | None:
    if len(span.quote) > 1000 or span.end - span.start != len(span.quote):
        return None
    return SourceSpan(start=span.start, end=span.end, quote=span.quote)


def _type_targets(
    node_type: NodeTypeOut, proposal_props: dict[str, Any]
) -> dict[str, PropertyTarget]:
    """Proposal property refs -> live property definitions on the type."""
    defs = {p.key: p for p in node_type.properties}
    labels = {key(p.label): p for p in node_type.properties}
    out: dict[str, PropertyTarget] = {}
    for prop_ref, prop in proposal_props.items():
        definition = (
            defs.get(prop.existing_key or "") or labels.get(key(prop.label)) or defs.get(prop_ref)
        )
        if definition is None:
            continue
        options: dict[str, str] = {}
        for option in definition.options:
            if not option.deprecated:
                options[key(option.label)] = option.key
                options[key(option.key)] = option.key
        currencies = definition.constraints.get("currencies")
        limit = definition.constraints.get("max_length")
        out[prop_ref] = PropertyTarget(
            key=definition.key,
            datatype=definition.datatype,
            options=options,
            currency=currencies[0]
            if isinstance(currencies, list) and len(currencies) == 1
            else prop.currency,
            max_length=limit if isinstance(limit, int) else None,
        )
    return out


# The Client tab keeps a few sections, not one entry per point: every imported point is filed
# under one of these titles (the extraction is asked to use them; other titles are mapped by
# their words, and the rest goes to the overview).
CLIENT_SECTIONS = (
    "Engagement overview",
    "Goals and priorities",
    "Ways of working",
    "Risks and constraints",
)
_SECTION_WORDS = {
    "Goals and priorities": (
        "goal",
        "objective",
        "priorit",
        "outcome",
        "success",
        "vision",
        "strateg",
        "target",
        "kpi",
        "ambition",
    ),
    "Ways of working": (
        "rule",
        "way",
        "working",
        "governance",
        "process",
        "meeting",
        "cadence",
        "communicat",
        "agreement",
        "contract",
        "staffing",
        "collaborat",
    ),
    "Risks and constraints": (
        "risk",
        "constraint",
        "issue",
        "challenge",
        "concern",
        "blocker",
        "limitation",
        "dependenc",
        "budget",
    ),
}


def client_section(title: str) -> str:
    lowered = title.lower()
    for section in CLIENT_SECTIONS:
        if lowered == section.lower():
            return section
    for section, words in _SECTION_WORDS.items():
        if any(word in lowered for word in words):
            return section
    return CLIENT_SECTIONS[0]


@dataclass(frozen=True)
class ClientSection:
    title: str
    points: tuple[ClientEntryCandidate, ...]

    @property
    def claim_type(self) -> Literal["fact", "observation", "assumption", "proposal"]:
        first = self.points[0].claim_type
        return first if all(p.claim_type == first for p in self.points) else "observation"

    @property
    def text(self) -> str:
        return "\n".join(f"- {p.text}" for p in self.points)


def group_client_entries(entries: list[ClientEntryCandidate]) -> list[ClientSection]:
    """The imported points grouped into the Client tab's sections, in the sections' order;
    the same point (same text) is kept once."""
    grouped: dict[str, list[ClientEntryCandidate]] = {}
    seen: set[str] = set()
    for entry in entries:
        text_key = key(entry.text)
        if text_key in seen:
            continue
        seen.add(text_key)
        grouped.setdefault(client_section(entry.title), []).append(entry)
    return [ClientSection(t, tuple(grouped[t])) for t in CLIENT_SECTIONS if t in grouped]


def build_plan(
    *,
    run_id: UUID,
    filename: str,
    proposal: SchemaProposal,
    records: list[RecordCandidate],
    links: list[LinkCandidate],
    decisions: dict[str, Decision],
    node_types: list[NodeTypeOut],
    rel_types: list[RelationshipTypeOut],
    group_names: dict[str, str],
    existing: list[ExistingNode],
    edges: set[ExistingEdge],
    skipped: set[str],
    client_entries: list[ClientEntryCandidate] | None = None,
    entry_titles: set[str] | None = None,
    group_categories: dict[str, UUID] | None = None,
    channels: dict[str, UUID] | None = None,
) -> Plan:
    categories = group_categories or {}
    channel_ids = channels or {}
    types_by_key = {t.key: t for t in node_types}
    type_keys = {
        n.ref: n.existing_key
        for n in proposal.node_types
        if n.include and n.existing_key and n.existing_key in types_by_key
    }
    resolution = resolve(records, existing, type_keys, decisions)
    progress = Progress()
    targets: dict[str, dict[str, PropertyTarget]] = {}
    medpicc_notes: dict[str, str] = {}
    for node in proposal.node_types:
        type_key = type_keys.get(node.ref)
        if type_key is None:
            continue
        targets[node.ref] = _type_targets(
            types_by_key[type_key],
            {p.ref: p for p in node.properties if p.include and p.medpicc is None},
        )
        if node.ref == OPPORTUNITY_KEY:
            medpicc_notes = {p.ref: p.medpicc for p in node.properties if p.include and p.medpicc}
    rels = {r.key: r for r in rel_types}
    rel_map: dict[str, RelationshipTypeOut] = {}
    medpicc_roles: dict[str, str] = {}
    for rel in proposal.relationship_types:
        if not rel.include:
            continue
        if rel.medpicc:
            medpicc_roles[rel.ref] = rel.medpicc
        elif rel.existing_key and rel.existing_key in rels:
            rel_map[rel.ref] = rels[rel.existing_key]
    groups = {
        g.ref: group_names[key(g.name)]
        for g in proposal.groups
        if g.include and key(g.name) in group_names
    }
    claim = ClaimIn(claim_type="proposal")
    rationale = f"Imported from {filename}."[:1000]

    items: list[ChangeItem] = []
    keys: dict[UUID, str] = {}
    temporary: dict[str, UUID] = {}
    notes: list[str] = []

    def add(item_key: str, build: Any) -> bool:
        if len(items) >= BATCH:
            return False
        if item_key in skipped:
            progress.skipped += 1
            return False
        identifier = item_id(run_id, item_key)
        try:
            item = build(identifier)
        except ValidationError:
            notes.append(f"Could not prepare {item_key.split(':', 1)[0]} for review.")
            return False
        if item is None:
            return False
        items.append(item)
        keys[identifier] = item_key
        return True

    def values_for(cluster: Cluster, filled: frozenset[str] = frozenset()) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for prop_ref, value in cluster.values.items():
            target = targets.get(cluster.type_ref, {}).get(prop_ref)
            if target is None or target.key in filled:
                continue
            converted = to_input(
                target.datatype,
                value.value,
                options=target.options,
                currency=target.currency,
                max_length=target.max_length,
            )
            if converted is None:
                progress.values_not_converted += 1
                continue
            out[target.key] = converted
        description = targets.get(cluster.type_ref, {}).get("description")
        if description is None and cluster.description:
            node_type = types_by_key[type_keys[cluster.type_ref]]
            prop = next((p for p in node_type.properties if p.key == "description"), None)
            if (
                prop is not None
                and prop.key not in filled
                and prop.datatype in ("short_text", "long_text")
            ):
                converted = to_input(prop.datatype, cluster.description)
                if converted is not None:
                    out[prop.key] = converted
        return out

    def ref_for(cluster: Cluster) -> NodeRef | None:
        if cluster.existing is not None:
            return ExistingRef(
                kind="node", id=cluster.existing.id, version=cluster.existing.version
            )
        if cluster.key in temporary:
            return TemporaryNode(kind="temporary", id=temporary[cluster.key])
        return None

    def evidence(cluster: Cluster) -> tuple[SourceSpan | None, list[SourceSpan]]:
        spans = [s for s in (_span(span) for span in cluster.spans) if s is not None]
        return (spans[0] if spans else None), spans[1:10]

    clusters = sorted(resolution.clusters.values(), key=lambda c: (c.type_ref, key(c.name)))
    mapped = [c for c in clusters if c.type_ref in type_keys]
    progress.not_in_schema = len(clusters) - len(mapped)
    progress.records = len(mapped)
    for cluster in mapped:
        progress.conflicts += len(cluster.conflicts)
        if cluster.key in resolution.blocked:
            progress.waiting_for_answers += 1
        elif cluster.existing is not None:
            progress.existing += 1
        else:
            progress.to_create += 1

    # Links, resolved by name within the relationship's endpoint types.
    def endpoint(name: str, allowed: set[str] | None) -> Cluster | None:
        found = [
            resolution.clusters[k]
            for k in resolution.index.get(loose_key(name), [])
            if resolution.clusters[k].type_ref in type_keys
            and (allowed is None or type_keys[resolution.clusters[k].type_ref] in allowed)
        ]
        return found[0] if len(found) == 1 else None

    medpicc: dict[str, dict[str, list[Cluster]]] = defaultdict(lambda: defaultdict(list))
    planned_links: list[tuple[str, RelationshipTypeOut, Cluster, Cluster, LinkCandidate]] = []
    seen_links: set[str] = set()
    for link in links:
        role = medpicc_roles.get(link.relationship_ref)
        if role is not None:
            opportunity = endpoint(link.source, {OPPORTUNITY_KEY})
            person = endpoint(link.target, None)
            if opportunity and person and person not in medpicc[opportunity.key][role]:
                medpicc[opportunity.key][role].append(person)
            continue
        rel = rel_map.get(link.relationship_ref)
        if rel is None:
            continue
        progress.links += 1
        sources = None if rel.source_types is None else {t.key for t in rel.source_types}
        target_types = None if rel.target_types is None else {t.key for t in rel.target_types}
        source, target = endpoint(link.source, sources), endpoint(link.target, target_types)
        if source is None or target is None or source is target:
            progress.links_unresolved += 1
            continue
        link_key = f"link:{rel.key}:{source.key}:{target.key}"
        if link_key in seen_links:
            progress.links -= 1
            continue
        seen_links.add(link_key)
        if (
            source.existing
            and target.existing
            and (
                ExistingEdge(rel.key, source.existing.id, target.existing.id) in edges
                or (
                    rel.is_symmetric
                    and ExistingEdge(rel.key, target.existing.id, source.existing.id) in edges
                )
            )
        ):
            progress.links_existing += 1
            continue
        planned_links.append((link_key, rel, source, target, link))

    # 1. New records (opportunities use the opportunity command).
    for cluster in mapped:
        if cluster.existing is not None or cluster.key in resolution.blocked:
            continue
        span, supporting = evidence(cluster)
        type_key = type_keys[cluster.type_ref]
        if type_key == OPPORTUNITY_KEY:
            continue
        dated_type = types_by_key[type_key]
        if (dated_type.is_event or dated_type.is_milestone) and cluster.starts_on is None:
            # An event or milestone can't exist without a date and the file gives none: it is
            # left out here, and Create graph adds a task to add it with its date.
            continue

        def node_item(
            identifier: UUID,
            cluster: Cluster = cluster,
            type_key: str = type_key,
            span: SourceSpan | None = span,
            supporting: list[SourceSpan] = supporting,
        ) -> ChangeItem:
            node_type = types_by_key[type_key]
            properties = values_for(cluster)
            complete = all(
                not p.required_for_complete or p.key in properties for p in node_type.properties
            )
            return AddNode(
                id=identifier,
                action="create_node",
                node=NodeDraft.model_validate(
                    {
                        "node_type_key": type_key,
                        "display_name": cluster.name,
                        "mode": "active" if complete else "draft",
                        "properties": properties,
                        "aliases": cluster.aliases,
                        "groups": one_per_category(
                            [groups[g][:80] for g in cluster.groups if g in groups], categories
                        )[:20],
                        "claim": claim.model_dump(),
                        **_dated(node_type, cluster, channel_ids),
                    }
                ),
                source_span=span,
                supporting_spans=supporting,
                rationale=rationale,
            )

        if add(f"node:{cluster.key}", node_item):
            temporary[cluster.key] = items[-1].id

    # 2. Opportunities with MEDPICC notes and stakeholder roles.
    for cluster in mapped:
        if (
            cluster.existing is not None
            or cluster.key in resolution.blocked
            or type_keys[cluster.type_ref] != OPPORTUNITY_KEY
        ):
            continue
        roles = medpicc.get(cluster.key, {})
        people = [p for people in roles.values() for p in people]
        if any(ref_for(p) is None for p in people):
            continue  # stage after the people exist
        span, supporting = evidence(cluster)

        def opportunity_item(
            identifier: UUID,
            cluster: Cluster = cluster,
            roles: dict[str, list[Cluster]] = roles,
            span: SourceSpan | None = span,
            supporting: list[SourceSpan] = supporting,
        ) -> ChangeItem:
            notes_in: dict[str, str] = {}
            for prop_ref, field_name in medpicc_notes.items():
                value = cluster.values.get(prop_ref)
                if value is not None:
                    notes_in[field_name] = value.value[:NOTE_LIMIT]
            if cluster.description and "description" not in notes_in:
                notes_in["description"] = cluster.description[:NOTE_LIMIT]
            return AddOpportunity(
                id=identifier,
                action="create_opportunity",
                display_name=cluster.name,
                notes=OpportunityNotes.model_validate(notes_in),
                champion=[r for r in (ref_for(p) for p in roles.get("champion", [])) if r][:100],
                economic_buyer=[
                    r for r in (ref_for(p) for p in roles.get("economic_buyer", [])) if r
                ][:100],
                source_span=span,
                supporting_spans=supporting,
                rationale=rationale,
            )

        if add(f"opp:{cluster.key}", opportunity_item):
            temporary[cluster.key] = items[-1].id

    # 3. Missing values and groups on records that already exist (never overwrite).
    for cluster in mapped:
        found = cluster.existing
        if found is None or cluster.key in resolution.blocked:
            continue
        properties = values_for(cluster, found.filled)
        wanted_groups = [groups[g] for g in cluster.groups if g in groups]
        new_groups = one_per_category(
            [g for g in wanted_groups if key(g) not in {key(x) for x in found.groups}],
            categories,
            held=found.groups,
        )
        if not properties and not new_groups:
            continue
        progress.values_to_fill += len(properties)
        span, supporting = evidence(cluster)
        fill_key = ":".join(
            (
                "fill",
                str(found.id),
                ",".join(sorted(properties)),
                ",".join(sorted(map(key, new_groups))),
            )
        )

        def fill_item(
            identifier: UUID,
            found: ExistingNode = found,
            properties: dict[str, Any] = properties,
            new_groups: list[str] = new_groups,
            span: SourceSpan | None = span,
            supporting: list[SourceSpan] = supporting,
        ) -> ChangeItem:
            return EditNodeFields.model_validate(
                {
                    "id": identifier,
                    "action": "edit_node_fields",
                    "node": {"kind": "node", "id": found.id, "version": found.version},
                    "properties": properties,
                    **({"groups": [*found.groups, *new_groups][:20]} if new_groups else {}),
                    "source_span": span.model_dump() if span else None,
                    "supporting_spans": [s.model_dump() for s in supporting],
                    "rationale": rationale,
                }
            )

        add(fill_key, fill_item)

    # Undated events and milestones, with their links to records that already exist.
    def undated_type(cluster: Cluster) -> NodeTypeOut | None:
        if cluster.existing is not None or cluster.key in resolution.blocked:
            return None
        node_type = types_by_key.get(type_keys.get(cluster.type_ref, ""))
        if node_type is None or not (node_type.is_event or node_type.is_milestone):
            return None
        return node_type if cluster.starts_on is None else None

    undated_links: dict[str, list[UndatedLink]] = defaultdict(list)
    for _, rel, source, target, _ in planned_links:
        ends: tuple[tuple[Cluster, Cluster, Literal["out", "in"]], ...] = (
            (source, target, "out"),
            (target, source, "in"),
        )
        for this, other, direction in ends:
            if undated_type(this) is not None and other.existing is not None:
                found = UndatedLink(other.existing.id, rel.key, direction)
                if found not in undated_links[this.key]:
                    undated_links[this.key].append(found)
    undated: list[Undated] = []
    for cluster in mapped:
        node_type = undated_type(cluster)
        if node_type is not None and cluster.name:
            undated.append(
                Undated(
                    cluster.name,
                    node_type.key,
                    node_type.id,
                    "event" if node_type.is_event else "milestone",
                    tuple(undated_links.get(cluster.key, [])[:50]),
                )
            )

    # 4. Links whose endpoints exist or are created in this batch.
    for link_key, rel, source, target, link in planned_links:
        source_ref, target_ref = ref_for(source), ref_for(target)
        if source_ref is None or target_ref is None:
            progress.links_waiting += 1
            continue
        progress.links_ready += 1
        quote = _span(link.span)
        context = _span(link.context) if link.context else None

        def link_item(
            identifier: UUID,
            rel: RelationshipTypeOut = rel,
            source_ref: NodeRef = source_ref,
            target_ref: NodeRef = target_ref,
            quote: SourceSpan | None = quote,
            context: SourceSpan | None = context,
        ) -> ChangeItem:
            return AddRelationship(
                id=identifier,
                action="create_relationship",
                relationship_type_key=rel.key,
                source=source_ref,
                target=target_ref,
                claim=claim,
                source_span=quote,
                supporting_spans=[context] if context else [],
                rationale=rationale,
            )

        add(link_key, link_item)

    # 5. Client entries: a few sections, each grouping the file's points; a section the
    # workspace already has is left as it is.
    seen_titles = set(entry_titles or ())
    for section in group_client_entries(list(client_entries or [])):
        title_key = key(section.title)
        if title_key in seen_titles:
            continue
        seen_titles.add(title_key)

        def entry_item(identifier: UUID, section: ClientSection = section) -> ChangeItem | None:
            spans = [s for s in (_span(p.span) for p in section.points) if s is not None]
            if not spans:  # every imported item carries its source quote
                return None
            # Read at a glance: the points only. The passage each comes from stays on the
            # change set item (source_span), not in the text people read.
            return AddClientEntryItem(
                id=identifier,
                action="create_client_entry",
                title=section.title,
                body=section.text[:8000],
                claim_type=section.claim_type,
                source_span=spans[0],
                rationale=rationale,
            )

        add(f"client:{title_key}", entry_item)

    # 6. Notes on records whose type has notes, once the record exists or is in this batch.
    for cluster in mapped:
        if not cluster.notes or cluster.key in resolution.blocked:
            continue
        if not types_by_key[type_keys[cluster.type_ref]].has_notes:
            continue
        node_ref = ref_for(cluster)
        if node_ref is None:
            continue
        for note in cluster.notes:

            def note_item(
                identifier: UUID, note: NoteCandidate = note, node_ref: NodeRef = node_ref
            ) -> ChangeItem | None:
                span = _span(note.span)
                if span is None:
                    return None
                return AddNodeNote(
                    id=identifier,
                    action="create_note",
                    node=node_ref,
                    # The quote stays on the change set item (source_span), not in the text
                    # people read.
                    body=note.text[:4000],
                    claim_type=note.claim_type,
                    personal=note.personal,
                    important=note.important,
                    source_span=span,
                    rationale=rationale,
                )

            add(f"note:{cluster.key}:{loose_key(note.text)[:80]}", note_item)

    return Plan(
        items=items,
        keys=keys,
        progress=progress,
        resolution=resolution,
        notes=notes,
        undated=undated,
    )


def _dated(
    node_type: NodeTypeOut, cluster: Cluster, channels: dict[str, UUID] | None = None
) -> dict[str, Any]:
    """Business date and status for event and milestone records, when the text gave them, and an
    event's channel when its name matches one of the workspace's active channels."""
    out: dict[str, Any] = {}
    if not (node_type.is_event or node_type.is_milestone):
        return out
    if (
        node_type.is_event
        and cluster.channel
        and (channel_id := (channels or {}).get(key(cluster.channel)))
    ):
        out["event_channel_id"] = str(channel_id)
    if node_type.is_event and cluster.important:
        out["is_important"] = True
    if cluster.starts_on is not None:
        out["starts_on"] = cluster.starts_on.isoformat()
    if cluster.status is not None:
        out["event_status" if node_type.is_event else "milestone_status"] = cluster.status
    return out


Status = Literal["draft", "applied", "rejected", "undone"]
