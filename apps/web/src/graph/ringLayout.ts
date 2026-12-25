import type { Point } from "./geometry"

/**
 * Centred ring layout for the default (organic) graph view. Nodes with a rank sit on concentric rings, rank 0
 * innermost; unranked nodes form the outermost ring(s). Ontology-agnostic: callers derive the rank (e.g. from
 * power / interest) and the layout only looks at ranks, sizes and graph structure.
 *
 * - No overlap: every node gets an angular slot at least as wide as its footprint (node plus an estimated label
 *   box), and rings are spaced by their largest footprints. A ring too crowded for its radius is split into
 *   several concentric bands instead of growing one huge circle.
 * - Locality: the innermost ring is ordered so connected nodes are adjacent; outer rings are ordered by the angle
 *   of their already placed neighbours and rotated to match.
 * - Satellites: an unranked node with exactly one neighbour (e.g. an event or milestone hub about one record)
 *   is placed on a small circle around that neighbour instead of on the outer ring.
 * - Deterministic: no randomness; ids are sorted wherever input order could matter.
 */

export interface RingNode {
  id: string
  /** 0 = centre. Absent/null = unranked (outermost). */
  rank?: number | null
  width: number
  height: number
  /** Estimated rendered label width below the node (0 = no label). */
  labelWidth?: number
}

export interface RingEdge {
  source: string
  target: string
}

/** Gap between neighbouring footprints. */
const GAP = 24
/** Height reserved under a node for its one-line label. */
const LABEL_HEIGHT = 18
/** Long labels may overhang their slot a little; nodes themselves never overlap. */
const LABEL_SLOT_MAX = 160
const TAU = Math.PI * 2
const START = -Math.PI / 2

interface Item {
  id: string
  /** Footprint radius (node, label and any satellites around it). */
  radius: number
  satellites: string[]
}

function nodeRadius(n: RingNode): number {
  const label = Math.min(n.labelWidth ?? 0, LABEL_SLOT_MAX)
  const w = Math.max(n.width, label)
  const h = n.height + (label > 0 ? LABEL_HEIGHT : 0)
  return Math.max(w, h) / 2
}

const norm = (a: number) => ((a % TAU) + TAU) % TAU

function circularMean(angles: number[]): number | undefined {
  if (!angles.length) return undefined
  let sx = 0
  let sy = 0
  for (const a of angles) {
    sx += Math.cos(a)
    sy += Math.sin(a)
  }
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) return angles[0]
  return Math.atan2(sy, sx)
}

