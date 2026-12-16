import type { BenchRelationshipType } from "../../bench/types"
import type { RelationshipType } from "@/api/types"
import { relationshipChoices, type Choice } from "@/features/relationships/relationshipChoices"
import type { CanvasEdge, CanvasNode, GraphElements } from "@/graph/types"

import type { BenchOntology } from "./benchHooks"

/**
 * Bench-local ontology helpers: endpoint-filtered connect choices (reusing the product's
 * `relationshipChoices`), the restricted-endpoint ontology variant, and the rendered relationship
 * graph used by keyboard edge cycling and path finding. Everything is derived from the dataset's
 * ontology data; nothing here knows a node or relationship type key.
 */

/**
 * `&ontology=strict`: drop relationship types that accept any node type at either end, so some
 * targets are invalid for every source and drag-to-connect dimming is observable.
 */
export function strictOntology(ontology: BenchOntology): BenchOntology {
  return { ...ontology, relationshipTypes: ontology.relationshipTypes.filter((r) => r.sourceTypes !== null && r.targetTypes !== null) }
}

const endpoint = (keys: string[] | null) => (keys === null ? null : keys.map((key) => ({ id: key, key, label: key })))

/** The bench's ontology in the API shape `relationshipChoices` expects (type keys stand in for ids). */
export function toRelationshipTypes(types: BenchRelationshipType[]): RelationshipType[] {
  return types.map((r) => ({
    id: r.key,
    key: r.key,
    label: r.forwardLabel,
    forward_label: r.forwardLabel,
    inverse_label: r.inverseLabel,
    is_symmetric: r.symmetric,
    allow_self_loop: false, is_acyclic: false, is_ownership: false,
    context_types: null,
    max_per_source: null,
    max_per_target: null,
    cardinality_scope: "global",
    duplicate_policy: "flag_overlapping",
    archived_at: null,
    color: null,
    description: null,
    source_types: endpoint(r.sourceTypes),
    target_types: endpoint(r.targetTypes),
    version: 1,
  }))
}

/** Relationship choices between two canvas nodes, both directions (the same rules as the graph page). */
export function benchChoices(from: Pick<CanvasNode, "id" | "typeKey" | "label">, to: Pick<CanvasNode, "id" | "typeKey" | "label">, types: RelationshipType[]): Choice[] {
  return relationshipChoices({ nodeTypeId: from.typeKey, id: from.id, name: from.label }, { nodeTypeId: to.typeKey, id: to.id, name: to.label }, types)
}

/** The local edge a picked choice records (stored direction, forward label). */
export function edgeFromChoice(id: string, choice: Choice, types: RelationshipType[]): CanvasEdge {
  const type = types.find((t) => t.key === choice.typeKey)
  return { id, source: choice.sourceId, target: choice.targetId, label: type?.forward_label ?? choice.typeKey, symmetric: type?.is_symmetric ?? false }
}

/** Case-insensitive exact-name match among existing nodes (the inline "possible duplicate" warning, G11). */
export function possibleDuplicate(nodes: CanvasNode[], name: string): CanvasNode | undefined {
  const wanted = name.trim().toLocaleLowerCase()
  return wanted ? nodes.find((n) => n.label.trim().toLocaleLowerCase() === wanted) : undefined
}

/** A relationship as drawn on the canvas: a plain edge or a collapsed association (id = association node id). */
export interface RenderedRelationship {
  id: string
  source: string
  target: string
  label: string
  association: boolean
}

/**
 * What the canvas actually draws between nodes: edges whose endpoints are both drawn plain nodes, plus
 * collapsed associations whose two participants are drawn. Edges to association nodes (e.g. their
 * participant links) are not drawn, so keyboard cycling and paths never land on them.
 */
export function renderedRelationships(elements: GraphElements): RenderedRelationship[] {
  const plain = new Set(elements.nodes.filter((n) => !n.association).map((n) => n.id))
  const out: RenderedRelationship[] = []
  for (const e of elements.edges) {
    if (plain.has(e.source) && plain.has(e.target)) out.push({ id: e.id, source: e.source, target: e.target, label: e.label, association: false })
  }
  for (const n of elements.nodes) {
    if (n.association && plain.has(n.association.sourceId) && plain.has(n.association.targetId)) {
      out.push({ id: n.id, source: n.association.sourceId, target: n.association.targetId, label: n.label, association: true })
    }
  }
  return out
}

/** Rendered relationships per node id (both directions), in element order. */
export function incidentIndex(rels: RenderedRelationship[]): Map<string, RenderedRelationship[]> {
  const out = new Map<string, RenderedRelationship[]>()
  for (const r of rels) {
    for (const id of r.source === r.target ? [r.source] : [r.source, r.target]) {
      const list = out.get(id)
      if (list) list.push(r)
      else out.set(id, [r])
    }
  }
  return out
}

/**
 * How a relationship reads from one endpoint: "works for Demo Org" from the source, "employs Demo
 * Person" from the target (inverse label from the ontology), "Demo Assignment 0014 with Demo Person"
 * for a collapsed association.
 */
export function relationshipPhrase(r: RenderedRelationship, fromId: string, labelOf: (id: string) => string, types: BenchRelationshipType[]): string {
  const other = r.source === fromId ? r.target : r.source
  if (r.association) return `${r.label} with ${labelOf(other)}`
  if (r.source === fromId) return `${r.label} ${labelOf(other)}`
  const type = types.find((t) => t.forwardLabel === r.label)
  return `${type ? type.inverseLabel : `${r.label} (from)`} ${labelOf(other)}`
}

/** Shortest undirected path over the rendered relationships: node ids, or null. */
export function renderedPath(rels: RenderedRelationship[], from: string, to: string): string[] | null {
  const index = incidentIndex(rels)
  const previous = new Map<string, string | null>([[from, null]])
  const queue = [from]
  for (let i = 0; i < queue.length && !previous.has(to); i++) {
    for (const r of index.get(queue[i]) ?? []) {
      const next = r.source === queue[i] ? r.target : r.source
      if (!previous.has(next)) {
        previous.set(next, queue[i])
        queue.push(next)
      }
    }
  }
  if (!previous.has(to)) return null
  const path: string[] = []
  for (let id: string | null = to; id !== null; id = previous.get(id) ?? null) path.unshift(id)
  return path
}

/** "Demo A → works for → Demo B → …" (UI_DESIGN §3b path view side list). */
export function pathSentence(path: string[], rels: RenderedRelationship[], labelOf: (id: string) => string, types: BenchRelationshipType[]): string {
  const index = incidentIndex(rels)
  const parts = [labelOf(path[0])]
  for (let i = 1; i < path.length; i++) {
    const r = (index.get(path[i - 1]) ?? []).find((x) => (x.source === path[i - 1] && x.target === path[i]) || (x.target === path[i - 1] && x.source === path[i]))
    const phrase = !r ? "?" : r.association ? `${r.label} (association)` : relationshipPhrase(r, path[i - 1], () => "", types).trim()
    parts.push(phrase, labelOf(path[i]))
  }
  return parts.join(" → ")
}
