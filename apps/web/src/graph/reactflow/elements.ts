import { Position, type Edge, type Node } from "@xyflow/react"

import { ASSOCIATION_GLYPH, MAX_BADGES } from "../glyphs"
import type { Point } from "../geometry"
import type { CanvasClaimMark, CanvasEdge, CanvasNode, CanvasNodeShape } from "../types"

/** Node shape box (the label hangs below it, outside the measured box). */
export const NODE_SIZE = 36
const HALF = NODE_SIZE / 2
/** Handle ids: one centred source and target handle, so edges run centre to centre. */
export const SOURCE_HANDLE = "s"
export const TARGET_HANDLE = "t"
/** Drag-to-connect handles: a dot on the right (shown on hover) and, in connect mode, the whole node. */
export const CONNECT_HANDLE = "connect"
export const CONNECT_ALL_HANDLE = "connect-all"

export type OverlayState = "highlight" | "path" | "dim" | null

export interface OntologyNodeData extends Record<string, unknown> {
  label: string
  secondaryLabel?: string
  typeKey: string
  color: string | null
  shape: CanvasNodeShape
  iconKey?: string
  badges: string[]
  claim?: CanvasClaimMark
  draft: boolean
  /**
   * Selection lives in data, not in React Flow's `node.selected`: React Flow drags every selected node
   * together, while the contract (and Cytoscape) moves and pins only the grabbed node.
   */
  selected: boolean
  pinned: boolean
  active: boolean
  overlay: OverlayState
  halo: boolean
}

export interface OntologyEdgeData extends Record<string, unknown> {
  label: string
  symmetric: boolean
  /** Collapsed association: midpoint glyph, type colour and claim mark. */
  association?: { glyph: string; color: string | null; claim?: CanvasClaimMark }
  /** Position among parallel edges between the same two nodes (either direction). */
  parallelIndex: number
  parallelCount: number
  /** True when this edge's direction is the reverse of the pair's canonical (sorted) order. */
  reversed: boolean
  active: boolean
  overlay: OverlayState
  halo: boolean
}

export type OntologyNode = Node<OntologyNodeData, "ontology">
export type OntologyEdge = Edge<OntologyEdgeData, "ontology">

/**
 * Handles are declared on the node (not only measured from the DOM) so edges render, and React Flow
 * can cull, without measuring every node first.
 */
const HANDLES: NonNullable<Node["handles"]> = [
  { id: SOURCE_HANDLE, type: "source", position: Position.Top, x: HALF - 0.5, y: HALF, width: 1, height: 0 },
  { id: TARGET_HANDLE, type: "target", position: Position.Top, x: HALF - 0.5, y: HALF, width: 1, height: 0 },
  // Declared handles replace DOM measurement, so a connection can only start from a handle listed here.
  { id: CONNECT_HANDLE, type: "source", position: Position.Right, x: NODE_SIZE - 2, y: HALF - 6, width: 12, height: 12 },
  { id: CONNECT_ALL_HANDLE, type: "source", position: Position.Top, x: 0, y: 0, width: NODE_SIZE, height: NODE_SIZE },
]

const MEASURED = { width: NODE_SIZE, height: NODE_SIZE }

export interface NodeState {
  position: Point
  selected: boolean
  pinned: boolean
  active: boolean
  overlay: OverlayState
  halo: boolean
}

export function toFlowNode(n: CanvasNode, s: NodeState, draggable: boolean): OntologyNode {
  return {
    id: n.id,
    type: "ontology",
    position: s.position,
    width: NODE_SIZE,
    height: NODE_SIZE,
    // Known size: React Flow treats the node as initialised without a DOM measurement (needed for
    // fitView and culling of never-mounted nodes under onlyRenderVisibleElements).
    measured: MEASURED,
    handles: HANDLES,
    draggable,
    data: {
      label: n.label,
      ...(n.secondaryLabel ? { secondaryLabel: n.secondaryLabel } : {}),
      typeKey: n.typeKey,
      color: n.color,
      shape: n.shape ?? "ellipse",
      iconKey: n.iconKey,
      badges: (n.badges ?? []).slice(0, MAX_BADGES),
      claim: n.claim,
      draft: n.isDraft,
      selected: s.selected,
      pinned: s.pinned,
      active: s.active,
      overlay: s.overlay,
      halo: s.halo,
    },
  }
}

export interface EdgeState {
  selected: boolean
  active: boolean
  overlay: OverlayState
  halo: boolean
}

export interface EdgeSpec {
  id: string
  source: string
  target: string
  label: string
  symmetric: boolean
  association?: OntologyEdgeData["association"]
}

export function edgeSpec(e: CanvasEdge): EdgeSpec {
  return { id: e.id, source: e.source, target: e.target, label: e.label, symmetric: e.symmetric }
}

/** A collapsed association node is drawn as an undirected edge; its id IS the association node id. */
export function associationSpec(n: CanvasNode & { association: NonNullable<CanvasNode["association"]> }): EdgeSpec {
  return {
    id: n.id,
    source: n.association.sourceId,
    target: n.association.targetId,
    label: n.label,
    symmetric: true,
    association: { glyph: ASSOCIATION_GLYPH, color: n.color, ...(n.claim ? { claim: n.claim } : {}) },
  }
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/** Index each edge among the parallel edges of its node pair, so they fan out instead of overlapping. */
export function parallelIndex(specs: EdgeSpec[]): Map<string, { index: number; count: number }> {
  const byPair = new Map<string, string[]>()
  for (const e of specs) {
    const key = pairKey(e.source, e.target)
    const list = byPair.get(key)
    if (list) list.push(e.id)
    else byPair.set(key, [e.id])
  }
  const out = new Map<string, { index: number; count: number }>()
  for (const ids of byPair.values()) ids.forEach((id, index) => out.set(id, { index, count: ids.length }))
  return out
}

export function toFlowEdge(e: EdgeSpec, parallel: { index: number; count: number }, s: EdgeState): OntologyEdge {
  return {
    id: e.id,
    type: "ontology",
    source: e.source,
    target: e.target,
    sourceHandle: SOURCE_HANDLE,
    targetHandle: TARGET_HANDLE,
    selected: s.selected,
    data: {
      label: e.label,
      symmetric: e.symmetric,
      ...(e.association ? { association: e.association } : {}),
      parallelIndex: parallel.index,
      parallelCount: parallel.count,
      reversed: e.source > e.target,
      active: s.active,
      overlay: s.overlay,
      halo: s.halo,
    },
  }
}

/** Shallow equality for the flat data objects above (association is compared by its fields). */
export function sameData(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    const x = a[k]
    const y = b[k]
    if (x === y) continue
    if (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i])) continue
    if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x) && sameData(x as Record<string, unknown>, y as Record<string, unknown>)) continue
    return false
  }
  return true
}
