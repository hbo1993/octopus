import type { Point } from "./geometry"

/**
 * Centred block layout for the default (organic) graph view. The most important nodes (the lowest rank present,
 * e.g. "Manage closely") form a small grid in the middle; every group (e.g. a company) forms its own compact
 * grid block, and the blocks are laid out in rows (a grid of blocks), the middle block in the middle row. Inside a
 * block, the members linked to the middle take the cells nearest to it, so links stay short. Ontology-agnostic:
 * callers derive the rank and the group; the layout only looks at ranks, groups, sizes and graph structure.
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
/** Space kept between two blocks. */
const BLOCK_GAP = 40
/** Height reserved under a node for its label and secondary label. */
const LABEL_HEIGHT = 40
/** Very long labels may overhang their cell a little; nodes themselves never overlap. */
const LABEL_SLOT_MAX = 240

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Cell offsets of a near-square grid of `count` cells, centred on (0, 0). */
function blockCells(count: number, cellW: number, cellH: number): { cells: { x: number; y: number }[]; w: number; h: number } {
  const cols = Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / cols)
  const cells: { x: number; y: number }[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    cells.push({ x: (c - (cols - 1) / 2) * cellW, y: (r - (rows - 1) / 2) * cellH })
  }
  return { cells, w: cols * cellW, h: rows * cellH }
}

