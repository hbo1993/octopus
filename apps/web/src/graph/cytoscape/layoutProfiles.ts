import { seededRandom } from "../seed"

/**
 * Production fcose settings (M1.5 decision 2; ADR-0014 tuned profile): a spectral start (`randomize: true`)
 * then a short low-energy force refinement. Label boxes are kept up to FAST_LABEL_AWARE_MAX nodes (no
 * measurable cost at S, visibly fewer label collisions); above that they are dropped (≈ 35% faster at
 * M/L, where labels are below the LOD threshold at fit zoom anyway). The app caps a view at 300 nodes,
 * so it always lays out label-aware.
 */
export const FAST_LABEL_AWARE_MAX = 500

export function fcoseProfile(nodeCount: number) {
  return { quality: "default", randomize: true, nodeDimensionsIncludeLabels: nodeCount <= FAST_LABEL_AWARE_MAX, initialEnergyOnIncremental: 0.05 } as const
}

/**
 * Replace Math.random with a seeded PRNG and return an idempotent restore. fcose's spectral start samples
 * with Math.random and has no seed option; this keeps organic layouts reproducible. fcose computes
 * synchronously inside run() (animated or not; animation only tweens to the computed positions), and the
 * canvas restores before emitting any layoutstop callback, so only fcose's own computation ever sees the
 * seeded generator.
 */
export function seedMathRandom(seed: number): () => void {
  const original = Math.random
  Math.random = seededRandom(seed ^ 0xfc05e)
  let restored = false
  return () => {
    if (restored) return
    restored = true
    Math.random = original
  }
}
