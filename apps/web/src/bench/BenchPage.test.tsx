import { act, render, screen, waitFor } from "@testing-library/react"
import { useEffect, useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BenchDataset, BenchNode } from "../../bench/types"
import type { GraphCanvasHandle, GraphCanvasProps } from "@/graph/types"

import { liveStreamStep, maxDisplacement, shortestPath, syntheticAdditions } from "./benchHooks"
import { BenchPage } from "./BenchPage"
import { loadDataset, parseBenchSearch } from "./params"
import { claimMark, renderedCounts, toCanvasElements } from "./styleMap"

/**
 * Stand-in for the library implementation: a finished organic layout reports every node (like
 * fcose's layoutstop); new nodes without a position get one incrementally (existing ones never move).
 */
const canvas = vi.hoisted(() => ({ props: null as GraphCanvasProps | null, positions: {} as Record<string, { x: number; y: number }> }))
const FakeCanvas = vi.hoisted(() => ({ lib: "", compute: "n/a" as "worker" | "main" | "n/a" }))
function fakeCanvasFor(lib: string) {
  return ({ ref, ...props }: GraphCanvasProps & { ref?: React.Ref<GraphCanvasHandle> }) => {
    canvas.props = props
    FakeCanvas.lib = lib
    useImperativeHandle(ref, () => ({
      fit: () => {},
      center: () => {},
      screenPositionOf: (id: string) => canvas.positions[id] ?? null,
      zoomBy: () => {},
      nodePositions: () => ({ ...canvas.positions }),
      layoutCompute: () => FakeCanvas.compute,
    }))
    const { runToken } = props.layout
    useEffect(() => {
      if (runToken === undefined) return
      const delta: Record<string, { x: number; y: number }> = {}
      props.elements.nodes.filter((n) => !n.association).forEach((n, i) => (delta[n.id] = { x: i * 10, y: 0 }))
      canvas.positions = { ...delta }
      props.on.positionsChanged(delta)
      // eslint-disable-next-line react-hooks/exhaustive-deps -- layout runs only when the token changes
    }, [runToken])
    useEffect(() => {
      const fresh = props.elements.nodes.filter((n) => !n.association && !canvas.positions[n.id])
      if (!fresh.length || runToken === undefined) return
      const delta: Record<string, { x: number; y: number }> = {}
      fresh.forEach((n, i) => (delta[n.id] = { x: -100 - i * 10, y: 50 }))
      Object.assign(canvas.positions, delta)
      props.on.positionsChanged(delta)
    })
    return <div data-testid="fake-canvas" />
  }
}
vi.mock("@/graph/cytoscape/CytoscapeCanvas", () => ({ CytoscapeCanvas: fakeCanvasFor("cytoscape") }))
vi.mock("@/graph/reactflow/ReactFlowCanvas", () => ({ ReactFlowCanvas: fakeCanvasFor("reactflow") }))

afterEach(() => {
  FakeCanvas.compute = "n/a"
  canvas.props = null
  canvas.positions = {}
  window.history.replaceState(null, "", "/")
})

const node = (id: string, extra: Partial<BenchNode> = {}): BenchNode => ({
  id,
  label: `Demo ${id}`,
  typeKey: "person",
  color: "#16a34a",
  isDraft: false,
  shape: "ellipse",
  iconKey: "user",
  badges: [],
  claim: null,
  association: null,
  ...extra,
})

function chain(): BenchDataset {
  // f — a — b — c, plus d attached to f and an isolated z.
  const nodes = ["f", "a", "b", "c", "d", "z"].map((id) => node(id))
  const edge = (id: string, source: string, target: string) => ({ id, source, target, label: "relates to", symmetric: false })
  return {
    name: "S",
    seed: 1,
    ontology: { nodeTypes: [{ key: "person", label: "Person", color: "#16a34a", shape: "ellipse", iconKey: "user", association: false }], relationshipTypes: [] },
    elements: { nodes, edges: [edge("e1", "f", "a"), edge("e2", "a", "b"), edge("e3", "b", "c"), edge("e4", "d", "f")] },
    focusId: "f",
  }
}

