import type { Point } from "./geometry"

/**
 * Centred grid layout for the default (organic) graph view. The most important nodes (the lowest rank present,
 * e.g. "Manage closely") take the middle cells; every other node fills the cells around them along a square
 * spiral, ordered by group so members of the same group sit next to each other. Ontology-agnostic: callers
 * derive the rank and the group; the layout only looks at ranks, groups, sizes and graph structure.
 *
 * - No overlap: every cell is as large as the largest node footprint (node plus its labels).
 * - Ungrouped, unranked nodes (e.g. an event hub) join the group most of their neighbours belong to, so they
 *   land next to the records they are about.
 * - Deterministic: no randomness; ids break every tie.
 */

export interface GridNode {
  id: string
  /** Lower = more important. Absent/null = unranked. */
  rank?: number | null
  /** The node's group (e.g. its company). Absent = ungrouped. */
  group?: string | null
  width: number
  height: number
  /** Estimated rendered label width below the node (0 = no label). */
  labelWidth?: number
}

export interface GridEdge {
  source: string
  target: string
}

/** Gap between neighbouring cells. */
const GAP = 28
/** Height reserved under a node for its label and secondary label. */
const LABEL_HEIGHT = 34
/** Long labels may overhang their cell a little; nodes themselves never overlap. */
const LABEL_SLOT_MAX = 150

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Cells along a square spiral from (0, 0): every cell is next to the one before it. */
function spiral(count: number): { col: number; row: number }[] {
  const out: { col: number; row: number }[] = []
  let col = 0
  let row = 0
  let dc = 1
  let dr = 0
  let run = 1
  while (out.length < count) {
    for (let turn = 0; turn < 2 && out.length < count; turn++) {
      for (let i = 0; i < run && out.length < count; i++) {
        out.push({ col, row })
        col += dc
        row += dr
      }
      ;[dc, dr] = [-dr, dc]
    }
    run++
  }
  return out
}

export function gridLayout(nodes: GridNode[], edges: GridEdge[]): Record<string, Point> {
  if (!nodes.length) return {}
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const rankOf = (n: GridNode) => (typeof n.rank === "number" && Number.isFinite(n.rank) ? n.rank : undefined)
  const groupOf = new Map<string, string | undefined>(nodes.map((n) => [n.id, n.group || undefined]))

  // Unranked, ungrouped nodes borrow their neighbours' most common group.
  const neighbours = new Map<string, string[]>(nodes.map((n) => [n.id, []]))
  for (const e of edges) {
    if (e.source === e.target || !byId.has(e.source) || !byId.has(e.target)) continue
    neighbours.get(e.source)!.push(e.target)
    neighbours.get(e.target)!.push(e.source)
  }
  for (const n of nodes) {
    if (groupOf.get(n.id) || rankOf(n) !== undefined) continue
    const counts = new Map<string, number>()
    for (const other of neighbours.get(n.id)!) {
      const g = byId.get(other)?.group
      if (g) counts.set(g, (counts.get(g) ?? 0) + 1)
    }
    const best = [...counts].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0]
    if (best) groupOf.set(n.id, best[0])
  }

  const ranks = nodes.map(rankOf).filter((r): r is number => r !== undefined)
  const top = ranks.length ? Math.min(...ranks) : undefined
  const isCentre = (n: GridNode) => top !== undefined && rankOf(n) === top
  // Ungrouped nodes go after every group; within a group, more important first.
  const groupKey = (n: GridNode) => groupOf.get(n.id) ?? "￿"
  const order = [...nodes].sort((a, b) =>
    Number(isCentre(b)) - Number(isCentre(a))
    || cmp(groupKey(a), groupKey(b))
    || (rankOf(a) ?? Infinity) - (rankOf(b) ?? Infinity)
    || cmp(a.id, b.id))

  const footprint = (n: GridNode) => ({
    w: Math.max(n.width, Math.min(n.labelWidth ?? 0, LABEL_SLOT_MAX)),
    h: n.height + ((n.labelWidth ?? 0) > 0 ? LABEL_HEIGHT : 0),
  })
  const cellW = Math.max(...nodes.map((n) => footprint(n).w)) + GAP
  const cellH = Math.max(...nodes.map((n) => footprint(n).h)) + GAP

  const cells = spiral(order.length)
  const out: Record<string, Point> = {}
  order.forEach((n, i) => {
    const { col, row } = cells[i]
    out[n.id] = { x: Math.round(col * cellW), y: Math.round(row * cellH) }
  })
  return out
}
