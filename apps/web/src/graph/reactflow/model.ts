import type { overlaySets } from "../cytoscape/overlays"
import type { Point } from "../geometry"
import type { CanvasNode } from "../types"
import { sameData, toFlowEdge, toFlowNode, type EdgeSpec, type OntologyEdge, type OntologyNode, type OverlayState } from "./elements"

type OverlaySets = ReturnType<typeof overlaySets>

export function overlayOf(id: string, sets: OverlaySets): OverlayState {
  if (sets.path.has(id)) return "path"
  if (sets.highlight.has(id)) return "highlight"
  return sets.dim ? "dim" : null
}

export interface DerivedState {
  selected: Set<string>
  pinned: (id: string) => boolean
  activeId?: string
  sets: OverlaySets
  draggable: boolean
}

/**
 * Canvas-local model for the React Flow implementation: node model positions (layout state, never
 * element data) plus per-element caches so derived React Flow nodes/edges keep their identity when
 * nothing about them changed (React Flow re-renders a node only when its object changes).
 * Exposed to React as an external store (`subscribe`/`getVersion` for useSyncExternalStore).
 */
export class FlowModel {
  private positions = new Map<string, Point>()
  private version = 0
  private listeners = new Set<() => void>()
  private nodeCache = new Map<string, OntologyNode>()
  private edgeCache = new Map<string, OntologyEdge>()
  /** Latest organic layout request; stale worker answers are dropped. */
  private requestSeq = 0

  nextRequest() {
    return ++this.requestSeq
  }
  isCurrentRequest(id: number) {
    return id === this.requestSeq
  }
  /** Invalidate any in-flight layout (unmount, StrictMode remount). */
  cancelRequests() {
    this.requestSeq++
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getVersion = () => this.version

  /** Publish position changes to React (one re-render per commit). */
  commit() {
    this.version++
    for (const l of this.listeners) l()
  }

  get(id: string) {
    return this.positions.get(id)
  }
  has(id: string) {
    return this.positions.has(id)
  }
  set(id: string, p: Point) {
    this.positions.set(id, { x: p.x, y: p.y })
  }
  delete(id: string) {
    return this.positions.delete(id)
  }
  ids() {
    return [...this.positions.keys()]
  }
  entries() {
    return [...this.positions.entries()]
  }
  snapshot(): Record<string, Point> {
    const out: Record<string, Point> = {}
    for (const [id, p] of this.positions) out[id] = { x: p.x, y: p.y }
    return out
  }

  /**
   * Drop cached node objects so React Flow re-adopts them from scratch (its lasso marks internal nodes
   * selected; re-adopting clears that, so a later drag still moves only the grabbed node).
   */
  invalidateNodes(ids: Iterable<string>) {
    for (const id of ids) this.nodeCache.delete(id)
  }

  /**
   * React Flow nodes for the drawn plain nodes that have a position.
   */
  flowNodes(nodes: CanvasNode[], s: DerivedState): OntologyNode[] {
    const out: OntologyNode[] = []
    const next = new Map<string, OntologyNode>()
    for (const n of nodes) {
      const position = this.positions.get(n.id)
      if (!position) continue
      const fresh = toFlowNode(
        n,
        {
          position,
          selected: s.selected.has(n.id),
          pinned: s.pinned(n.id),
          active: s.activeId === n.id,
          overlay: overlayOf(n.id, s.sets),
          halo: s.sets.halo.has(n.id),
        },
        s.draggable,
      )
      const prev = this.nodeCache.get(n.id)
      const node =
        prev &&
        prev.position.x === position.x &&
        prev.position.y === position.y &&
        prev.draggable === fresh.draggable &&
        sameData(prev.data, fresh.data)
          ? prev
          : fresh
      next.set(n.id, node)
      out.push(node)
    }
    this.nodeCache = next
    return out
  }

  flowEdges(specs: EdgeSpec[], parallel: Map<string, { index: number; count: number }>, s: DerivedState): OntologyEdge[] {
    const out: OntologyEdge[] = []
    const next = new Map<string, OntologyEdge>()
    for (const e of specs) {
      // An endpoint without a position yet (placed by the next effect) is not drawn; neither is its edge.
      if (!this.positions.has(e.source) || !this.positions.has(e.target)) continue
      const fresh = toFlowEdge(e, parallel.get(e.id) ?? { index: 0, count: 1 }, {
        selected: s.selected.has(e.id),
        active: s.activeId === e.id,
        overlay: overlayOf(e.id, s.sets),
        halo: s.sets.halo.has(e.id),
      })
      const prev = this.edgeCache.get(e.id)
      const edge =
        prev && prev.source === fresh.source && prev.target === fresh.target && prev.selected === fresh.selected && sameData(prev.data!, fresh.data!)
          ? prev
          : fresh
      next.set(e.id, edge)
      out.push(edge)
    }
    this.edgeCache = next
    return out
  }
}