describe("styleMap", () => {
  it("toCanvasElements caps by BFS from focus", () => {
    const capped = toCanvasElements(chain(), 3)
    expect(capped.nodes.map((n) => n.id)).toEqual(["f", "a", "d"])
    expect(capped.edges.map((e) => e.id).sort()).toEqual(["e1", "e4"])

    // Under the cap: everything, including disconnected nodes, focus first.
    const all = toCanvasElements(chain(), 100)
    expect(all.nodes.map((n) => n.id)).toEqual(["f", "a", "d", "b", "c", "z"])
    expect(all.edges).toHaveLength(4)
  })

  it("maps ontology data onto the canvas contract without hardcoding types in the adapter", async () => {
    const ds = await loadDataset("S")
    const els = toCanvasElements(ds, 1500)
    expect(els.nodes).toHaveLength(300)
    const assoc = els.nodes.find((n) => n.association)!
    const raw = ds.elements.nodes.find((n) => n.id === assoc.id)!
    expect(assoc.association).toEqual({ sourceId: raw.association!.participants[0], targetId: raw.association!.participants[1] })
    expect(els.nodes.find((n) => n.badges?.length)!.badges!.every((b) => b.length <= 2)).toBe(true)
    expect(claimMark({ claimType: "fact", verification: "disputed" })).toBe("disputed")
    expect(claimMark({ claimType: "fact", verification: "verified" })).toBeUndefined()
    // Associations are drawn as edges: not counted as nodes.
    expect(renderedCounts(els).nodes).toBe(300 - els.nodes.filter((n) => n.association).length)
  })

  it("L capped at 1500 renders 1500 nodes around the focus", async () => {
    const ds = await loadDataset("L")
    const els = toCanvasElements(ds, 1500)
    expect(els.nodes).toHaveLength(1500)
    expect(els.nodes[0].id).toBe(ds.focusId)
  })
})

describe("bench hooks helpers", () => {
  it("maxDisplacement ignores new nodes and measures moved ones", () => {
    expect(maxDisplacement({ a: { x: 0, y: 0 } }, { a: { x: 0, y: 0 }, b: { x: 99, y: 99 } })).toBe(0)
    expect(maxDisplacement({ a: { x: 0, y: 0 } }, { a: { x: 3, y: 4 } })).toBe(5)
  })

  it("synthetic additions respect relationship endpoint rules and are deterministic", async () => {
    const ds = await loadDataset("M")
    const els = toCanvasElements(ds, 1500)
    const add = syntheticAdditions(els, 20, ds.ontology, 1)
    expect(add).toEqual(syntheticAdditions(els, 20, ds.ontology, 1))
    expect(add.nodes).toHaveLength(20)
    const types = new Map([...els.nodes, ...add.nodes].map((n) => [n.id, n.typeKey]))
    for (const e of add.edges) {
      const rel = ds.ontology.relationshipTypes.find((r) => r.forwardLabel === e.label)!
      if (rel.sourceTypes) expect(rel.sourceTypes).toContain(types.get(e.source))
      if (rel.targetTypes) expect(rel.targetTypes).toContain(types.get(e.target))
    }
  })

  it("live stream adds, updates and removes in place", async () => {
    const ds = await loadDataset("S")
    let els = toCanvasElements(ds, 1500)
    const ids = new Set(els.nodes.map((n) => n.id))
    const added = liveStreamStep(els, 0, ds.ontology)
    expect(added.elements.nodes.length).toBe(els.nodes.length + 1)
    els = added.elements
    const updated = liveStreamStep(els, 1, ds.ontology)
    expect(updated.elements.nodes.length).toBe(els.nodes.length)
    expect(updated.halo).toBeDefined()
    els = updated.elements
    const removed = liveStreamStep(els, 2, ds.ontology)
    expect(new Set(removed.elements.nodes.map((n) => n.id))).toEqual(ids)
  })

  it("shortestPath finds the BFS path", () => {
    expect(shortestPath(toCanvasElements(chain(), 100), "d", "c")).toEqual(["d", "f", "a", "b", "c"])
    expect(shortestPath(toCanvasElements(chain(), 100), "d", "z")).toBeNull()
  })
})

