import type { Point } from "./geometry"

/** Stable 32-bit hash (FNV-1a) of a string, e.g. the focus id → default layout seed. */
export function seedFromString(value: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** mulberry32: small deterministic PRNG returning floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Deterministic starting positions for a force layout. fcose has no seed option (2.2), so the
 * organic layout starts from these with `randomize: false`. Ids are sorted so the result does not
 * depend on element order.
 */
export function seededPositions(ids: string[], seed: number, spacing = 90): Record<string, Point> {
  const random = seededRandom(seed)
  const side = Math.max(1, Math.ceil(Math.sqrt(ids.length))) * spacing
  const out: Record<string, Point> = {}
  for (const id of [...ids].sort()) {
    out[id] = { x: Math.round((random() - 0.5) * side), y: Math.round((random() - 0.5) * side) }
  }
  return out
}
