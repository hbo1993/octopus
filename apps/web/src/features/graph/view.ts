import type { GraphElements } from "@/graph/GraphCanvas"

import { NODE_LIMIT, type Neighbourhood, type NeighbourhoodEdge, type NeighbourhoodNode } from "./api"

export interface GraphView {
  nodes: Map<string, NeighbourhoodNode>
  edges: Map<string, NeighbourhoodEdge>
  /** True when merging expansions hit the visible-node cap. */
  capped: boolean
}

/** Union of the focus neighbourhood, expansions and locally added edges; existing nodes keep their first-seen order. */
export function mergeView(parts: (Neighbourhood | undefined)[], extraEdges: NeighbourhoodEdge[], cap = NODE_LIMIT): GraphView {
  const nodes = new Map<string, NeighbourhoodNode>()
  const edges = new Map<string, NeighbourhoodEdge>()
  let capped = false
  for (const part of parts) {
    if (!part) continue
    for (const n of part.nodes) {
      if (nodes.has(n.id)) continue
      if (nodes.size >= cap) {
        capped = true
        continue
      }
      nodes.set(n.id, n)
    }
  }
  for (const e of [...parts.flatMap((p) => p?.edges ?? []), ...extraEdges]) {
    if (nodes.has(e.source_id) && nodes.has(e.target_id) && !edges.has(e.id)) edges.set(e.id, e)
  }
  return { nodes, edges, capped }
}

export function toCanvasElements(view: GraphView): GraphElements {
  return {
    nodes: [...view.nodes.values()].map((n) => ({
      id: n.id,
      label: n.display_name,
      typeKey: n.type.key,
      color: n.type.color ?? null,
      isDraft: n.is_draft,
    })),
    edges: [...view.edges.values()].map((e) => ({
      id: e.id,
      source: e.source_id,
      target: e.target_id,
      label: e.label,
      symmetric: e.is_symmetric,
    })),
  }
}

export interface Incident {
  edge: NeighbourhoodEdge
  /** Label read from `nodeId`'s point of view ("leads" / "is led by"). */
  label: string
  other: NeighbourhoodNode
}

/** Relationships of a node within the view, from its point of view, sorted by label then other name. */
export function incidentEdges(view: GraphView, nodeId: string): Incident[] {
  const out: Incident[] = []
  for (const edge of view.edges.values()) {
    const outgoing = edge.source_id === nodeId
    if (!outgoing && edge.target_id !== nodeId) continue
    const otherId = outgoing ? edge.target_id : edge.source_id
    const other = view.nodes.get(otherId)
    if (!other) continue
    const label = edge.is_symmetric || outgoing ? edge.label : edge.inverse_label
    out.push({ edge, label, other })
  }
  return out.sort(
    (a, b) => a.label.localeCompare(b.label) || a.other.display_name.localeCompare(b.other.display_name) || a.edge.id.localeCompare(b.edge.id),
  )
}

export function groupByLabel(incidents: Incident[]): [string, Incident[]][] {
  const map = new Map<string, Incident[]>()
  for (const i of incidents) map.set(i.label, [...(map.get(i.label) ?? []), i])
  return [...map.entries()]
}

/** Live-region text, e.g. "Demo PM, Person, 6 relationships, selected". */
export function describeNode(view: GraphView, nodeId: string, selected: boolean): string {
  const node = view.nodes.get(nodeId)
  if (!node) return ""
  const count = incidentEdges(view, nodeId).length
  const parts = [node.display_name, node.type.label, `${count} ${count === 1 ? "relationship" : "relationships"}`]
  if (node.is_draft) parts.push("incomplete")
  if (selected) parts.push("selected")
  return parts.join(", ")
}
