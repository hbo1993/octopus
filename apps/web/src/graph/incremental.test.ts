import { describe, expect, it } from "vitest"

import { distance } from "./geometry"
import { placeIncremental } from "./incremental"

describe("incremental placement", () => {
  it("expand keeps existing positions", () => {
    const existing = {
      focus: { x: 0, y: 0 },
      a: { x: 120, y: 0 },
      b: { x: -120, y: 0 },
      c: { x: 0, y: 120 },
    }
    const snapshot = structuredClone(existing)
    const newIds = ["n1", "n2", "n3", "n4", "n5", "n6"]
    const added = placeIncremental({
      positions: existing,
      nodeIds: ["focus", "a", "b", "c", ...newIds],
      edges: newIds.map((id) => ({ source: "a", target: id })),
      minGap: 70,
    })

    // 0 px displacement: existing nodes are neither moved nor returned, and the input is not mutated.
    expect(existing).toEqual(snapshot)
    for (const id of Object.keys(existing)) expect(added[id]).toBeUndefined()
    expect(Object.keys(added).sort()).toEqual([...newIds].sort())

    // New nodes sit near their parent.
    for (const id of newIds) expect(distance(added[id], existing.a)).toBeLessThanOrEqual(260)

    // No overlaps within the gap radius, among new nodes and against existing ones.
    const all: Record<string, { x: number; y: number }> = { ...existing, ...added }
    const ids = Object.keys(all)
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(distance(all[ids[i]], all[ids[j]])).toBeGreaterThanOrEqual(70)
      }
    }
  })

  it("is deterministic and places chains breadth-first", () => {
    const input = {
      positions: { root: { x: 0, y: 0 } },
      nodeIds: ["root", "child", "grandchild"],
      edges: [
        { source: "root", target: "child" },
        { source: "child", target: "grandchild" },
      ],
    }
    const first = placeIncremental(input)
    expect(placeIncremental(input)).toEqual(first)
    expect(distance(first.grandchild, first.child)).toBeLessThan(distance(first.grandchild, { x: 0, y: 0 }) + 1)
  })

  it("places disconnected newcomers in free space around the view", () => {
    const added = placeIncremental({ positions: { a: { x: 0, y: 0 } }, nodeIds: ["a", "lonely"], edges: [], minGap: 70 })
    expect(distance(added.lonely, { x: 0, y: 0 })).toBeGreaterThanOrEqual(70)
  })

  it("places nodes in an empty view", () => {
    const added = placeIncremental({ positions: {}, nodeIds: ["x", "y"], edges: [{ source: "x", target: "y" }] })
    expect(Object.keys(added).sort()).toEqual(["x", "y"])
    expect(distance(added.x, added.y)).toBeGreaterThanOrEqual(70)
  })
})
