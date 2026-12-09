import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useEffect, useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BenchDataset, BenchNode } from "../../bench/types"
import type { GraphCanvasHandle, GraphCanvasProps } from "@/graph/types"

import { liveStreamStep, maxDisplacement, shortestPath, syntheticAdditions } from "./benchHooks"
import { BenchPage } from "./BenchPage"
import { benchChoices, renderedPath, renderedRelationships, strictOntology, toRelationshipTypes } from "./benchOntology"
import { loadDataset, parseBenchSearch } from "./params"
import { claimMark, renderedCounts, toCanvasElements } from "./styleMap"

/**
 * Stand-in for the library implementation: a finished organic layout reports every node (like
 * fcose's layoutstop); new nodes without a position get one incrementally (existing ones never move).
 */
const canvas = vi.hoisted(() => ({ props: null as GraphCanvasProps | null, positions: {} as Record<string, { x: number; y: number }>, layouts: 0, silent: false }))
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
      if (runToken === undefined || canvas.silent) return
      canvas.layouts++
      const delta: Record<string, { x: number; y: number }> = {}
      props.elements.nodes.filter((n) => !n.association).forEach((n, i) => (delta[n.id] = { x: i * 10, y: 0 }))
      canvas.positions = { ...delta }
      if (Object.keys(delta).length) props.on.positionsChanged(delta)
      // Like both adapters: an explicit "done" signal, also when there was nothing to lay out.
      props.on.layoutDone?.({ runToken, ms: 1 })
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
const release = vi.hoisted(() => ({ fn: null as null | ReturnType<typeof import("vitest").vi.fn> }))
vi.mock("@/graph/preload", async () => {
  const { vi } = await import("vitest")
  release.fn = vi.fn()
  return { holdGraphImplementation: vi.fn(() => release.fn) }
})
vi.mock("./params", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./params")>()
  return { ...actual, loadDataset: vi.fn(actual.loadDataset) }
})

