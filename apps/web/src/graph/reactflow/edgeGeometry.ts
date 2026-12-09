import { NODE_SIZE } from "./elements"

/** Gap between parallel edges at their midpoint; large bundles share a capped total spread. */
const PARALLEL_SPACING = 16
const PARALLEL_MAX_SPREAD = 240
/** Edges stop at the node outline so the arrowhead stays visible. */
const TRIM = NODE_SIZE / 2 + 2
const ARROW_LENGTH = 9
const ARROW_HALF_WIDTH = 4.5

export interface EdgeGeometry {
  path: string
  /** Arrowhead polygon at the target end; null for symmetric edges. */
  arrow: string | null
  labelX: number
  labelY: number
}

const fmt = (v: number) => Math.round(v * 10) / 10

/**
 * Straight edge, or a quadratic curve fanned out from its parallel siblings, trimmed to the node
 * outlines. Pure, so it can be tested without rendering.
 */
export function edgeGeometry(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  opts: { parallelIndex: number; parallelCount: number; reversed: boolean; symmetric: boolean },
): EdgeGeometry {
  const dx = tx - sx
  const dy = ty - sy
  const len = Math.hypot(dx, dy) || 1
  // Perpendicular in the pair's canonical direction, so A→B and B→A siblings fan to different sides.
  const sign = opts.reversed ? -1 : 1
  const px = (-dy / len) * sign
  const py = (dx / len) * sign
  const step = Math.min(PARALLEL_SPACING, PARALLEL_MAX_SPREAD / Math.max(1, opts.parallelCount - 1))
  // The control point sits twice as far out as the curve's midpoint.
  const offset = (opts.parallelIndex - (opts.parallelCount - 1) / 2) * step * 2
  const cx = (sx + tx) / 2 + px * offset
  const cy = (sy + ty) / 2 + py * offset
  // Trim along the tangent at each end (towards the control point).
  const toward = (x: number, y: number, ax: number, ay: number, d: number) => {
    const l = Math.hypot(ax - x, ay - y) || 1
    return { x: x + ((ax - x) / l) * d, y: y + ((ay - y) / l) * d, ux: (ax - x) / l, uy: (ay - y) / l }
  }
  const start = toward(sx, sy, cx, cy, Math.min(TRIM, len / 3))
  const end = toward(tx, ty, cx, cy, Math.min(TRIM, len / 3))
  const curved = offset !== 0
  let arrow: string | null = null
  let ex = end.x
  let ey = end.y
  if (!opts.symmetric) {
    // end.ux/uy point from the target back along the edge.
    const bx = end.x + end.ux * ARROW_LENGTH
    const by = end.y + end.uy * ARROW_LENGTH
    arrow = `M${fmt(end.x)} ${fmt(end.y)}L${fmt(bx - end.uy * ARROW_HALF_WIDTH)} ${fmt(by + end.ux * ARROW_HALF_WIDTH)}L${fmt(bx + end.uy * ARROW_HALF_WIDTH)} ${fmt(by - end.ux * ARROW_HALF_WIDTH)}Z`
    ex = bx
    ey = by
  }
  const path = curved
    ? `M${fmt(start.x)} ${fmt(start.y)}Q${fmt(cx)} ${fmt(cy)} ${fmt(ex)} ${fmt(ey)}`
    : `M${fmt(start.x)} ${fmt(start.y)}L${fmt(ex)} ${fmt(ey)}`
  // Point on the curve at t = 0.5.
  const labelX = curved ? 0.25 * sx + 0.5 * cx + 0.25 * tx : (sx + tx) / 2
  const labelY = curved ? 0.25 * sy + 0.5 * cy + 0.25 * ty : (sy + ty) / 2
  return { path, arrow, labelX, labelY }
}
