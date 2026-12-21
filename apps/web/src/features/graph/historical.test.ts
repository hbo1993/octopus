import { describe, expect, it } from "vitest"

import type { ReplaySnapshot } from "./api"
import { edgesAmong, historicalNeighbourhood } from "./historical"

const type = { id: "t", key: "person", label: "Person", color: null }
const node = (id: string) => ({ id, display_name: id.toUpperCase(), type, is_draft: false, depth: 0, expandable: false })
const edge = (id: string, source_id: string, target_id: string) => ({ id, source_id, target_id, label: "knows", inverse_label: "known by", is_symmetric: false, type_key: "knows" })
const snapshot = {
  nodes: ["a", "b", "c", "d"].map(node),
  edges: [edge("ab", "a", "b"), edge("bc", "b", "c"), edge("cd", "c", "d")],
  attributes: {},
  truncated: false,
} as ReplaySnapshot

describe("historicalNeighbourhood", () => {
  it("walks relationships both ways up to the depth, like the live neighbourhood", () => {
    const one = historicalNeighbourhood(snapshot, "b", 1, 300)
    expect(one.nodes.map((n) => [n.id, n.depth])).toEqual([["b", 0], ["a", 1], ["c", 1]])
    expect(one.edges.map((e) => e.id).sort()).toEqual(["ab", "bc"])
    expect(one.nodes.find((n) => n.id === "c")?.expandable).toBe(true)
    expect(historicalNeighbourhood(snapshot, "b", 2, 300).nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c", "d"])
  })

  it("returns nothing for a record that didn't exist then, never live data", () => {
    const missing = historicalNeighbourhood(snapshot, "z", 2, 300)
    expect(missing.nodes).toEqual([])
    expect(missing.edges).toEqual([])
  })

  it("shows the whole snapshot up to the limit, and marks it truncated", () => {
    const all = historicalNeighbourhood(snapshot, "a", 1, 3, true)
    expect(all.nodes).toHaveLength(3)
    expect(all.truncated).toBe(true)
  })

  it("keeps only relationships whose two ends are shown", () => {
    expect(edgesAmong(snapshot, new Set(["a", "b", "d"])).map((e) => e.id)).toEqual(["ab"])
  })
})
