import { distance, type Point } from "./geometry"

export interface IncrementalInput {
  /** Already-placed nodes. These never move. */
  positions: Record<string, Point>
  /** Every node id in the view; those without a position get placed. */
  nodeIds: string[]
  edges: { source: string; target: string }[]
  /** Minimum centre-to-centre distance between any two nodes. */
  minGap?: number
  /** First ring radius around the anchor. */
  radius?: number
}

const DEFAULT_GAP = 70
const DEFAULT_RADIUS = 110
const RING_SLOTS = 12
const MAX_RINGS = 40

function centroid(points: Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 }
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 })
  return { x: sum.x / points.length, y: sum.y / points.length }
}

/**
 * Place only nodes without a position, near their already-positioned neighbours, in free space.
 * Pure and deterministic. Returns positions for the newly placed nodes only — existing nodes are never
 * returned, so applying the result cannot move them (UI_DESIGN §3b "Existing positions never move").
 */
export function placeIncremental({ positions, nodeIds, edges, minGap = DEFAULT_GAP, radius = DEFAULT_RADIUS }: IncrementalInput): Record<string, Point> {
  const placed: Record<string, Point> = { ...positions }
  const added: Record<string, Point> = {}
  const neighbours = new Map<string, string[]>()
  for (const { source, target } of edges) {
    if (source === target) continue
    neighbours.set(source, [...(neighbours.get(source) ?? []), target])
    neighbours.set(target, [...(neighbours.get(target) ?? []), source])
  }
  /** How many nodes were placed around each anchor so siblings fan out instead of stacking. */
  const fanCount = new Map<string, number>()

  const isFree = (p: Point) => Object.values(placed).every((q) => distance(p, q) >= minGap)

  const place = (id: string, anchors: Point[], anchorKey: string) => {
    const centre = centroid(anchors)
    const start = fanCount.get(anchorKey) ?? 0
    fanCount.set(anchorKey, start + 1)
    for (let ring = 1; ring <= MAX_RINGS; ring++) {
      const r = radius * (1 + (ring - 1) * 0.6)
      const slots = RING_SLOTS * ring
      for (let i = 0; i < slots; i++) {
        // Golden-angle offset per sibling spreads consecutive children around the anchor.
        const angle = ((start * 137.508 + (i * 360) / slots) * Math.PI) / 180
        const candidate = { x: Math.round(centre.x + r * Math.cos(angle)), y: Math.round(centre.y + r * Math.sin(angle)) }
        if (isFree(candidate)) {
          placed[id] = candidate
          added[id] = candidate
          return
        }
      }
    }
    // Pathological density: fall back to a far ring (still never moves existing nodes).
    const fallback = { x: centre.x + radius * (MAX_RINGS + 1), y: centre.y }
    placed[id] = fallback
    added[id] = fallback
  }

  let pending = nodeIds.filter((id) => !placed[id])
  // Breadth-first: place nodes that already have a positioned neighbour, then repeat.
  while (pending.length > 0) {
    const ready = pending.filter((id) => (neighbours.get(id) ?? []).some((n) => placed[n]))
    if (ready.length === 0) break
    for (const id of ready) {
      const anchorIds = (neighbours.get(id) ?? []).filter((n) => placed[n]).sort()
      place(id, anchorIds.map((n) => placed[n]), anchorIds.join("|"))
    }
    pending = pending.filter((id) => !placed[id])
  }
  // Disconnected newcomers: around the centroid of the view.
  for (const id of pending) place(id, Object.values(placed), "__centroid__")
  return added
}