afterEach(() => {
  FakeCanvas.compute = "n/a"
  canvas.props = null
  canvas.positions = {}
  canvas.layouts = 0
  canvas.silent = false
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
    expect(parseBenchSearch("")).toEqual({ lib: "cytoscape", dataset: "M", cap: 1500, lod: 0.4, connect: false, tuned: false, ontology: "default" })
    expect(parseBenchSearch("?lib=reactflow&dataset=hub&theme=dark&cap=200&lod=0&connect=1&tuned=1&ontology=strict")).toEqual({
      lib: "reactflow",
      dataset: "hub",
      theme: "dark",
      cap: 200,
      lod: 0,
      connect: true,
      tuned: true,
      ontology: "strict",
    })
    expect(parseBenchSearch("?dataset=evil&cap=-3")).toMatchObject({ dataset: "M", cap: 1500 })
  })

  it("cull param: absent keeps the adapter default, 0/1 force culling off/on, anything else is ignored", () => {
    expect(parseBenchSearch("?lib=reactflow")).not.toHaveProperty("cull")
    expect(parseBenchSearch("?cull=0").cull).toBe(false)
    expect(parseBenchSearch("?cull=1").cull).toBe(true)
    expect(parseBenchSearch("?cull=yes")).not.toHaveProperty("cull")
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
    const [a, b] = elements.nodes.filter((n) => !n.association)
    expect(typeof interaction.canConnect?.(a.id, b.id)).toBe("boolean")
    expect(interaction.canConnect?.(a.id, "missing")).toBe(false)
    act(() => on.connectRequest(a.id, b.id))
    expect(bench.connectRequests()).toEqual([[a.id, b.id]])
    expect(screen.getByTestId("bench-live")).toHaveTextContent(`Connect request: ${a.label} to ${b.label}`)
  })

  async function mount(search: string) {
    window.history.replaceState(null, "", `/__bench${search}`)
    const view = render(<BenchPage />)
    await waitFor(() => expect(window.__octopusBench).toBeDefined())
    const bench = window.__octopusBench!
    // Not inside act(): React would hold the lazy implementation's Suspense retry until act ends, while
    // `ready` waits for that canvas to lay out.
    await bench.ready
    return { bench, view }
  }

  it("ready rejects when the dataset cannot be loaded (hooks are installed before the data)", async () => {
    vi.mocked(loadDataset).mockRejectedValueOnce(new Error("fixture missing"))
    window.history.replaceState(null, "", "/__bench?dataset=S")
    render(<BenchPage />)
    await waitFor(() => expect(window.__octopusBench).toBeDefined())
    await expect(window.__octopusBench!.ready).rejects.toThrow("fixture missing")
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load dataset S: fixture missing")
    await expect(window.__octopusBench!.runLayout()).rejects.toThrow("dataset not loaded")
  })

  it("runLayout resolves for an empty view (the adapter's layoutDone, no positions)", async () => {
    const empty: BenchDataset = { ...chain(), elements: { nodes: [], edges: [] } }
    vi.mocked(loadDataset).mockResolvedValueOnce(empty)
    const { bench } = await mount("?dataset=S")
    let run!: Promise<number>
    await act(async () => {
      run = bench.runLayout()
    })
    await expect(act(async () => run)).resolves.toBeGreaterThanOrEqual(0)
  })

  it("overlapping runLayout calls all resolve when the latest layout finishes (no orphaned waiter)", async () => {
    vi.mocked(loadDataset).mockResolvedValueOnce(chain())
    const { bench } = await mount("?dataset=S")
    let first!: Promise<number>
    let second!: Promise<number>
    await act(async () => {
      first = bench.runLayout()
      second = bench.runLayout()
    })
    const [a, b] = await act(async () => Promise.all([first, second]))
    expect(a).toBeGreaterThanOrEqual(b)
    expect(bench.layoutMs().warm).toBe(b)
    expect(bench.layoutMs().computeMs).toBe(1)
  })

  it("a layout that never reports rejects instead of hanging", async () => {
    vi.mocked(loadDataset).mockResolvedValueOnce(chain())
    const { bench } = await mount("?dataset=S")
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      canvas.silent = true
      let run!: Promise<number>
      await act(async () => {
        run = bench.runLayout()
      })
      const settled = expect(run).rejects.toThrow("did not finish")
      await act(async () => vi.advanceTimersByTime(120_001))
      await settled
    } finally {
      vi.useRealTimers()
    }
  })

  it("addNodes reports 0 displacement for fixed nodes (mocked canvas)", async () => {
    vi.mocked(loadDataset).mockResolvedValueOnce(chain())
    const { bench } = await mount("?dataset=S")
    const before = bench.positions()
    let pending!: Promise<{ maxDisplacementPx: number }>
    await act(async () => {
      pending = bench.addNodes(3)
    })
    expect(await act(async () => pending)).toEqual({ maxDisplacementPx: 0 })
    const after = bench.positions()
    for (const [id, p] of Object.entries(before)) expect(after[id]).toEqual(p)
    expect(Object.keys(after)).toHaveLength(Object.keys(before).length + 3)
  })

  it("live stream applies updates in place without runLayout", async () => {
    const { bench } = await mount("?dataset=S")
    const token = canvas.props!.layout.runToken
    const layouts = canvas.layouts
    const before = bench.positions()
    const ids = canvas.props!.elements.nodes.map((n) => n.id)
    let stream!: Promise<void>
    await act(async () => {
      stream = bench.startLiveStream(20, 0.15) // 3 ticks: add, update, remove
    })
    await act(async () => stream)
    expect(canvas.props!.layout.runToken).toBe(token)
    expect(canvas.layouts).toBe(layouts)
    // The streamed node came and went; one existing node was renamed in place; nobody moved.
    expect(canvas.props!.elements.nodes.map((n) => n.id)).toEqual(ids)
    expect(canvas.props!.elements.nodes.some((n) => n.label.endsWith(" (updated)"))).toBe(true)
    const after = bench.positions()
    for (const [id, p] of Object.entries(before)) expect(after[id]).toEqual(p)
  })

  it("tuned=1 asks the adapters for the fast layout profile and preloads the implementation", async () => {
    const { holdGraphImplementation } = await import("@/graph/preload")
    const { bench, view } = await mount("?lib=reactflow&dataset=S&tuned=1")
    expect(bench.tuned).toBe(true)
    expect(canvas.props!.layout.profile).toBe("fast")
    expect(holdGraphImplementation).toHaveBeenCalledWith("reactflow", { warmLayout: true })
    release.fn!.mockClear()
    view.unmount()
    // Unmount releases the hold, which terminates the parked layout worker.
    expect(release.fn).toHaveBeenCalledTimes(1)
    canvas.props = null
  })

  it("production settings leave the layout profile unset", async () => {
    await mount("?dataset=S")
    expect(canvas.props!.layout.profile).toBeUndefined()
  })

  it("] and [ cycle only drawn relationships: collapsed associations yes, their participant edges no; Enter follows", async () => {
    const ds = await loadDataset("S")
    const { bench } = await mount("?dataset=S")
    const els = canvas.props!.elements
    const assoc = els.nodes.find((n) => n.association && els.nodes.some((m) => m.id === n.association!.sourceId))!
    const from = assoc.association!.sourceId
    act(() => canvas.props!.on.select([from]))
    const seen = new Set<string>()
    const rendered = new Set(renderedRelationships(els).map((r) => r.id))
    const degree = renderedRelationships(els).filter((r) => r.source === from || r.target === from).length
    for (let i = 0; i < degree; i++) {
      act(() => canvas.props!.on.keyCommand("nextEdge"))
      const active = canvas.props!.activeId!
      expect(rendered.has(active)).toBe(true)
      seen.add(active)
    }
    expect(seen.has(assoc.id)).toBe(true)
    // Participant edges (association → participant) are never cycled onto.
    const participantEdges = ds.elements.edges.filter((e) => e.source === assoc.id || e.target === assoc.id).map((e) => e.id)
    for (const id of participantEdges) expect(seen.has(id)).toBe(false)
    // Land on the association and follow it with Enter to the other participant.
    while (canvas.props!.activeId !== assoc.id) act(() => canvas.props!.on.keyCommand("nextEdge"))
    expect(screen.getByTestId("bench-live")).toHaveTextContent(`${assoc.label} with`)
    act(() => canvas.props!.on.keyCommand("open"))
    expect(canvas.props!.selection).toEqual([assoc.association!.targetId])
    void bench
  })

  it("strict ontology removes any-to-any types, so some targets are invalid (dimmed while dragging)", async () => {
    const ds = await loadDataset("S")
    const strict = strictOntology(ds.ontology)
    expect(strict.relationshipTypes.every((r) => r.sourceTypes && r.targetTypes)).toBe(true)
    const { bench } = await mount("?dataset=S&connect=1&ontology=strict")
    expect(bench.ontology).toBe("strict")
    const { elements, interaction } = canvas.props!
    const types = toRelationshipTypes(strict.relationshipTypes)
    const plain = elements.nodes.filter((n) => !n.association)
    const pairs = plain.slice(0, 30).flatMap((a) => plain.slice(0, 30).map((b) => [a, b] as const)).filter(([a, b]) => a.id !== b.id)
    const invalid = pairs.find(([a, b]) => benchChoices(a, b, types).length === 0)!
    const valid = pairs.find(([a, b]) => benchChoices(a, b, types).length > 0)!
    expect(interaction.canConnect!(invalid[0].id, invalid[1].id)).toBe(false)
    expect(interaction.canConnect!(valid[0].id, valid[1].id)).toBe(true)
  })

  it("drag-to-connect opens the endpoint-filtered picker; picking a type records the relationship", async () => {
    const user = userEvent.setup()
    const { bench } = await mount("?dataset=S&connect=1&ontology=strict")
    const { elements, interaction } = canvas.props!
    const plain = elements.nodes.filter((n) => !n.association)
    const [a, b] = plain.flatMap((x) => plain.map((y) => [x, y] as const)).find(([x, y]) => x.id !== y.id && interaction.canConnect!(x.id, y.id))!
    const edges = elements.edges.length
    act(() => canvas.props!.on.connectRequest(a.id, b.id))
    expect(bench.connectRequests()).toEqual([[a.id, b.id]])
    const dialog = await screen.findByRole("dialog")
    const radios = within(dialog).getAllByRole("radio")
    expect(radios.length).toBeGreaterThan(0)
    await user.click(radios[0])
    await user.click(within(dialog).getByRole("button", { name: "Connect" }))
    expect(canvas.props!.elements.edges).toHaveLength(edges + 1)
    expect(screen.getByTestId("bench-live")).toHaveTextContent("Relationship recorded:")
  })

  it("N creates a node inline and connects it to the selection; duplicates warn first", async () => {
    const user = userEvent.setup()
    await mount("?dataset=S")
    const focus = canvas.props!.elements.nodes[0]
    act(() => canvas.props!.on.select([focus.id]))
    const widget = screen.getByRole("application")
    fireEvent.keyDown(widget, { key: "n" })
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText("Name"), focus.label)
    expect(within(dialog).getByText(/already exists/)).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText("Name"))
    await user.type(within(dialog).getByLabelText("Name"), "Demo Inline Node")
    const radios = within(dialog).queryAllByRole("radio")
    if (radios.length) await user.click(radios[0])
    await user.click(within(dialog).getByRole("button", { name: "Create" }))
    const created = canvas.props!.elements.nodes.find((n) => n.label === "Demo Inline Node")!
    expect(created).toBeDefined()
    expect(canvas.props!.selection).toEqual([created.id])
    if (radios.length) expect(canvas.props!.elements.edges.some((e) => [e.source, e.target].includes(created.id) && [e.source, e.target].includes(focus.id))).toBe(true)
  })

  it("findPath highlights the rendered shortest path, dims the rest and reads it as a sentence", async () => {
    const { bench } = await mount("?dataset=S")
    const els = canvas.props!.elements
    const rels = renderedRelationships(els)
    const target = els.nodes.slice(40).find((n) => !n.association && (renderedPath(rels, els.nodes[0].id, n.id)?.length ?? 0) >= 3)!
    let path: string[] | null = null
    act(() => {
      path = bench.findPath(els.nodes[0].id, target.id)
    })
    expect(path).toEqual(renderedPath(rels, els.nodes[0].id, target.id))
    expect(canvas.props!.overlays).toMatchObject({ paths: [path], dimOthers: true })
    expect(screen.getByRole("region", { name: "Path" })).toHaveTextContent(`${els.nodes[0].label} →`)
  })

  it("hovering a node shows the card for it", async () => {
    await mount("?dataset=S")
    const n = canvas.props!.elements.nodes.filter((x) => !x.association)[2]
    canvas.positions[n.id] = { x: 10, y: 10 }
    act(() => canvas.props!.on.hover?.(n.id))
    expect(await screen.findByTestId("bench-card")).toHaveTextContent(n.label)
    act(() => canvas.props!.on.hover?.(null))
    await waitFor(() => expect(screen.queryByTestId("bench-card")).toBeNull())
  })
})
