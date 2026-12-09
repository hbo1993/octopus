/** Library-agnostic geometry for keyboard navigation on the graph canvas (UI_DESIGN §3b, §4.2). */

export interface Point {
  x: number
  y: number
}

export type Direction = "up" | "down" | "left" | "right"

/** Primary axis distance (positive = in the requested direction) and perpendicular offset. Screen coords: y grows downwards. */
function axes(dx: number, dy: number, direction: Direction): { primary: number; secondary: number } {
  switch (direction) {
    case "right":
      return { primary: dx, secondary: Math.abs(dy) }
    case "left":
      return { primary: -dx, secondary: Math.abs(dy) }
    case "down":
      return { primary: dy, secondary: Math.abs(dx) }
    case "up":
      return { primary: -dy, secondary: Math.abs(dx) }
  }
}

/**
 * The spatially nearest node from `fromId` in `direction`.
 * Candidates inside the 45° cone win; otherwise anything in the half-plane. Perpendicular offset is
 * penalised so "right" prefers a node straight to the right over a closer one far above. Ties break by id
 * so the result is deterministic.
 */
export function nearestInDirection(fromId: string, positions: Record<string, Point>, direction: Direction): string | null {
  const origin = positions[fromId]
  if (!origin) return null
  let best: { id: string; score: number; inCone: boolean } | null = null
  for (const [id, p] of Object.entries(positions)) {
    if (id === fromId) continue
    const { primary, secondary } = axes(p.x - origin.x, p.y - origin.y, direction)
    if (primary <= 0) continue
    const inCone = secondary <= primary
    const score = primary * primary + 4 * secondary * secondary
    if (
      !best ||
      (inCone && !best.inCone) ||
      (inCone === best.inCone && (score < best.score || (score === best.score && id < best.id)))
    ) {
      best = { id, score, inCone }
    }
  }
  return best?.id ?? null
}

export function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}
