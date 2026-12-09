import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { BENCH_SEED, DATASET_NAMES, fixturesDir, generateDataset, HUB_DEGREE, PARALLEL_EDGES, serializeDataset } from "./generate.ts"
import type { BenchDataset } from "./types.ts"

afterEach(() => vi.restoreAllMocks())

// Generation is O(n²) and L takes seconds: generate each dataset once per module (tests never mutate it).
const cache = new Map<BenchDataset["name"], BenchDataset>()
const gen = (name: BenchDataset["name"]) => cache.get(name) ?? cache.set(name, generateDataset(name, BENCH_SEED)).get(name)!

function degrees(d: BenchDataset): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const e of d.elements.edges) {
    for (const [a, b] of [[e.source, e.target], [e.target, e.source]]) {
      out.set(a, (out.get(a) ?? new Set()).add(b))
    }
  }
  return out
}

describe("graph bench datasets", () => {
  it("same seed produces identical JSON", () => {
    for (const name of DATASET_NAMES) {
      // A fresh second generation, not the cached one.
      expect(serializeDataset(generateDataset(name, BENCH_SEED))).toBe(serializeDataset(gen(name)))
    }
    expect(serializeDataset(generateDataset("S", 1))).not.toBe(serializeDataset(generateDataset("S", 2)))
  }, 30_000)

  it("counts per dataset", () => {
    const counts = (n: BenchDataset["name"]) => {
      const d = gen(n)
      return [d.elements.nodes.length, d.elements.edges.length]
    }
    expect(counts("S")).toEqual([300, 700])
    expect(counts("M")).toEqual([1000, 2500])
    expect(counts("L")).toEqual([5000, 12000])

    const hub = gen("hub")
    const deg = degrees(hub)
    expect(deg.get(hub.focusId)?.size).toBe(HUB_DEGREE)
    expect([...deg.values()].filter((s) => s.size === HUB_DEGREE)).toHaveLength(1)

    const parallel = gen("parallel")
    const pairs = new Map<string, number>()
    for (const e of parallel.elements.edges) {
      const key = [e.source, e.target].sort().join("|")
      pairs.set(key, (pairs.get(key) ?? 0) + 1)
    }
    expect(Math.max(...pairs.values())).toBe(PARALLEL_EDGES)
    expect([...pairs.values()].filter((n) => n > 1)).toEqual([PARALLEL_EDGES])

    const labels = gen("labels").elements.nodes.map((n) => n.label)
    expect(labels.filter((l) => /[À-ɏ]/.test(l)).length).toBeGreaterThanOrEqual(10)
    expect(labels.filter((l) => /\p{Script=Arabic}/u.test(l)).length).toBeGreaterThanOrEqual(10)
    expect(labels.filter((l) => /\p{Script=Han}/u.test(l)).length).toBeGreaterThanOrEqual(10)
    // Review Focus 5: long labels in every script, not just Latin.
    const long = labels.filter((l) => l.length >= 80)
    const arabic = /\p{Script=Arabic}/u
    const han = /\p{Script=Han}/u
    expect(long.filter((l) => !arabic.test(l) && !han.test(l)).length).toBeGreaterThanOrEqual(3)
    expect(long.filter((l) => arabic.test(l)).length).toBeGreaterThanOrEqual(3)
    expect(long.filter((l) => han.test(l)).length).toBeGreaterThanOrEqual(3)
  })

  it("ontology has 10 node types (2 association) and 12 relationship types", () => {
    const { ontology } = gen("S")
    expect(ontology.nodeTypes).toHaveLength(10)
    expect(ontology.nodeTypes.filter((t) => t.association)).toHaveLength(2)
    expect(ontology.relationshipTypes).toHaveLength(12)
  })

  it("edges respect endpoint rules", () => {
    for (const name of DATASET_NAMES) {
      const d = gen(name)
      const types = new Map(d.elements.nodes.map((n) => [n.id, n.typeKey]))
      const rels = new Map(d.ontology.relationshipTypes.map((r) => [r.forwardLabel, r]))
      const ids = new Set<string>()
      for (const e of d.elements.edges) {
        expect(ids.has(e.id)).toBe(false)
        ids.add(e.id)
        const rel = rels.get(e.label)!
        expect(rel).toBeDefined()
        expect(rel.symmetric).toBe(e.symmetric)
        if (rel.sourceTypes) expect(rel.sourceTypes).toContain(types.get(e.source))
        if (rel.targetTypes) expect(rel.targetTypes).toContain(types.get(e.target))
        if (e.symmetric) expect(e.source < e.target).toBe(true)
        expect(e.source).not.toBe(e.target)
      }
      for (const n of d.elements.nodes) {
        const assoc = d.ontology.nodeTypes.find((t) => t.key === n.typeKey)!.association
        expect(n.association !== null).toBe(assoc)
        if (n.association) {
          expect(new Set(n.association.participants).size).toBe(2)
          const linked = d.elements.edges.filter((e) => e.source === n.id).map((e) => e.target)
          expect(linked.sort()).toEqual([...n.association.participants].sort())
        }
      }
    }
  })

  it("no Math.random used", () => {
    const spy = vi.spyOn(Math, "random")
    // Fresh generations: the cache would hide a Math.random call.
    for (const name of DATASET_NAMES) generateDataset(name, BENCH_SEED)
    expect(spy).not.toHaveBeenCalled()
  }, 30_000)

  it("committed fixtures match the generator", () => {
    for (const name of DATASET_NAMES) {
      const committed = readFileSync(path.join(fixturesDir(), `${name}.json`), "utf8")
      expect(committed).toBe(serializeDataset(gen(name)))
    }
  }, 30_000)
})