export function ringLayout(nodes: RingNode[], edges: RingEdge[]): Record<string, Point> {
  const byId = new Map<string, RingNode>()
  for (const n of [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) byId.set(n.id, n)
  const adjacency = new Map<string, Set<string>>()
  for (const id of byId.keys()) adjacency.set(id, new Set())
  for (const e of edges) {
    if (e.source === e.target || !byId.has(e.source) || !byId.has(e.target)) continue
    adjacency.get(e.source)!.add(e.target)
    adjacency.get(e.target)!.add(e.source)
  }
  const rankOf = (id: string) => {
    const r = byId.get(id)?.rank
    return typeof r === "number" && Number.isFinite(r) ? r : undefined
  }

  // Satellites: unranked, exactly one neighbour, and that neighbour is not itself such a leaf.
  const isLeaf = (id: string) => rankOf(id) === undefined && adjacency.get(id)!.size === 1
  const satellitesOf = new Map<string, string[]>()
  const satellite = new Set<string>()
  for (const id of byId.keys()) {
    if (!isLeaf(id)) continue
    const [anchor] = adjacency.get(id)!
    if (isLeaf(anchor) && id < anchor) continue // a lone pair: the smaller id anchors
    satellite.add(id)
    satellitesOf.set(anchor, [...(satellitesOf.get(anchor) ?? []), id])
  }

  // Satellite circle around an anchor and the resulting footprint.
  const satelliteOrbit = new Map<string, number>()
  const items = new Map<string, Item>()
  for (const [id, n] of byId) {
    if (satellite.has(id)) continue
    const own = nodeRadius(n)
    const sats = satellitesOf.get(id) ?? []
    let radius = own
    if (sats.length) {
      const satR = Math.max(...sats.map((s) => nodeRadius(byId.get(s)!)))
      const slot = 2 * satR + GAP / 2
      const orbit = Math.max(own + satR + GAP / 2, (sats.length * slot) / TAU)
      satelliteOrbit.set(id, orbit)
      radius = orbit + satR
    }
    items.set(id, { id, radius, satellites: sats })
  }

  // Tiers: distinct ranks ascending, unranked last.
  const ranks = [...new Set([...items.keys()].map(rankOf).filter((r): r is number => r !== undefined))].sort((a, b) => a - b)
  const tiers: string[][] = ranks.map((r) => [...items.keys()].filter((id) => rankOf(id) === r))
  const unranked = [...items.keys()].filter((id) => rankOf(id) === undefined)
  if (unranked.length) tiers.push(unranked)

  const angle = new Map<string, number>()
  const out: Record<string, Point> = {}
  let outer = 0 // outer edge of the last placed ring

  const shared = (a: string, b: string) => {
    let count = 0
    const na = adjacency.get(a)!
    for (const x of adjacency.get(b)!) if (na.has(x)) count++
    return count
  }

  for (const tier of tiers) {
    // Order: greedy chain by connectivity for the first tier, neighbour angles for the rest.
    let ordered: string[]
    const desired = new Map<string, number>()
    if (angle.size === 0) {
      ordered = []
      const left = new Set(tier)
      const degree = (id: string) => adjacency.get(id)!.size
      while (left.size) {
        let best: string | undefined
        let bestScore = -1
        const last = ordered[ordered.length - 1]
        for (const id of left) {
          const score = last === undefined ? degree(id) : (adjacency.get(last)!.has(id) ? 2 : 0) * 1000 + shared(last, id) * 10 + Math.min(degree(id), 9)
          if (score > bestScore) {
            best = id
            bestScore = score
          }
        }
        ordered.push(best!)
        left.delete(best!)
      }
    } else {
      for (const id of tier) {
        const direct = [...adjacency.get(id)!].filter((x) => angle.has(x)).map((x) => angle.get(x)!)
        let target = circularMean(direct)
        if (target === undefined) {
          const twoHop: number[] = []
          for (const x of adjacency.get(id)!) for (const y of adjacency.get(x)!) if (angle.has(y)) twoHop.push(angle.get(y)!)
          target = circularMean(twoHop)
        }
        if (target !== undefined) desired.set(id, norm(target))
      }
      const withAngle = tier.filter((id) => desired.has(id)).sort((a, b) => desired.get(a)! - desired.get(b)! || (a < b ? -1 : 1))
      ordered = [...withAngle, ...tier.filter((id) => !desired.has(id))]
    }

    const maxR = Math.max(...ordered.map((id) => items.get(id)!.radius))
    const slotOf = (id: string) => 2 * items.get(id)!.radius + GAP
    const circumference = ordered.reduce((s, id) => s + slotOf(id), 0)
    const first = outer === 0 && angle.size === 0

    // A single node in the very first tier sits at the centre.
    if (first && ordered.length === 1) {
      const id = ordered[0]
      out[id] = { x: 0, y: 0 }
      angle.set(id, START)
      outer = items.get(id)!.radius
      continue
    }

    // Bands: split a crowded tier into concentric rings rather than one huge circle.
    const rMin = first ? maxR + GAP / 2 : outer + GAP + maxR
    const step = 2 * maxR + GAP
    const avgSlot = circumference / ordered.length
    const single = Math.max(rMin, circumference / TAU)
    const bandRadii: number[] = [rMin]
    if (single > rMin + 2 * step) {
      let capacity = Math.floor((TAU * rMin) / avgSlot)
      while (capacity < ordered.length) {
        const r = rMin + bandRadii.length * step
        bandRadii.push(r)
        capacity += Math.floor((TAU * r) / avgSlot)
      }
    } else {
      bandRadii[0] = single
    }

    // Interleave nodes (in angle order) across bands proportionally to each band's capacity.
    const caps = bandRadii.map((r) => Math.max(1, Math.floor((TAU * r) / avgSlot)))
    const totalCap = caps.reduce((s, c) => s + c, 0)
    const counts = caps.map((c) => Math.floor((c / totalCap) * ordered.length))
    let rest = ordered.length - counts.reduce((s, c) => s + c, 0)
    for (let j = counts.length - 1; rest > 0; j = (j - 1 + counts.length) % counts.length, rest--) counts[j]++
    const bands: string[][] = bandRadii.map(() => [])
    for (const id of ordered) {
      let pick = -1
      let pickLoad = Infinity
      for (let j = 0; j < bands.length; j++) {
        if (bands[j].length >= counts[j]) continue
        const load = (bands[j].length + 0.5) / counts[j]
        if (load < pickLoad) {
          pick = j
          pickLoad = load
        }
      }
      bands[pick].push(id)
    }

    let tierOuter = outer
    let previousBand = -Infinity
    bands.forEach((band, j) => {
      if (!band.length) return
      const bandCirc = band.reduce((s, id) => s + slotOf(id), 0)
      // Slots proportional to footprint, spread over the full circle.
      const assigned: number[] = []
      let acc = 0
      for (const id of band) {
        const share = (slotOf(id) / bandCirc) * TAU
        assigned.push(acc + share / 2)
        acc += share
      }
      // Radius: neighbouring footprints must clear each other along the chord, not just the arc.
      let r = Math.max(bandRadii[j], previousBand + step)
      if (band.length > 1) {
        band.forEach((id, i) => {
          const next = band[(i + 1) % band.length]
          const delta = i + 1 < band.length ? assigned[i + 1] - assigned[i] : assigned[0] + TAU - assigned[i]
          const need = items.get(id)!.radius + items.get(next)!.radius + GAP
          r = Math.max(r, need / (2 * Math.sin(Math.min(delta, Math.PI) / 2)))
        })
      }
      previousBand = r
      // Rotate to match neighbours' angles (outer rings) or start at the top (first ring).
      const diffs = band.flatMap((id, i) => (desired.has(id) ? [desired.get(id)! - assigned[i]] : []))
      const offset = circularMean(diffs) ?? START
      band.forEach((id, i) => {
        const a = norm(assigned[i] + offset)
        angle.set(id, a)
        out[id] = { x: r * Math.cos(a), y: r * Math.sin(a) }
      })
      tierOuter = Math.max(tierOuter, r + Math.max(...band.map((id) => items.get(id)!.radius)))
    })
    outer = tierOuter
  }

  // Satellites on a small circle around their anchor, centred on the outward direction.
  for (const [anchor, sats] of satellitesOf) {
    const base = out[anchor]
    if (!base) continue
    const orbit = satelliteOrbit.get(anchor)!
    const outward = Math.hypot(base.x, base.y) < 1e-6 ? START : Math.atan2(base.y, base.x)
    const satR = Math.max(...sats.map((s) => nodeRadius(byId.get(s)!)))
    const slotAngle = (2 * satR + GAP / 2) / orbit
    const span = Math.min(TAU, sats.length * slotAngle)
    const full = span >= TAU - 1e-9
    sats.forEach((id, i) => {
      const a = full ? outward + (i / sats.length) * TAU : outward - span / 2 + slotAngle * (i + 0.5)
      out[id] = { x: base.x + orbit * Math.cos(a), y: base.y + orbit * Math.sin(a) }
    })
  }

  for (const id of Object.keys(out)) out[id] = { x: Math.round(out[id].x), y: Math.round(out[id].y) }
  return out
}
