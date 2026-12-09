import type { GraphElements } from "@/graph/GraphCanvas"
import { isKnownIcon } from "@/lib/iconLabels"

import { NODE_LIMIT, type Neighbourhood, type NeighbourhoodEdge, type NeighbourhoodNode } from "./api"

export interface GraphView {
  nodes: Map<string, NeighbourhoodNode>
  edges: Map<string, NeighbourhoodEdge>
  /** True when merging hit the visible-node cap. */
  capped: boolean
  /** Distinct nodes offered by all parts before the cap. */
  total: number
}

/**
 * One server neighbourhood merged into the view. "all": every node (focus, expansions).
 * "self": only the part's focus node — used to keep an entity that was connected from the
 * graph in view without pulling in its other neighbours.
 */
export interface ViewPart {
  data: Neighbourhood | undefined
  mode: "all" | "self"
}

/** Optimistic additions shown until the server data has been refetched. */
export interface ViewExtras {
  nodes: NeighbourhoodNode[]
  edges: NeighbourhoodEdge[]
}

export interface MergeOptions {
  cap?: number
  /**
   * Server edge set among the view's nodes (GET /graph/edges). When given it replaces the parts'
   * own edges, so links between nodes from different parts are shown; extras are still added.
   */
  edges?: NeighbourhoodEdge[]
}

/** Union of the parts and optimistic extras; existing nodes keep their first-seen order. */
export function mergeView(parts: ViewPart[], extras: ViewExtras = { nodes: [], edges: [] }, options: MergeOptions = {}): GraphView {
  const cap = options.cap ?? NODE_LIMIT
  const nodes = new Map<string, NeighbourhoodNode>()
  const edges = new Map<string, NeighbourhoodEdge>()
  const offered = new Set<string>()
  let capped = false
  const offer = (n: NeighbourhoodNode) => {
    offered.add(n.id)
    if (nodes.has(n.id)) return
    if (nodes.size >= cap) {
      capped = true
      return
    }
    nodes.set(n.id, n)
  }
  for (const { data, mode } of parts) {
    if (!data) continue
    for (const n of data.nodes) if (mode === "all" || n.id === data.focus_id) offer(n)
  }
  for (const n of extras.nodes) offer(n)
  const base = options.edges ?? parts.flatMap((p) => p.data?.edges ?? [])
  for (const e of [...base, ...extras.edges]) {
    if (nodes.has(e.source_id) && nodes.has(e.target_id) && !edges.has(e.id)) edges.set(e.id, e)
  }
  return { nodes, edges, capped, total: offered.size }
}

/**
 * Display elements for the canvas. `iconByTypeId`: node type id → ontology icon key (from the node
 * types list; neighbourhood nodes carry no icon). A null or unrecognised icon gives no `iconKey`.
 */
export function toCanvasElements(view: GraphView, iconByTypeId: ReadonlyMap<string, string | null> = new Map()): GraphElements {
  return {
    nodes: [...view.nodes.values()].map((n) => {
      const icon = iconByTypeId.get(n.type.id)
      return {
        id: n.id,
        label: n.display_name,
        typeKey: n.type.key,
        color: n.type.color ?? null,
        isDraft: n.is_draft,
        ...(isKnownIcon(icon) ? { iconKey: icon } : {}),
      }
    }),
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

/** Live-region text, e.g. "Demo PM, Person, 6 relationships in view, selected". */
export function describeNode(view: GraphView, nodeId: string, selected: boolean): string {
  const node = view.nodes.get(nodeId)
  if (!node) return ""
  const count = incidentEdges(view, nodeId).length
  const parts = [node.display_name, node.type.label, `${count} ${count === 1 ? "relationship" : "relationships"} in view`]
  if (node.is_draft) parts.push("incomplete")
  if (selected) parts.push("selected")
  return parts.join(", ")
}
