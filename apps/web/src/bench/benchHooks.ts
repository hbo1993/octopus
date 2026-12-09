import type { BenchNodeType, BenchRelationshipType } from "../../bench/types"
import { distance, type Point } from "@/graph/geometry"
import { seededRandom } from "@/graph/seed"
import type { CanvasEdge, CanvasNode, GraphElements } from "@/graph/types"

import { toShape } from "./styleMap"

/** Scripting surface for the Playwright benchmark runner (dev builds only; UI_DESIGN §5). */
export interface OctopusBench {
  /** Resolves after the first layout; rejects if the dataset cannot be loaded. */
  ready: Promise<void>
  lib: string
  dataset: string
  /** &tuned=1: tuned layout settings (layout.profile "fast"); false = production settings. */
  tuned: boolean
  /** &ontology=strict: any-to-any relationship types removed (invalid connect targets exist). */
  ontology: "default" | "strict"
  /** nodes/edges = model counts; domNodes/domEdges = elements mounted in the DOM (React Flow culls off-screen ones). */
  visibleCounts(): { nodes: number; edges: number; domNodes?: number; domEdges?: number }
  /**
   * Layout time from the runToken change to the frame after the final positions were painted.
   * cold = first layout after load (includes any remaining lazy chunk load and worker boot);
   * warm = the latest runLayout() on the loaded graph (null until one ran).
   */
  layoutMs(): { cold: number; warm: number | null; computeMs: number | null }
  /** Where the last organic layout ran; "main" for a React Flow canvas means the worker silently fell back. */
  layoutCompute(): "worker" | "main" | "n/a"
  /** Drag-to-connect requests received (bench param &connect=1). */
  connectRequests(): [string, string][]
  /** Viewport (client) coordinates of a node, for scripted pointer gestures. */
  screenPositionOf(id: string): { x: number; y: number } | null
  /**
   * Re-run the organic layout; resolves with its end-to-end ms. Never hangs: an empty view resolves at
   * once, overlapping calls all resolve when the latest layout finishes, and a stuck layout rejects.
   */
  runLayout(): Promise<number>
  addNodes(n: number): Promise<{ maxDisplacementPx: number }>
  setTheme(t: "light" | "dark"): void
  highlightPath(ids: string[][]): void
  startLiveStream(perSecond: number, seconds: number): Promise<void>
  positions(): Record<string, { x: number; y: number }>
  /** Drawn plain nodes and collapsed associations (for scripted gestures). */
  summary(): { nodes: { id: string; label: string; typeKey: string }[]; associations: { id: string; label: string; sourceId: string; targetId: string }[] }
  /** The page's connect endpoint filter (same predicate the canvas uses to refuse and dim targets). */
  canConnect(sourceId: string, targetId: string): boolean
  /** Current zoom (screen px per model unit, derived from two nodes' screen and model positions). */
  zoom(): number | null
  zoomBy(factor: number): void
  center(id: string): void
  fit(ids?: string[]): void
  /** Highlight the shortest rendered path between two node ids (null = no path). */
  findPath(fromId: string, toId: string): string[] | null
}

declare global {
  interface Window {
    __octopusBench?: OctopusBench
  }
}

/** Expose the hooks on `window` (dev only). Returns an uninstaller. */
export function installBenchHooks(api: OctopusBench): () => void {
  // Dev server, or the production-like bench build (vite.bench.config.ts, mode "bench"). Never the app build.
  if (!import.meta.env.DEV && import.meta.env.MODE !== "bench") return () => {}
  window.__octopusBench = api
  return () => {
    if (window.__octopusBench === api) delete window.__octopusBench
  }
}

/** Largest movement of any node present in `before` (nodes missing afterwards count as 0). */
export function maxDisplacement(before: Record<string, Point>, after: Record<string, Point>): number {
  let max = 0
  for (const [id, p] of Object.entries(before)) {
    const q = after[id]
    if (q) max = Math.max(max, distance(p, q))
  }
  return max
}

export interface BenchOntology {
  nodeTypes: BenchNodeType[]
  relationshipTypes: BenchRelationshipType[]
}

/** A synthetic node of a random non-association type, styled from the ontology. */
function syntheticNode(id: string, label: string, ontology: BenchOntology, random: () => number): CanvasNode {
  const plainTypes = ontology.nodeTypes.filter((t) => !t.association)
  const type = plainTypes[Math.floor(random() * plainTypes.length)]
  const shape = toShape(type.shape)
  return { id, label, typeKey: type.key, color: type.color, isDraft: false, iconKey: type.iconKey, ...(shape ? { shape } : {}) }
}

