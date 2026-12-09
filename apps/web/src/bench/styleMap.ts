import type { BenchDataset, BenchNode, BenchNodeType } from "../../bench/types"
import type { CanvasClaimMark, CanvasNode, CanvasNodeShape, GraphElements } from "@/graph/types"

/**
 * Bench-only "ontology style map" (UI_DESIGN §4.2 `styleMap`): turns the dataset's ontology-level
 * display data into the canvas contract. The glyph table below plays the role of badge definitions
 * from a template; the adapter itself never knows badge keys, type keys or claim dimensions.
 */
const BADGE_GLYPHS: Record<string, string> = {
  priority: "★",
  "needs-review": "⚑",
  blocked: "⛔",
  watch: "◉",
}

const SHAPES: readonly CanvasNodeShape[] = ["ellipse", "rectangle", "round-rectangle", "diamond", "triangle", "hexagon", "octagon"]

export function toShape(shape: string): CanvasNodeShape | undefined {
  return (SHAPES as readonly string[]).includes(shape) ? (shape as CanvasNodeShape) : undefined
}

export function badgeGlyph(key: string): string {
  return BADGE_GLYPHS[key] ?? key.slice(0, 1).toUpperCase()
}

/**
 * The bench data has claim type and verification but no lifecycle or distribution, so the compact
 * mark is a synthetic stand-in: disputed → disputed; an unverified proposal → pending; an assessment →
 * internal (assessments default to Internal Only distribution). Real data maps the record fields.
 */
export function claimMark(claim: BenchNode["claim"]): CanvasClaimMark | undefined {
  if (!claim) return undefined
  if (claim.verification === "disputed") return "disputed"
  if (claim.claimType === "proposal" && claim.verification === "unverified") return "pending"
  if (claim.claimType === "assessment") return "internal"
  return undefined
}

export function toCanvasNode(n: BenchNode, types: Map<string, BenchNodeType>): CanvasNode {
  const shape = toShape(n.shape)
  const claim = claimMark(n.claim)
  const [sourceId, targetId] = n.association?.participants ?? []
  return {
    id: n.id,
    label: n.label,
    typeKey: n.typeKey,
    color: n.color ?? types.get(n.typeKey)?.color ?? null,
    isDraft: n.isDraft,
    iconKey: n.iconKey,
    ...(shape ? { shape } : {}),
    ...(n.badges.length ? { badges: n.badges.map(badgeGlyph) } : {}),
    ...(claim ? { claim } : {}),
    ...(sourceId && targetId ? { association: { sourceId, targetId } } : {}),
  }
}

/** Node ids in breadth-first order from `focusId` (undirected), then the remaining components in id order. */
export function bfsOrder(nodeIds: string[], edges: { source: string; target: string }[], focusId: string): string[] {
  const adjacency = new Map<string, string[]>(nodeIds.map((id) => [id, []]))
  for (const e of edges) {
    adjacency.get(e.source)?.push(e.target)
    adjacency.get(e.target)?.push(e.source)
  }
  const seen = new Set<string>()
  const order: string[] = []
  const starts = [focusId, ...[...nodeIds].sort()]
  for (const start of starts) {
    if (seen.has(start) || !adjacency.has(start)) continue
    seen.add(start)
    const queue = [start]
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]
      order.push(id)
      for (const next of adjacency.get(id)!) {
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
  }
  return order
}

/**
 * Canvas elements for a dataset, capped to `cap` nodes picked breadth-first from the focus (so a
 * capped view is the focus neighbourhood, like the product's "Showing 300 of N"). Nodes come in BFS
 * order and only edges with both endpoints kept are included.
 */
export function toCanvasElements(ds: BenchDataset, cap: number): GraphElements {
  const types = new Map(ds.ontology.nodeTypes.map((t) => [t.key, t]))
  const byId = new Map(ds.elements.nodes.map((n) => [n.id, n]))
  const kept = bfsOrder([...byId.keys()], ds.elements.edges, ds.focusId).slice(0, Math.max(0, cap))
  const keep = new Set(kept)
  return {
    nodes: kept.map((id) => toCanvasNode(byId.get(id)!, types)),
    edges: ds.elements.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
  }
}

/**
 * Elements a GraphCanvas implementation should draw for these props: plain nodes, edges between
 * them, and collapsed associations whose two participants are present. Used to compare libraries
 * on equal element counts.
 */
export function renderedCounts(elements: GraphElements): { nodes: number; edges: number } {
  const plain = new Set(elements.nodes.filter((n) => !n.association).map((n) => n.id))
  const edges = elements.edges.filter((e) => plain.has(e.source) && plain.has(e.target)).length
  const associations = elements.nodes.filter((n) => n.association && plain.has(n.association.sourceId) && plain.has(n.association.targetId)).length
  return { nodes: plain.size, edges: edges + associations }
}
