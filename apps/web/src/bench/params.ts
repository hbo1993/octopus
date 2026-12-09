import type { BenchDataset, BenchDatasetName } from "../../bench/types"

export const DATASETS: BenchDatasetName[] = ["S", "M", "L", "hub", "parallel", "labels"]
export const LIBS = ["cytoscape", "reactflow"] as const
export type BenchLib = (typeof LIBS)[number]

export interface BenchParams {
  lib: BenchLib
  dataset: BenchDatasetName
  theme?: "light" | "dark"
  cap: number
  /** lod.labelZoomThreshold; 0 disables label LOD. */
  lod: number
  /** &connect=1: drag-to-connect mode on (both libraries). */
  connect: boolean
  /** &tuned=1: each library's best-effort tuned layout settings (layout.profile "fast"); default = production settings. */
  tuned: boolean
  /** &ontology=strict: drop any-to-any relationship types, so invalid connect targets exist (and dim). */
  ontology: "default" | "strict"
  /** &cull=0|1: force React Flow viewport culling off/on (M1.1 control run); absent = adapter default (cull above 150 nodes). */
  cull?: boolean
}

export function parseBenchSearch(search: string): BenchParams {
  const q = new URLSearchParams(search)
  const lib = LIBS.find((l) => l === q.get("lib")) ?? "cytoscape"
  const dataset = DATASETS.find((d) => d === q.get("dataset")) ?? "M"
  const theme = q.get("theme") === "dark" ? "dark" : q.get("theme") === "light" ? "light" : undefined
  const cap = Number(q.get("cap"))
  const lod = Number(q.get("lod"))
  return {
    lib,
    dataset,
    ...(theme ? { theme } : {}),
    cap: Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 1500,
    lod: q.has("lod") && Number.isFinite(lod) && lod >= 0 ? lod : 0.4,
    connect: q.get("connect") === "1",
    tuned: q.get("tuned") === "1",
    ontology: q.get("ontology") === "strict" ? "strict" : "default",
    ...(q.get("cull") === "0" ? { cull: false } : q.get("cull") === "1" ? { cull: true } : {}),
  }
}

// Lazy per-file loaders: each fixture becomes its own dev chunk, fetched on demand.
const fixtures = import.meta.glob<BenchDataset>("../../../../fixtures/synthetic/graph-bench/*.json", { import: "default" })

export function loadDataset(name: BenchDatasetName): Promise<BenchDataset> {
  const key = Object.keys(fixtures).find((k) => k.endsWith(`/${name}.json`))
  return key ? fixtures[key]() : Promise.reject(new Error(`Unknown dataset ${name}`))
}

export function withSearch(patch: Partial<Record<keyof BenchParams, string>>) {
  const q = new URLSearchParams(window.location.search)
  for (const [k, v] of Object.entries(patch)) q.set(k, v)
  return `${window.location.pathname}?${q.toString()}`
}
