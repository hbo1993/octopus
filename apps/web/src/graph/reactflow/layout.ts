import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force"

import type { Point } from "../geometry"
import { seededPositions, seededRandom } from "../seed"

/**
 * Organic layout for the React Flow implementation (UI_DESIGN §5 "If React Flow wins": d3-force in
 * a Web Worker). Pure and deterministic: the same ids, edges, fixed positions and seed always give
 * the same result, so it is unit-tested without the worker (layout.worker.ts only wraps it).
 */
export interface ForceLayoutInput {
  /** Every node to lay out, fixed ones included. Order matters for determinism (keep it stable). */
  nodeIds: string[]
  edges: [source: string, target: string][]
  /** Pinned nodes: held in place with fx/fy and returned unchanged. */
  fixed: Record<string, Point>
  seed: number
  /** "fast" = the M1.1 tuned settings (bench `&tuned=1`); default = production settings. */
  profile?: "default" | "fast"
}

export interface ForceLayoutResult {
  positions: Record<string, Point>
  ticks: number
}

/** Tuning (comparable to the fcose run: ideal edge length 110, strong repulsion, label-aware spacing). */
export const FORCE = {
  linkDistance: 110,
  charge: -420,
  chargeDistanceMax: 900,
  collideRadius: 34,
  gravity: 0.04,
  /** Barnes–Hut accuracy: 1.0 (default 0.9) trims ~15% with no visible change at these sizes. */
  theta: 1,
  alphaMin: 0.002,
  /** ~175 ticks instead of d3's default ~300 (0.0228): about 35% faster; seeded starts converge well. */
  alphaDecay: 0.035,
  /** Hard stop, so a pathological graph cannot keep the worker busy. */
  maxTicks: 600,
} as const

/**
 * M1.1 best-effort tuning (bench `&tuned=1`): faster cooling (~86 ticks), coarser Barnes–Hut and a
 * tick cap. On S/M it halves the simulation time with the same overlap count and edge-length spread
 * (task-4 report). Everything else matches FORCE so the two layouts look alike.
 */
export const FORCE_FAST = { ...FORCE, alphaDecay: 0.07, theta: 1.2, maxTicks: 150 } as const

interface SimNode extends SimulationNodeDatum {
  id: string
}

const round = (v: number) => Math.round(v * 10) / 10

export function forceLayout({ nodeIds, edges, fixed, seed, profile }: ForceLayoutInput): ForceLayoutResult {
  const F = profile === "fast" ? FORCE_FAST : FORCE
  const ids = new Set(nodeIds)
  const start = seededPositions(
    nodeIds.filter((id) => !fixed[id]),
    seed,
  )
  const nodes: SimNode[] = nodeIds.map((id) => {
    const pin = fixed[id]
    if (pin) return { id, x: pin.x, y: pin.y, fx: pin.x, fy: pin.y }
    return { id, x: start[id].x, y: start[id].y }
  })
  const links: SimulationLinkDatum<SimNode>[] = edges
    .filter(([s, t]) => s !== t && ids.has(s) && ids.has(t))
    .map(([source, target]) => ({ source, target }))

  const simulation = forceSimulation<SimNode>(nodes)
    // Never let d3-timer drive it: ticks run synchronously below (inside the worker).
    .stop()
    .randomSource(seededRandom(seed ^ 0x5eed))
    .alphaMin(F.alphaMin)
    .alphaDecay(F.alphaDecay)
    .force(
      "link",
      forceLink<SimNode, SimulationLinkDatum<SimNode>>(links)
        .id((d) => d.id)
        .distance(F.linkDistance),
    )
    .force("charge", forceManyBody<SimNode>().strength(F.charge).distanceMax(F.chargeDistanceMax).theta(F.theta))
    .force("collide", forceCollide<SimNode>(F.collideRadius).iterations(1))
    // Weak gravity keeps disconnected components near the centre without squashing the layout.
    .force("x", forceX<SimNode>(0).strength(F.gravity))
    .force("y", forceY<SimNode>(0).strength(F.gravity))

  let ticks = 0
  while (simulation.alpha() >= F.alphaMin && ticks < F.maxTicks) {
    simulation.tick()
    ticks++
  }

  const positions: Record<string, Point> = {}
  for (const n of nodes) {
    const pin = fixed[n.id]
    positions[n.id] = pin ? { x: pin.x, y: pin.y } : { x: round(n.x ?? 0), y: round(n.y ?? 0) }
  }
  return { positions, ticks }
}

/** Worker protocol (layout.worker.ts). */
export interface LayoutRequest extends ForceLayoutInput {
  requestId: number
}

export interface LayoutResponse extends ForceLayoutResult {
  requestId: number
  /** Time spent inside the simulation (diagnostic; the bench measures end to end). */
  computeMs: number
}

export function runLayoutRequest(request: LayoutRequest): LayoutResponse {
  const t0 = performance.now()
  const result = forceLayout(request)
  return { requestId: request.requestId, ...result, computeMs: Math.round(performance.now() - t0) }
}
