import { describe, expect, it } from "vitest"

import { seededRandom } from "./seed"
import { ringLayout, type RingEdge, type RingNode } from "./ringLayout"

const node = (id: string, rank?: number | null, size = 34): RingNode => ({ id, rank, width: size, height: size, labelWidth: 60 })
const dist = (p: { x: number; y: number }) => Math.hypot(p.x, p.y)

/** Synthetic graph: `n` nodes, ranks cycling 0..3 then unranked, plus random edges and leaf hubs. */
function synthetic(n: number, seed = 7): { nodes: RingNode[]; edges: RingEdge[] } {
  const random = seededRandom(seed)
  const nodes: RingNode[] = []
  const edges: RingEdge[] = []
  for (let i = 0; i < n; i++) {
    const bucket = i % 7
    nodes.push(node(`n${i}`, bucket < 4 ? bucket : null, bucket === 6 ? 20 : 34))
  }
  for (let i = 0; i < n * 1.2; i++) {
    const a = Math.floor(random() * n)
    const b = Math.floor(random() * n)
    if (a !== b) edges.push({ source: `n${a}`, target: `n${b}` })
  }
  for (let i = 0; i < n / 10; i++) {
    nodes.push(node(`hub${i}`, null, 20))
    edges.push({ source: `hub${i}`, target: `n${i}` })
  }
  return { nodes, edges }
}

/** Nodes (not labels) never overlap, with a small margin. */
function expectNoOverlap(nodes: RingNode[], positions: Record<string, { x: number; y: number }>) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i]
      const b = nodes[j]
      const d = Math.hypot(positions[a.id].x - positions[b.id].x, positions[a.id].y - positions[b.id].y)
      expect(d, `${a.id} vs ${b.id}`).toBeGreaterThanOrEqual((Math.max(a.width, a.height) + Math.max(b.width, b.height)) / 2)
    }
  }
}

describe("ringLayout", () => {
  it("puts lower ranks nearer the centre and unranked nodes outermost", () => {
    const nodes = [node("m1", 0), node("m2", 0), node("s1", 1), node("s2", 1), node("s3", 1), node("i1", 2), node("mo1", 3), node("p1"), node("p2")]
    const edges = [{ source: "m1", target: "s1" }, { source: "p1", target: "m2" }, { source: "p1", target: "i1" }, { source: "p2", target: "mo1" }]
    const pos = ringLayout(nodes, edges)
    const ring = (ids: string[]) => ids.map((id) => dist(pos[id]))
    expect(Math.max(...ring(["m1", "m2"]))).toBeLessThan(Math.min(...ring(["s1", "s2", "s3"])))
    expect(Math.max(...ring(["s1", "s2", "s3"]))).toBeLessThan(dist(pos.i1))
    expect(dist(pos.i1)).toBeLessThan(dist(pos.mo1))
    expect(dist(pos.mo1)).toBeLessThan(Math.min(...ring(["p1", "p2"])))
    expectNoOverlap(nodes, pos)
  })

  it("centres a single top-ranked node", () => {
    const pos = ringLayout([node("a", 0), node("b", 1), node("c")], [{ source: "a", target: "b" }, { source: "b", target: "c" }])
    expect(pos.a).toEqual({ x: 0, y: 0 })
  })

  it("is deterministic and independent of input order", () => {
    const { nodes, edges } = synthetic(120)
    const first = ringLayout(nodes, edges)
    expect(ringLayout(nodes, edges)).toEqual(first)
    expect(ringLayout([...nodes].reverse(), [...edges].reverse())).toEqual(first)
  })

  it("never overlaps nodes, also for a few hundred nodes, and stays fast", () => {
    const { nodes, edges } = synthetic(300)
    const t0 = performance.now()
    const pos = ringLayout(nodes, edges)
    expect(performance.now() - t0).toBeLessThan(500)
    expect(Object.keys(pos)).toHaveLength(nodes.length)
    expectNoOverlap(nodes, pos)
  })

  it("grows the ring with node count and size", () => {
    const ring = (count: number, size: number) => {
      const nodes = Array.from({ length: count }, (_, i) => node(`n${i}`, 1, size))
      const pos = ringLayout([node("centre", 0), ...nodes], [])
      return Math.max(...nodes.map((n) => dist(pos[n.id])))
    }
    expect(ring(20, 34)).toBeGreaterThan(ring(6, 34))
    expect(ring(6, 80)).toBeGreaterThan(ring(6, 34))
  })

  it("keeps a one-link unranked hub next to its record", () => {
    const nodes = [node("a", 0), node("b", 0), node("c", 1), node("d", 1), node("x"), node("y"), node("event", null, 20)]
    const edges = [{ source: "a", target: "b" }, { source: "c", target: "x" }, { source: "d", target: "y" }, { source: "x", target: "y" }, { source: "event", target: "a" }]
    const pos = ringLayout(nodes, edges)
    const toA = Math.hypot(pos.event.x - pos.a.x, pos.event.y - pos.a.y)
    for (const other of ["b", "c", "d", "x", "y"]) {
      expect(toA).toBeLessThan(Math.hypot(pos.event.x - pos[other].x, pos.event.y - pos[other].y))
    }
    expectNoOverlap(nodes, pos)
  })

  it("places outer nodes on the side of their connections", () => {
    // Two centre nodes on opposite sides; each outer node links to one of them.
    const nodes = [node("left", 0), node("right", 0), node("l1"), node("l2"), node("r1"), node("r2"), node("solo1"), node("solo2")]
    const edges = [
      { source: "l1", target: "left" }, { source: "l2", target: "left" }, { source: "l1", target: "l2" },
      { source: "r1", target: "right" }, { source: "r2", target: "right" }, { source: "r1", target: "r2" },
    ]
    const pos = ringLayout(nodes, edges)
    const d = (a: string, b: string) => Math.hypot(pos[a].x - pos[b].x, pos[a].y - pos[b].y)
    expect(d("l1", "left")).toBeLessThan(d("l1", "right"))
    expect(d("r2", "right")).toBeLessThan(d("r2", "left"))
  })

  it("handles empty input and graphs without ranks", () => {
    expect(ringLayout([], [])).toEqual({})
    const nodes = [node("a"), node("b"), node("c")]
    const pos = ringLayout(nodes, [{ source: "a", target: "b" }])
    expectNoOverlap(nodes, pos)
  })
})