describe("BenchPage", () => {
  it("parses search params with safe defaults", () => {
    expect(parseBenchSearch("")).toEqual({ lib: "cytoscape", dataset: "M", cap: 1500, lod: 0.4, connect: false })
    expect(parseBenchSearch("?lib=reactflow&dataset=hub&theme=dark&cap=200&lod=0&connect=1")).toEqual({
      lib: "reactflow",
      dataset: "hub",
      theme: "dark",
      cap: 200,
      lod: 0,
      connect: true,
    })
    expect(parseBenchSearch("?dataset=evil&cap=-3")).toMatchObject({ dataset: "M", cap: 1500 })
  })

  it("loads the dataset into GraphCanvas, exposes the hooks and measures zero displacement on add", async () => {
    window.history.replaceState(null, "", "/__bench?lib=cytoscape&dataset=S")
    render(<BenchPage />)
    expect(screen.getByRole("status")).toHaveTextContent("Loading dataset S")
    await waitFor(() => expect(window.__octopusBench).toBeDefined())
    const bench = window.__octopusBench!
    await bench.ready
    expect(bench.dataset).toBe("S")
    // The first layout is cold; no warm run yet. Layouts run without animation on the bench.
    expect(bench.layoutMs().cold).toBeGreaterThanOrEqual(0)
    expect(bench.layoutMs().warm).toBeNull()
    expect(canvas.props!.layout.animate).toBe(false)
    expect(canvas.props!.interaction.connect).toBe(false)
    let relayout!: Promise<number>
    await act(async () => {
      relayout = bench.runLayout()
    })
    const warm = await act(async () => relayout)
    expect(bench.layoutMs().warm).toBe(warm)
    const counts = bench.visibleCounts()
    expect(counts.nodes).toBe(renderedCounts(canvas.props!.elements).nodes)
    expect(canvas.props!.interaction.lasso).toBe(true)

    // act() flushes the element update only when its callback settles, so start inside, await after.
    let pending!: Promise<{ maxDisplacementPx: number }>
    await act(async () => {
      pending = bench.addNodes(20)
    })
    const result = await act(async () => pending)
    expect(result.maxDisplacementPx).toBe(0)
    expect(bench.visibleCounts().nodes).toBe(counts.nodes + 20)

    act(() => bench.highlightPath([["a", "b"]]))
    expect(canvas.props!.overlays).toMatchObject({ paths: [["a", "b"]], dimOthers: true })
  })

  it("renders React Flow through the same GraphCanvas contract and hooks", async () => {
    window.history.replaceState(null, "", "/__bench?lib=reactflow&dataset=S")
    render(<BenchPage />)
    await waitFor(() => expect(window.__octopusBench).toBeDefined())
    const bench = window.__octopusBench!
    await bench.ready
    expect(FakeCanvas.lib).toBe("reactflow")
    expect(bench.lib).toBe("reactflow")
    const counts = bench.visibleCounts()
    expect(counts.nodes).toBe(renderedCounts(canvas.props!.elements).nodes)
    expect(counts).toHaveProperty("domNodes")
  })

  it("propagates where the layout ran, so a silent worker fallback is visible", async () => {
    FakeCanvas.compute = "worker"
    window.history.replaceState(null, "", "/__bench?lib=reactflow&dataset=S")
    render(<BenchPage />)
    await waitFor(() => expect(window.__octopusBench).toBeDefined())
    const bench = window.__octopusBench!
    await bench.ready
    expect(bench.layoutCompute()).toBe("worker")
    FakeCanvas.compute = "main"
    expect(bench.layoutCompute()).toBe("main")
  })

  it("connect=1 turns on drag-to-connect with ontology endpoint rules and records requests", async () => {
    window.history.replaceState(null, "", "/__bench?lib=cytoscape&dataset=S&connect=1")
    render(<BenchPage />)
    await waitFor(() => expect(window.__octopusBench).toBeDefined())
    const bench = window.__octopusBench!
    await bench.ready
    const { interaction, elements, on } = canvas.props!
    expect(interaction).toMatchObject({ connect: true, connectMode: true })
    const [a, b] = elements.nodes
    expect(typeof interaction.canConnect?.(a.id, b.id)).toBe("boolean")
    expect(interaction.canConnect?.(a.id, "missing")).toBe(false)
    act(() => on.connectRequest(a.id, b.id))
    expect(bench.connectRequests()).toEqual([[a.id, b.id]])
    expect(screen.getByTestId("bench-live")).toHaveTextContent(`Connect request: ${a.label} to ${b.label}`)
  })
})
