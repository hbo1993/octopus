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

  it("keeps each group in its own block, apart from other groups", () => {
    const pos = gridLayout(nodes, [])
    const outer = nodes.filter((n) => n.rank !== 0)
    // The closest other non-centre node to every member is a member of the same group (or bucket).
    for (const a of outer) {
      const nearest = outer.filter((b) => b !== a)
        .sort((x, y) => Math.hypot(pos[x.id].x - pos[a.id].x, pos[x.id].y - pos[a.id].y)
          - Math.hypot(pos[y.id].x - pos[a.id].x, pos[y.id].y - pos[a.id].y))[0]
      if (a.group) expect(nearest.group, a.id).toBe(a.group)
    }
  })

  it("puts the member linked to the middle on the side facing it", () => {
    const pos = gridLayout(nodes, [{ source: "p7", target: "p2" }])
    const acme = ["p1", "p6", "p7"].map((id) => dist(pos[id]))
    expect(dist(pos.p7)).toBe(Math.min(...acme))
  })

  it("puts an ungrouped hub with its neighbours' group", () => {
    const pos = gridLayout([...nodes, node("hub")], [{ source: "hub", target: "p6" }, { source: "hub", target: "p1" }])
    const ungrouped = gridLayout([...nodes, node("hub")], [])
    expect(pos.hub).not.toEqual(ungrouped.hub)
  })

  it("lays many groups out in rows of blocks, not around a ring", () => {
    const many: GridNode[] = [node("boss", 0, "c0")]
    for (let g = 0; g < 10; g++) for (let i = 0; i < 2 + (g % 4); i++) many.push(node(`g${g}-${i}`, 2, `company${g}`))
    const pos = gridLayout(many, [])
    expect(pos.boss).toEqual({ x: 0, y: 0 })
    // Every block's first member sits in one of a few rows: the blocks line up on shared row heights.
    const rows = new Set(Array.from({ length: 10 }, (_, g) => {
      const ys = many.filter((n) => n.group === `company${g}`).map((n) => pos[n.id].y)
      return Math.round((Math.min(...ys) + Math.max(...ys)) / 2)
    }))
    expect(rows.size).toBeLessThanOrEqual(4)
    // No two nodes share a spot.
    expect(new Set(Object.values(pos).map((p) => `${p.x},${p.y}`)).size).toBe(many.length)
  })

  it("is deterministic and ignores input order", () => {
    expect(gridLayout([...nodes].reverse(), [])).toEqual(gridLayout(nodes, []))
    expect(gridLayout([], [])).toEqual({})
  })
})
