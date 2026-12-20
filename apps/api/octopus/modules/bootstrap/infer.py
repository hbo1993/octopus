"""Deterministic schema inference and extraction (no model call).

Tables: one node type per table, a name column, typed properties, reference columns that
name rows of another table (relationship types) and grouping columns (groups). Text: the
``Entity: name | type | description``, ``Link: source | relationship | target`` and
``Group: name | member; member`` lines that the local kickoff mode already reads.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Final, Literal

from octopus.modules.bootstrap.ingest import Document, Table
from octopus.modules.bootstrap.models import (
    MAX_EVIDENCE,
    OPPORTUNITY_KEY,
    OPPORTUNITY_LABELS,
    Extraction,
    GroupProposal,
    LinkCandidate,
    MedpiccNote,
    MedpiccRole,
    NodeTypeProposal,
    PropertyProposal,
    RecordCandidate,
    RecordValue,
    RelationshipTypeProposal,
    SchemaProposal,
    Span,
)
from octopus.modules.bootstrap.values import (
    infer_datatype,
    is_people_label,
    is_personal,
    key,
    loose_key,
    ref,
    singular,
    split_values,
)

NAME_HINTS: Final = (
    "name", "full name", "company", "company name", "account", "account name", "organization",
    "organisation", "opportunity", "opportunity name", "deal", "deal name", "project",
    "project name", "contact", "contact name", "client", "customer", "team", "platform",
    "system", "person", "stakeholder",
)  # fmt: skip
GROUP_HINTS: Final = (
    "group", "segment", "region", "business unit", "division", "department", "practice",
    "cluster", "portfolio", "vertical", "industry", "sector", "tier", "market",
)  # fmt: skip
SELECT_HINTS: Final = (
    "stage", "status", "priority", "type", "category", "level", "influence", "sentiment",
    "phase", "health", "rating", "seniority", "role type",
)  # fmt: skip
_GENERIC_TABLE = re.compile(r"^(sheet|table|tabelle|feuil|tab)\s*\d*$", re.IGNORECASE)
_ENTITY = re.compile(r"^\s*(?:[-*] )?Entity:\s*([^|]+)\|([^|]+)\|(.*)$", re.IGNORECASE)
_LINK = re.compile(r"^\s*(?:[-*] )?Link:\s*([^|]+)\|([^|]+)\|(.*)$", re.IGNORECASE)
_GROUP = re.compile(r"^\s*(?:[-*] )?Group:\s*([^|]+)\|(.*)$", re.IGNORECASE)
_PREPOSITIONS = ("to", "of", "for", "by", "at", "in", "with", "on", "from")
MAX_QUOTE: Final = 1000

ColumnKind = Literal["name", "property", "reference", "group"]


@dataclass
class Column:
    index: int
    header: str
    kind: ColumnKind
    ref: str
    target_ref: str | None = None


@dataclass
class TablePlan:
    table: Table
    type_ref: str
    type_label: str
    name_index: int
    columns: list[Column] = field(default_factory=lambda: list[Column]())


def _rel_ref(type_ref: str, column_ref: str) -> str:
    return f"{type_ref}__{column_ref}"[:80]


def _label(value: str) -> str:
    text = re.sub(r"[_\-]+", " ", value).strip()
    return (text[:1].upper() + text[1:]) if text else "Record"


def _column_values(table: Table, index: int) -> list[str]:
    return [row[index] for row in table.rows if index < len(row) and row[index]]


def _unique(table: Table, index: int) -> bool:
    values = _column_values(table, index)
    return bool(values) and len({key(v) for v in values}) >= 0.9 * len(values)


def _name_index(table: Table) -> int:
    own = key(singular(_label(table.name)))
    for index, header in enumerate(table.headers):
        if key(header) in (own, f"{own} name", key(table.name)) and _unique(table, index):
            return index
    for hint in NAME_HINTS:
        for index, header in enumerate(table.headers):
            if key(header) == hint and _unique(table, index):
                return index
    rows = max(len(table.rows), 1)
    for index, _header in enumerate(table.headers):
        values = _column_values(table, index)
        if (
            len(values) >= 0.8 * rows
            and len({key(v) for v in values}) >= 0.9 * len(values)
            and not all(re.fullmatch(r"[\d.,' %$€£-]+", v) for v in values)
        ):
            return index
    return 0


def _type_label(table: Table, name_index: int) -> str:
    if _GENERIC_TABLE.match(table.name.strip()) or not table.name.strip():
        header = table.headers[name_index]
        return _label(header) if key(header) not in ("name", "full name") else "Record"
    return singular(_label(table.name))


def _relationship_labels(header: str) -> tuple[str, str]:
    forward = " ".join(header.split()).casefold()
    words = forward.split()
    if words and words[-1] in _PREPOSITIONS:
        return forward, f"inverse of {forward}"
    return forward, f"{forward} of"


def plan_tables(doc: Document) -> list[TablePlan]:
    plans: list[TablePlan] = []
    used: Counter[str] = Counter()
    for table in doc.tables:
        if not table.rows:
            continue
        name_index = _name_index(table)
        label = _type_label(table, name_index)
        type_ref = ref(label)
        used[type_ref] += 1
        if used[type_ref] > 1:
            type_ref = f"{type_ref}_{used[type_ref]}"[:80]
        plans.append(TablePlan(table, type_ref, label, name_index))
    names: dict[str, str] = {}
    for plan in plans:
        for value in _column_values(plan.table, plan.name_index):
            names.setdefault(loose_key(value), plan.type_ref)
    for plan in plans:
        refs: set[str] = set()
        for index, header in enumerate(plan.table.headers):
            if index == plan.name_index:
                plan.columns.append(Column(index, header, "name", "name"))
                continue
            column_ref = ref(header)
            while column_ref in refs or column_ref in ("name", "description"):
                column_ref = f"{column_ref}_"[:80] if len(column_ref) < 80 else f"p{index}"
            refs.add(column_ref)
            values = _column_values(plan.table, index)
            targets: Counter[str] = Counter()
            for value in values:
                hits = {names.get(loose_key(part)) for part in split_values(value)}
                if len(hits) == 1 and None not in hits:
                    targets[next(iter(hits)) or ""] += 1
            target, hits = targets.most_common(1)[0] if targets else ("", 0)
            distinct = {key(part) for value in values for part in split_values(value)}
            if values and hits >= max(1, 0.6 * len(values)):
                plan.columns.append(Column(index, header, "reference", column_ref, target))
            elif (
                values
                and any(hint in key(header) for hint in GROUP_HINTS)
                and 1 <= len(distinct) <= 20
            ):
                plan.columns.append(Column(index, header, "group", column_ref))
            else:
                plan.columns.append(Column(index, header, "property", column_ref))
    return plans


def _row_line(doc: Document, table: Table, row: int) -> tuple[int, str]:
    start = table.row_offsets[row]
    end = doc.text.find("\n", start)
    return start, doc.text[start : end if end != -1 else len(doc.text)]


def _cell_span(start: int, line: str, header: str, value: str) -> Span | None:
    piece = f"{header}: {value}"
    position = line.find(piece)
    if position == -1 or len(piece) > MAX_QUOTE:
        return None
    return Span(start=start + position, end=start + position + len(piece), quote=piece)


def _row_span(start: int, line: str, header: str, value: str) -> Span | None:
    if len(line) <= MAX_QUOTE:
        return Span(start=start, end=start + len(line), quote=line)
    return _cell_span(start, line, header, value)


def _between(start: int, line: str, a: Span, b: Span) -> Span | None:
    low, high = min(a.start, b.start), max(a.end, b.end)
    if high - low > MAX_QUOTE:
        return None
    return Span(start=low, end=high, quote=line[low - start : high - start])


def _evidence(spans: list[Span], span: Span) -> None:
    if len(spans) < MAX_EVIDENCE:
        spans.append(span)


def _tables(doc: Document, schema: SchemaProposal, out: Extraction) -> None:
    plans = plan_tables(doc)
    types = {plan.type_ref: plan for plan in plans}
    groups: dict[str, GroupProposal] = {}
    for plan in plans:
        node = NodeTypeProposal(
            ref=plan.type_ref,
            label=plan.type_label,
            description=f"Rows of the {plan.table.name} table.",
            mentions=len(plan.table.rows),
            has_power_interest=is_people_label(plan.type_label),
        )
        schema.node_types.append(node)
        for column in plan.columns:
            values = _column_values(plan.table, column.index)
            if column.kind in ("property", "group"):
                datatype, options, currency = infer_datatype(
                    column.header,
                    values,
                    select_hint=any(hint in key(column.header) for hint in SELECT_HINTS),
                )
                node.properties.append(
                    PropertyProposal(
                        ref=column.ref,
                        label=_label(column.header)[:120],
                        datatype=datatype,  # type: ignore[arg-type]
                        options=[o[:120] for o in options[:200]],
                        currency=currency,
                        is_personal_data=is_personal(column.header),
                        include=column.kind == "property",
                        examples=[v[:200] for v in values[:MAX_EVIDENCE]],
                    )
                )
            elif column.kind == "reference" and column.target_ref:
                forward, inverse = _relationship_labels(column.header)
                target = types[column.target_ref]
                schema.relationship_types.append(
                    RelationshipTypeProposal(
                        ref=_rel_ref(plan.type_ref, column.ref),
                        label=_label(column.header)[:120],
                        forward_label=forward[:120],
                        inverse_label=inverse[:120],
                        source_refs=[plan.type_ref],
                        target_refs=[target.type_ref],
                        mentions=len(values),
                    )
                )
        rel_refs = {
            column.index: _rel_ref(plan.type_ref, column.ref)
            for column in plan.columns
            if column.kind == "reference"
        }
        relationships = {r.ref: r for r in schema.relationship_types}
        name_header = plan.table.headers[plan.name_index]
        for row_index, row in enumerate(plan.table.rows):
            name = row[plan.name_index][:160]
            if not name:
                continue
            start, line = _row_line(doc, plan.table, row_index)
            span = _row_span(start, line, name_header, row[plan.name_index])
            if span is None:
                out.excluded += 1
                continue
            _evidence(node.evidence, span)
            record = RecordCandidate(name=name, type_ref=plan.type_ref, span=span)
            for column in plan.columns:
                value = row[column.index] if column.index < len(row) else ""
                if not value or column.kind == "name":
                    continue
                if column.kind in ("property", "group"):
                    record.values.append(RecordValue(property_ref=column.ref, value=value))
                if column.kind == "group":
                    for part in split_values(value):
                        group_ref = ref(part)
                        group = groups.setdefault(
                            group_ref,
                            GroupProposal(
                                ref=group_ref,
                                name=part[:120],
                                category=column.header.strip()[:80] or None,
                            ),
                        )
                        group.mentions += 1
                        _evidence(group.evidence, span)
                        if group_ref not in record.groups and len(record.groups) < 20:
                            record.groups.append(group_ref)
                elif column.kind == "reference":
                    rel = relationships[rel_refs[column.index]]
                    for part in split_values(value):
                        if len(part) > 160:
                            continue
                        source_span = _cell_span(start, line, name_header, row[plan.name_index])
                        target_span = _cell_span(start, line, column.header, value)
                        link_span = (
                            span
                            if span.quote == line
                            else (
                                _between(start, line, source_span, target_span)
                                if source_span and target_span
                                else None
                            )
                        )
                        if link_span is None:
                            out.excluded += 1
                            continue
                        _evidence(rel.evidence, link_span)
                        out.links.append(
                            LinkCandidate(
                                source=name,
                                relationship_ref=rel.ref,
                                target=part,
                                span=link_span,
                            )
                        )
            out.records.append(record)
    schema.groups.extend(groups.values())
    if groups:
        schema.notes.append(
            "Grouping columns became groups. Their matching properties are proposed but not "
            "selected; select them to keep the values on each record as well."
        )


def _lines(doc: Document, schema: SchemaProposal, out: Extraction) -> None:
    types: dict[str, NodeTypeProposal] = {t.ref: t for t in schema.node_types}
    entity_types: dict[str, str] = {}
    pending: list[tuple[str, str, str, Span]] = []
    groups: dict[str, GroupProposal] = {g.ref: g for g in schema.groups}
    memberships: dict[str, list[str]] = defaultdict(list)
    offset = 0
    for line in doc.text.split("\n"):
        start = offset
        offset += len(line) + 1
        if len(line) > MAX_QUOTE:
            continue
        span = Span(start=start, end=start + len(line), quote=line) if line else None
        if span is None:
            continue
        if match := _ENTITY.match(line):
            name, type_label, description = (part.strip() for part in match.groups())
            if not name or not type_label or len(name) > 160 or len(type_label) > 120:
                continue
            type_ref = ref(type_label)
            node = types.get(type_ref)
            if node is None:
                node = NodeTypeProposal(
                    ref=type_ref,
                    label=_label(singular(type_label)),
                    has_power_interest=is_people_label(type_label),
                )
                types[type_ref] = node
                schema.node_types.append(node)
            node.mentions += 1
            _evidence(node.evidence, span)
            entity_types.setdefault(loose_key(name), type_ref)
            out.records.append(
                RecordCandidate(
                    name=name, type_ref=type_ref, description=description[:2000], span=span
                )
            )
        elif match := _LINK.match(line):
            source, label, target = (part.strip() for part in match.groups())
            if source and label and target and max(len(source), len(target)) <= 160:
                pending.append((source, label[:120], target, span))
        elif match := _GROUP.match(line):
            name, members = (part.strip() for part in match.groups())
            if not name or len(name) > 120:
                continue
            group = groups.setdefault(ref(name), GroupProposal(ref=ref(name), name=name))
            if group.ref not in {g.ref for g in schema.groups}:
                schema.groups.append(group)
            group.mentions += 1
            _evidence(group.evidence, span)
            for member in split_values(members.replace(",", ";")):
                memberships[loose_key(member)].append(group.ref)
    relationships: dict[str, RelationshipTypeProposal] = {
        r.ref: r for r in schema.relationship_types
    }
    for source, label, target, span in pending:
        rel_ref = ref(label)
        rel = relationships.get(rel_ref)
        if rel is None:
            forward = " ".join(label.split()).casefold()
            rel = RelationshipTypeProposal(
                ref=rel_ref,
                label=_label(label),
                forward_label=forward,
                inverse_label=_relationship_labels(label)[1][:120],
            )
            relationships[rel_ref] = rel
            schema.relationship_types.append(rel)
        rel.mentions += 1
        _evidence(rel.evidence, span)
        for name, refs in ((source, rel.source_refs), (target, rel.target_refs)):
            type_ref = entity_types.get(loose_key(name))
            if type_ref and type_ref not in refs and len(refs) < 20:
                refs.append(type_ref)
        out.links.append(
            LinkCandidate(source=source, relationship_ref=rel.ref, target=target, span=span)
        )
    for record in out.records:
        for group_ref in memberships.get(loose_key(record.name), []):
            if group_ref not in record.groups:
                record.groups.append(group_ref)


_MEDPICC_NOTES: Final[dict[str, MedpiccNote]] = {
    "description": "description",
    "summary": "description",
    "pain": "identify_pain",
    "pain points": "identify_pain",
    "identify pain": "identify_pain",
    "identified pain": "identify_pain",
    "metrics": "metrics",
    "success metrics": "metrics",
    "decision criteria": "decision_criteria",
    "decision process": "decision_process",
    "paper process": "paper_process",
    "procurement process": "paper_process",
    "competition": "competition",
    "competitors": "competition",
}
_MEDPICC_ROLES: Final[dict[str, MedpiccRole]] = {
    "champion": "champion",
    "champions": "champion",
    "economic buyer": "economic_buyer",
    "economic buyers": "economic_buyer",
    "eb": "economic_buyer",
}


def tag_opportunities(schema: SchemaProposal, out: Extraction | None = None) -> None:
    """Map a deal-like type onto Octopus opportunities and their MEDPICC fields."""
    renamed: dict[str, str] = {}
    if not any(node.ref == OPPORTUNITY_KEY for node in schema.node_types):
        for node in schema.node_types:
            if (
                key(node.label) in OPPORTUNITY_LABELS
                or key(singular(node.label)) in OPPORTUNITY_LABELS
            ):
                renamed[node.ref] = OPPORTUNITY_KEY
                node.ref = OPPORTUNITY_KEY
                break
    for rel in schema.relationship_types:
        rel.source_refs = [renamed.get(r, r) for r in rel.source_refs]
        rel.target_refs = [renamed.get(r, r) for r in rel.target_refs]
        role = _MEDPICC_ROLES.get(key(rel.label)) or _MEDPICC_ROLES.get(rel.forward_label)
        if role and rel.source_refs == [OPPORTUNITY_KEY]:
            rel.medpicc = role
    for node in schema.node_types:
        if node.ref != OPPORTUNITY_KEY:
            continue
        for prop in node.properties:
            note = _MEDPICC_NOTES.get(key(prop.label))
            if note:
                prop.medpicc = note
    if out is not None:
        for record in out.records:
            record.type_ref = renamed.get(record.type_ref, record.type_ref)


def local_analysis(doc: Document) -> tuple[SchemaProposal, Extraction]:
    """Schema proposal and records from tables and structured lines."""
    schema = SchemaProposal()
    out = Extraction()
    _tables(doc, schema, out)
    _lines(doc, schema, out)
    tag_opportunities(schema, out)
    if not schema.node_types:
        schema.notes.append("No tables or Entity lines were found. Use Claude to analyze prose.")
    return schema, out
