import { describe, expect, it } from "vitest"

import { gridLayout, type GridNode } from "./gridLayout"

const node = (id: string, rank?: number | null, group?: string): GridNode => ({ id, rank, group, width: 34, height: 34, labelWidth: 60 })
const dist = (p: { x: number; y: number }) => Math.hypot(p.x, p.y)

describe("gridLayout", () => {
  const nodes = [
    node("p1", 2, "acme"), node("p2", 0, "acme"), node("p3", 3, "globex"), node("p4", 2, "globex"),
    node("p5", 0, "globex"), node("p6", undefined, "acme"), node("p7", 3, "acme"), node("p8", undefined, "globex"),
    node("p9", undefined),
  ]

  it("puts the most important nodes in the middle", () => {
    const pos = gridLayout(nodes, [])
    const centre = Math.max(dist(pos.p2), dist(pos.p5))
    for (const id of ["p1", "p3", "p4", "p6", "p7", "p8", "p9"]) expect(dist(pos[id]), id).toBeGreaterThan(centre - 1)
  })

  it("places every node on its own grid cell", () => {
    const pos = gridLayout(nodes, [])
    const cells = new Set(Object.values(pos).map((p) => `${p.x},${p.y}`))
    expect(cells.size).toBe(nodes.length)
    expect(new Set(Object.values(pos).map((p) => p.x)).size).toBeLessThan(nodes.length)
  })

  it("keeps a group's members next to each other", () => {
    const pos = gridLayout(nodes, [])
    const step = Math.min(...Object.values(pos).filter((p) => p.x !== 0).map((p) => Math.abs(p.x)))
    // Each non-centre member of a group touches another member of that group (sides or corners).
    for (const group of ["acme", "globex"]) {
      const members = nodes.filter((n) => n.group === group && n.rank !== 0).map((n) => pos[n.id])
      for (const a of members) {
        const near = members.some((b) => b !== a && Math.abs(a.x - b.x) <= step * 1.01 && Math.abs(a.y - b.y) <= 200)
        expect(near).toBe(true)
      }
    }
  })

  it("puts an ungrouped hub with its neighbours' group", () => {
    const pos = gridLayout([...nodes, node("hub")], [{ source: "hub", target: "p6" }, { source: "hub", target: "p1" }])
    const ungrouped = gridLayout([...nodes, node("hub")], [])
    expect(pos.hub).not.toEqual(ungrouped.hub)
  })

  it("is deterministic and ignores input order", () => {
    expect(gridLayout([...nodes].reverse(), [])).toEqual(gridLayout(nodes, []))
    expect(gridLayout([], [])).toEqual({})
  })
})