/** An edge of a relationship type whose endpoint rules allow (source type → target type), if any. */
function syntheticEdge(id: string, source: CanvasNode, target: CanvasNode, ontology: BenchOntology): CanvasEdge | null {
  const rel = ontology.relationshipTypes.find(
    (r) => (r.sourceTypes === null || r.sourceTypes.includes(source.typeKey)) && (r.targetTypes === null || r.targetTypes.includes(target.typeKey)),
  )
  if (!rel) return null
  const [s, t] = rel.symmetric && source.id > target.id ? [target.id, source.id] : [source.id, target.id]
  return { id, source: s, target: t, label: rel.forwardLabel, symmetric: rel.symmetric }
}

/**
 * `n` new nodes, each connected to one existing plain node (seeded, deterministic per `batch`).
 * Ids are prefixed so they never collide with dataset ids.
 */
export function syntheticAdditions(elements: GraphElements, n: number, ontology: BenchOntology, batch: number): GraphElements {
  const random = seededRandom(0x0b3c ^ batch)
  const anchors = elements.nodes.filter((node) => !node.association)
  const nodes: CanvasNode[] = []
  const edges: CanvasEdge[] = []
  for (let i = 0; i < n; i++) {
    const suffix = `${String(batch).padStart(3, "0")}-${String(i + 1).padStart(3, "0")}`
    const node = syntheticNode(`bench-add-${suffix}`, `Demo Added ${suffix}`, ontology, random)
    nodes.push(node)
    const anchor = anchors.length ? anchors[Math.floor(random() * anchors.length)] : undefined
    const edge = anchor ? syntheticEdge(`bench-add-e-${suffix}`, node, anchor, ontology) : null
    if (edge) edges.push(edge)
  }
  return { nodes, edges }
}

/**
 * One live-stream tick, applied in place (UI_DESIGN §3b "Layout stability under live updates"):
 * tick % 3 = 0 adds a node next to an existing one, 1 renames a node, 2 removes the oldest streamed
 * node. Returns the next elements and the id to halo (if any).
 */
export function liveStreamStep(elements: GraphElements, tick: number, ontology: BenchOntology): { elements: GraphElements; halo?: string } {
  const random = seededRandom(0x51ee ^ tick)
  const streamed = elements.nodes.filter((n) => n.id.startsWith("bench-live-"))
  switch (tick % 3) {
    case 0: {
      const node = syntheticNode(`bench-live-${tick}`, `Demo Live ${tick}`, ontology, random)
      const anchors = elements.nodes.filter((n) => !n.association)
      const anchor = anchors.length ? anchors[Math.floor(random() * anchors.length)] : undefined
      const edge = anchor ? syntheticEdge(`bench-live-e-${tick}`, node, anchor, ontology) : null
      return { elements: { nodes: [...elements.nodes, node], edges: edge ? [...elements.edges, edge] : elements.edges }, halo: node.id }
    }
    case 1: {
      const plain = elements.nodes.filter((n) => !n.association)
      if (!plain.length) return { elements }
      const target = plain[Math.floor(random() * plain.length)]
      const label = target.label.endsWith(" (updated)") ? target.label.slice(0, -" (updated)".length) : `${target.label} (updated)`
      return { elements: { ...elements, nodes: elements.nodes.map((n) => (n.id === target.id ? { ...n, label } : n)) }, halo: target.id }
    }
    default: {
      const oldest = streamed[0]
      if (!oldest) return { elements }
      return {
        elements: {
          nodes: elements.nodes.filter((n) => n.id !== oldest.id),
          edges: elements.edges.filter((e) => e.source !== oldest.id && e.target !== oldest.id),
        },
      }
    }
  }
}

/** Shortest undirected path (node ids) between two nodes, or null. */
export function shortestPath(elements: GraphElements, from: string, to: string): string[] | null {
  const adjacency = new Map<string, string[]>()
  for (const e of elements.edges) {
    adjacency.set(e.source, [...(adjacency.get(e.source) ?? []), e.target])
    adjacency.set(e.target, [...(adjacency.get(e.target) ?? []), e.source])
  }
  const previous = new Map<string, string | null>([[from, null]])
  const queue = [from]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (id === to) break
    for (const next of adjacency.get(id) ?? []) {
      if (!previous.has(next)) {
        previous.set(next, id)
        queue.push(next)
      }
    }
  }
  if (!previous.has(to)) return null
  const path: string[] = []
  for (let id: string | null = to; id !== null; id = previous.get(id) ?? null) path.unshift(id)
  return path
}