export function gridLayout(nodes: GridNode[], edges: GridEdge[]): Record<string, Point> {
  if (!nodes.length) return {}
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const rankOf = (n: GridNode) => (typeof n.rank === "number" && Number.isFinite(n.rank) ? n.rank : undefined)
  const groupOf = new Map<string, string | undefined>(nodes.map((n) => [n.id, n.group || undefined]))

  const neighbours = new Map<string, string[]>(nodes.map((n) => [n.id, []]))
  for (const e of edges) {
    if (e.source === e.target || !byId.has(e.source) || !byId.has(e.target)) continue
    neighbours.get(e.source)!.push(e.target)
    neighbours.get(e.target)!.push(e.source)
  }
  // Unranked, ungrouped nodes borrow their neighbours' most common group.
  for (const n of [...nodes].sort((a, b) => cmp(a.id, b.id))) {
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
  const centreIds = new Set(nodes.filter(isCentre).map((n) => n.id))
  const linksToCentre = (id: string) => neighbours.get(id)!.filter((o) => centreIds.has(o)).length

  const footprint = (n: GridNode) => ({
    w: Math.max(n.width, Math.min(n.labelWidth ?? 0, LABEL_SLOT_MAX)),
    h: n.height + ((n.labelWidth ?? 0) > 0 ? LABEL_HEIGHT : 0),
  })
  const cellW = Math.max(...nodes.map((n) => footprint(n).w)) + GAP
  const cellH = Math.max(...nodes.map((n) => footprint(n).h)) + GAP

  // One block per group; ungrouped nodes are placed afterwards, next to what they link to.
  const buckets = new Map<string, GridNode[]>()
  const loose: GridNode[] = []
  for (const n of nodes) {
    if (centreIds.has(n.id)) continue
    const key = groupOf.get(n.id)
    if (key === undefined) loose.push(n)
    else buckets.set(key, [...(buckets.get(key) ?? []), n])
  }
  // A group of one has no one to sit next to: place it next to what it links to instead.
  for (const [key, members] of [...buckets]) {
    if (members.length > 1) continue
    loose.push(...members)
    buckets.delete(key)
  }
  const memberOrder = (a: GridNode, b: GridNode) =>
    linksToCentre(b.id) - linksToCentre(a.id)
    || (rankOf(a) ?? Infinity) - (rankOf(b) ?? Infinity)
    || neighbours.get(b.id)!.length - neighbours.get(a.id)!.length
    || cmp(a.id, b.id)

  const out: Record<string, Point> = {}
  /** Lay `members` on a block centred at (cx, cy); the first members take the cells nearest the origin. */
  const fill = (members: GridNode[], cx: number, cy: number, cells: { x: number; y: number }[]) => {
    const spots = cells.map((c) => ({ x: cx + c.x, y: cy + c.y }))
      .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y) || a.y - b.y || a.x - b.x)
    members.forEach((n, i) => { out[n.id] = { x: Math.round(spots[i].x), y: Math.round(spots[i].y) } })
  }

  // Order the group blocks so groups linked to each other end up side by side: start with the largest group,
  // then always take the remaining group with the most links to the previous one.
  const links = (a: string, b: string) => {
    let count = 0
    for (const n of buckets.get(a)!) for (const o of neighbours.get(n.id)!) if (groupOf.get(o) === b && !centreIds.has(o)) count++
    return count
  }
  const remaining = [...buckets.keys()].sort((a, b) => buckets.get(b)!.length - buckets.get(a)!.length || cmp(a, b))
  const groups: string[] = remaining.length ? [remaining.shift()!] : []
  while (remaining.length) {
    const last = groups[groups.length - 1]
    remaining.sort((a, b) => links(last, b) - links(last, a) || buckets.get(b)!.length - buckets.get(a)!.length || cmp(a, b))
    groups.push(remaining.shift()!)
  }

  // Blocks in rows (a grid of blocks, not a ring): the group blocks fill rows, then the centre block is put in
  // the middle of the middle row; every row is centred, and the layout is shifted so the centre sits at (0, 0).
  type Block = { members: GridNode[]; cells: { x: number; y: number }[]; w: number; h: number; x: number; y: number }
  const block = (members: GridNode[]): Block => ({ members, ...blockCells(members.length, cellW, cellH), x: 0, y: 0 })
  const sequence: Block[] = groups.map((key) => block(buckets.get(key)!.sort(memberOrder)))
  const centre = nodes.filter((n) => centreIds.has(n.id)).sort(memberOrder)
  const centreBlock = centre.length ? block(centre) : undefined
  const all = centreBlock ? [...sequence, centreBlock] : sequence
  if (all.length) {
    const area = all.reduce((t, b) => t + (b.w + BLOCK_GAP) * (b.h + BLOCK_GAP), 0)
    const rowWidth = Math.max(...all.map((b) => b.w), Math.sqrt(area) * 1.4)
    const rows: Block[][] = [[]]
    let used = 0
    for (const b of sequence) {
      if (rows[rows.length - 1].length && used + b.w > rowWidth) { rows.push([]); used = 0 }
      rows[rows.length - 1].push(b)
      used += b.w + BLOCK_GAP
    }
    if (centreBlock) {
      const middle = rows[Math.floor((rows.length - (rows[0].length ? 0 : 1)) / 2)]
      middle.splice(Math.floor(middle.length / 2), 0, centreBlock)
    }
    let top = 0
    for (const row of rows) {
      const height = Math.max(...row.map((b) => b.h))
      const width = row.reduce((t, b) => t + b.w, 0) + BLOCK_GAP * (row.length - 1)
      let left = -width / 2
      for (const b of row) {
        b.x = left + b.w / 2
        b.y = top + height / 2
        left += b.w + BLOCK_GAP
      }
      top += height + BLOCK_GAP
    }
    const origin = centreBlock ?? all[0]
    const ox = origin.x
    const oy = origin.y
    for (const b of all) fill(b.members, b.x - ox, b.y - oy, b.cells)
  }

  // Ungrouped nodes: the free cell nearest to the records they link to (most connected first), or nearest to
  // the middle when they link to nothing placed yet.
  const free = (x: number, y: number) =>
    Object.values(out).every((p) => Math.abs(p.x - x) >= cellW - 0.5 || Math.abs(p.y - y) >= cellH - 0.5)
  const pending = [...loose]
  while (pending.length) {
    const placedLinks = (n: GridNode) => neighbours.get(n.id)!.filter((o) => out[o]).length
    pending.sort((a, b) => placedLinks(b) - placedLinks(a) || memberOrder(a, b))
    const n = pending.shift()!
    const anchors = neighbours.get(n.id)!.map((o) => out[o]).filter(Boolean)
    const ax = anchors.length ? anchors.reduce((t, p) => t + p.x, 0) / anchors.length : 0
    const ay = anchors.length ? anchors.reduce((t, p) => t + p.y, 0) / anchors.length : 0
    let best: Point | undefined
    for (let ring = 0; !best; ring++) {
      const spots: Point[] = []
      for (let c = -ring; c <= ring; c++) for (let r = -ring; r <= ring; r++) {
        if (Math.max(Math.abs(c), Math.abs(r)) !== ring) continue
        spots.push({ x: Math.round(ax + c * cellW), y: Math.round(ay + r * cellH) })
      }
      best = spots.filter((p) => free(p.x, p.y))
        .sort((a, b) => Math.hypot(a.x - ax, a.y - ay) - Math.hypot(b.x - ax, b.y - ay) || a.y - b.y || a.x - b.x)[0]
    }
    out[n.id] = best
  }
  return out
}
