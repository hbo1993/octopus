"""Entity resolution across a whole import and against the existing graph.

Mentions are merged automatically only on strong evidence: the same type and the same name
key ignoring case, accents, punctuation, honorifics and word order, or a shared alias. Near
matches (similar spelling, an initial for a first name) are never merged silently: they become
questions the importer answers. Different descriptions or values never block a record: the
first value wins, and the others are reported.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from difflib import SequenceMatcher
from typing import Literal
from uuid import UUID

from octopus.modules.bootstrap.models import NoteCandidate, RecordCandidate, RecordValue, Span
from octopus.modules.bootstrap.values import loose_key

Decision = Literal["same", "different"]


@dataclass(frozen=True)
class ExistingNode:
    id: UUID
    version: int
    type_key: str
    display_name: str
    aliases: tuple[str, ...]
    groups: tuple[str, ...]
    filled: frozenset[str]


@dataclass
class Cluster:
    key: str
    type_ref: str
    name: str
    names: list[str]
    description: str
    values: dict[str, RecordValue]
    groups: list[str]
    spans: list[Span]
    conflicts: list[str] = field(default_factory=lambda: list[str]())
    existing: ExistingNode | None = None
    # Other names the model read in a quote; they never merge records on their own.
    alias_names: list[str] = field(default_factory=lambda: list[str]())
    starts_on: date | None = None
    status: str | None = None
    channel: str | None = None
    important: bool = False
    notes: list[NoteCandidate] = field(default_factory=lambda: list[NoteCandidate]())

    @property
    def aliases(self) -> list[str]:
        own = loose_key(self.name)
        out: list[str] = []
        for name in (*self.names, *self.alias_names):
            if loose_key(name) != own and name not in out:
                out.append(name)
        return out[:10]


@dataclass(frozen=True)
class Question:
    """A possible match the importer must confirm or reject."""

    id: str
    type_ref: str
    name: str
    other_name: str
    other_cluster: str | None
    other_node: UUID | None
    span: Span


@dataclass
class Resolution:
    clusters: dict[str, Cluster]
    questions: list[Question]
    # loose name key -> cluster keys (several when types differ)
    index: dict[str, list[str]]
    # Clusters held back until their open questions are answered.
    blocked: set[str] = field(default_factory=lambda: set[str]())


class _Union:
    def __init__(self) -> None:
        self.parent: dict[str, str] = {}

    def find(self, item: str) -> str:
        self.parent.setdefault(item, item)
        while self.parent[item] != item:
            self.parent[item] = self.parent[self.parent[item]]
            item = self.parent[item]
        return item

    def join(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


def _initial_match(a: str, b: str) -> bool:
    """'A. Ruiz' and 'Ana Ruiz': same last word, first words share an initial."""
    wa, wb = a.split(), b.split()
    if len(wa) < 2 or len(wb) < 2 or wa[-1] != wb[-1]:
        return False
    fa, fb = wa[0], wb[0]
    return fa != fb and fa[0] == fb[0] and (len(fa) == 1 or len(fb) == 1)


def _similar(a: str, b: str) -> bool:
    if not a or not b or a == b:
        return False
    if _initial_match(" ".join(sorted(a.split(), key=len)), " ".join(sorted(b.split(), key=len))):
        return True
    # A ratio of 0.9 is impossible when the lengths differ by more than about 20%; the quick
    # upper bounds skip most pairs before the full comparison.
    if abs(len(a) - len(b)) > 0.2 * max(len(a), len(b)):
        return False
    matcher = SequenceMatcher(None, a, b, autojunk=False)
    return (
        matcher.real_quick_ratio() >= 0.9
        and matcher.quick_ratio() >= 0.9
        and matcher.ratio() >= 0.9
    )


_BLOCK_LIMIT = 300


def _bigrams(value: str) -> frozenset[str]:
    return frozenset(value[i : i + 2] for i in range(len(value) - 1))


def _candidate_pairs(keys: set[str]) -> list[tuple[str, str]]:
    """Pairs of name keys that share a word, cheaply filtered by character bigrams.

    Only names that share a word can be near matches worth asking about (a typo in the first
    or the last name, or an initial). Very common words are skipped as blocks."""
    blocks: dict[str, list[str]] = defaultdict(list)
    for k in keys:
        for word in set(k.split()):
            blocks[word].append(k)
    grams = {k: _bigrams(k) for k in keys}
    pairs: set[tuple[str, str]] = set()
    for members in blocks.values():
        if len(members) < 2 or len(members) > _BLOCK_LIMIT:
            continue
        members.sort()
        for i, a in enumerate(members):
            for b in members[i + 1 :]:
                ga, gb = grams[a], grams[b]
                if len(a.split()) != len(b.split()) or 2 * len(ga & gb) >= 0.6 * (
                    len(ga) + len(gb)
                ):
                    pairs.add((a, b))
    return sorted(pairs)


def question_id(type_ref: str, a: str, b: str) -> str:
    first, second = sorted((a, b))
    return f"{type_ref}:{first}|{second}"[:400]


def _pick_name(names: list[str]) -> str:
    counts: dict[str, int] = defaultdict(int)
    for name in names:
        counts[name] += 1
    return max(counts, key=lambda n: (counts[n], len(n)))


def resolve(
    records: list[RecordCandidate],
    existing: list[ExistingNode],
    type_keys: dict[str, str],
    decisions: dict[str, Decision],
) -> Resolution:
    """``type_keys`` maps proposal type refs to node type keys that exist in the workspace."""
    union = _Union()
    by_type: dict[str, list[tuple[str, RecordCandidate]]] = defaultdict(list)
    for record in records:
        by_type[record.type_ref].append((loose_key(record.name), record))
    questions: dict[str, Question] = {}
    pending_pairs: list[tuple[str, str]] = []
    for type_ref, items in by_type.items():
        keys = {k for k, _ in items if k}
        names = {k: r.name for k, r in items}
        spans = {k: r.span for k, r in items}
        # Aliases come from the model, so a match through an alias is a question, never an
        # automatic merge.
        alias_pairs: set[tuple[str, str]] = set()
        alias_owner: dict[str, str] = {}
        for k, record in items:
            union.find(f"{type_ref}:{k}")
            for alias in record.aliases:
                alias_key = loose_key(alias)
                other = alias_key if alias_key in keys else alias_owner.get(alias_key)
                if other and other != k:
                    alias_pairs.add((min(k, other), max(k, other)))
                if alias_key and alias_key not in keys:
                    alias_owner.setdefault(alias_key, k)
        for a, b in sorted(alias_pairs | set(_candidate_pairs(keys))):
            if (a, b) not in alias_pairs and not _similar(a, b):
                continue
            qid = question_id(type_ref, a, b)
            decision = decisions.get(qid)
            if decision == "same":
                union.join(f"{type_ref}:{a}", f"{type_ref}:{b}")
            elif decision is None:
                questions[qid] = Question(qid, type_ref, names[a], names[b], b, None, spans[a])
                pending_pairs.append((f"{type_ref}:{a}", f"{type_ref}:{b}"))

    clusters: dict[str, Cluster] = {}
    for record in records:
        root = union.find(f"{record.type_ref}:{loose_key(record.name)}")
        cluster = clusters.get(root)
        if cluster is None:
            cluster = Cluster(root, record.type_ref, record.name, [], "", {}, [], [])
            clusters[root] = cluster
        if record.name not in cluster.names:
            cluster.names.append(record.name)
        for alias in record.aliases:
            if alias not in cluster.alias_names and len(cluster.alias_names) < 10:
                cluster.alias_names.append(alias)
        if record.description and not cluster.description:
            cluster.description = record.description
        for value in record.values:
            current = cluster.values.get(value.property_ref)
            if current is None:
                cluster.values[value.property_ref] = value
            elif current.value.strip().casefold() != value.value.strip().casefold():
                cluster.conflicts.append(value.property_ref)
        for group in record.groups:
            if group not in cluster.groups:
                cluster.groups.append(group)
        if len(cluster.spans) < 5:
            cluster.spans.append(record.span)
        cluster.starts_on = cluster.starts_on or record.starts_on
        cluster.status = cluster.status or record.status
        cluster.channel = cluster.channel or record.channel
        cluster.important = cluster.important or record.important
        for note in record.notes:
            if len(cluster.notes) < 10 and loose_key(note.text) not in {
                loose_key(n.text) for n in cluster.notes
            }:
                cluster.notes.append(note)
    for cluster in clusters.values():
        cluster.name = _pick_name([n for n in cluster.names if n][:50]) if cluster.names else ""
        cluster.conflicts = sorted(set(cluster.conflicts))

    blocked = {union.find(item) for pair in pending_pairs for item in pair}
    existing_by_type: dict[str, list[ExistingNode]] = defaultdict(list)
    exact_index: dict[tuple[str, str], list[ExistingNode]] = defaultdict(list)
    word_index: dict[tuple[str, str], list[ExistingNode]] = defaultdict(list)
    for node in existing:
        existing_by_type[node.type_key].append(node)
        for name in (node.display_name, *node.aliases):
            name_key = loose_key(name)
            if node not in exact_index[(node.type_key, name_key)]:
                exact_index[(node.type_key, name_key)].append(node)
        for word in set(loose_key(node.display_name).split()):
            word_index[(node.type_key, word)].append(node)
    for cluster in clusters.values():
        type_key = type_keys.get(cluster.type_ref)
        if type_key is None:
            continue
        wanted = {loose_key(n) for n in cluster.names}
        exact = list(
            {node.id: node for k in wanted for node in exact_index.get((type_key, k), [])}.values()
        )
        if len(exact) == 1:
            cluster.existing = exact[0]
            continue
        if not exact:
            # A match only through a model-read alias is asked, never assumed.
            exact = list(
                {
                    node.id: node
                    for alias in cluster.alias_names
                    for node in exact_index.get((type_key, loose_key(alias)), [])
                }.values()
            )
        nearby = {
            node.id: node
            for k in wanted
            for word in set(k.split())
            for node in word_index.get((type_key, word), [])[:_BLOCK_LIMIT]
        }
        candidates = exact or [
            node
            for node in nearby.values()
            if any(_similar(loose_key(node.display_name), k) for k in wanted)
        ]
        for node in candidates[:3]:
            qid = question_id(cluster.type_ref, loose_key(cluster.name), f"node:{node.id}")
            decision = decisions.get(qid)
            if decision == "same" and cluster.existing is None:
                cluster.existing = node
            elif decision is None:
                blocked.add(cluster.key)
                questions[qid] = Question(
                    qid,
                    cluster.type_ref,
                    cluster.name,
                    node.display_name,
                    None,
                    node.id,
                    cluster.spans[0],
                )
    index: dict[str, list[str]] = defaultdict(list)
    for cluster in clusters.values():
        for name in (*cluster.names, *cluster.alias_names):
            keys = index[loose_key(name)]
            if cluster.key not in keys:
                keys.append(cluster.key)
    return Resolution(clusters, list(questions.values()), dict(index), blocked)
