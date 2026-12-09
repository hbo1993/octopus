import { seededRandom } from "../seed"

/**
 * fcose options per layout profile. "default" = production (seeded start, label-aware, CP3).
 * "fast" = the M1.1 best-effort tuning (bench `&tuned=1`): a spectral start (`randomize: true`) then a
 * short low-energy force refinement. Label boxes are kept up to FAST_LABEL_AWARE_MAX nodes (no
 * measurable cost at S, visibly fewer label collisions); above that they are dropped (≈ 35% faster at
 * M/L, where labels are below the LOD threshold at fit zoom anyway). See the task-4 report.
 */
export const FAST_LABEL_AWARE_MAX = 500

export function fcoseProfile(profile: "default" | "fast" | undefined, nodeCount: number) {
  // fcose writes initialEnergyOnIncremental into a module-global constant, so the default profile sets
  // fcose's own default (0.3) explicitly: a fast run can never leak into a later production run.
  if (profile !== "fast") return { quality: "default", randomize: false, nodeDimensionsIncludeLabels: true, initialEnergyOnIncremental: 0.3 } as const
  return { quality: "default", randomize: true, nodeDimensionsIncludeLabels: nodeCount <= FAST_LABEL_AWARE_MAX, initialEnergyOnIncremental: 0.05 } as const
}

/**
 * Replace Math.random with a seeded PRNG and return an idempotent restore. fcose's spectral start samples
 * with Math.random and has no seed option; this keeps the "fast" profile reproducible. The layout runs
 * synchronously (animate: false); the canvas restores before emitting any layoutstop callback, so only
 * fcose's own computation ever sees the seeded generator.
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
