import { render } from "@testing-library/react"
import { StrictMode } from "react"
import { describe, expect, it, vi } from "vitest"

import { seededPositions } from "../seed"
import type { GraphCanvasProps } from "../types"

/**
 * Minimal in-memory stand-in for a Cytoscape core: enough of the API the adapter uses to observe
 * element patching and layout runs (jsdom cannot render the real canvas).
 */
const fake = vi.hoisted(() => {
  type Pos = { x: number; y: number }
  interface Rec {
    id: string
    group: "nodes" | "edges"
    data: Record<string, unknown>
    pos: Pos
    classes: Set<string>
  }
  interface FakeLayout {
    options: Record<string, unknown>
    stopped: boolean
    ran: boolean
    handlers: Record<string, () => void>
  }
  interface FakeCore {
    destroyed: boolean
    layouts: FakeLayout[]
    records: Map<string, Rec>
    emit?: (event: string, payload?: unknown) => void
  }
  const instances: FakeCore[] = []

  function create() {
    const records = new Map<string, Rec>()
    const state: FakeCore = { destroyed: false, layouts: [], records }
    const wrap = (rec: Rec | undefined): Record<string, unknown> => {
      const w: Record<string, unknown> = {
        id: () => rec?.id,
        isNode: () => rec?.group === "nodes",
        nonempty: () => Boolean(rec),
        empty: () => !rec,
        hasClass: (c: string) => rec?.classes.has(c) ?? false,
        data: (d?: Record<string, unknown> | string) =>
          typeof d === "string" ? rec?.data[d] : d ? (Object.assign(rec!.data, d), w) : rec?.data,
        removeData: (k: string) => delete rec?.data[k],
        position: (p?: Pos) => (p ? ((rec!.pos = { ...p }), w) : { ...rec!.pos }),
        renderedPosition: () => ({ ...rec!.pos }),
        toggleClass: (c: string, on: boolean) => (on ? rec?.classes.add(c) : rec?.classes.delete(c)),
        addClass: (c: string) => rec?.classes.add(c),
        removeClass: (c: string) => rec?.classes.delete(c),
        source: () => wrap(records.get(rec!.data.source as string)),
        target: () => wrap(records.get(rec!.data.target as string)),
      }
      return w
    }
    const collection = (group?: "nodes" | "edges") => {
      const items = [...records.values()].filter((r) => !group || r.group === group).map(wrap)
      return Object.assign(items, { length: items.length })
    }
    const handlers: Record<string, ((event: unknown) => void)[]> = {}
    const cy = {
      handlers,
      on: (event: string, selectorOrFn: unknown, maybeFn?: (event: unknown) => void) => {
        const fn = (typeof selectorOrFn === "function" ? selectorOrFn : maybeFn) as (event: unknown) => void
        ;(handlers[event] ??= []).push(fn)
        return cy
      },
      one: () => cy,
      style: () => cy,
      resize: () => cy,
      autoungrabify: () => cy,
      boxSelectionEnabled: () => cy,
      batch: (fn: () => void) => fn(),
      destroy: () => {
        state.destroyed = true
      },
      elements: () => collection(),
      nodes: () => collection("nodes"),
      edges: () => collection("edges"),
      getElementById: (id: string) => wrap(records.get(id)),
      remove: (w: { id: () => string }) => records.delete(w.id()),
      add: (defs: { group: "nodes" | "edges"; data: Record<string, unknown>; position?: Pos; classes?: string }[]) => {
        for (const d of defs) {
          records.set(d.data.id as string, {
            id: d.data.id as string,
            group: d.group,
            data: { ...d.data },
            pos: d.position ?? { x: 0, y: 0 },
            classes: new Set((d.classes ?? "").split(" ").filter(Boolean)),
          })
        }
      },
      fit: () => cy,
      layout: (options: Record<string, unknown>) => {
        const layout: FakeLayout = { options, stopped: false, ran: false, handlers: {} }
        state.layouts.push(layout)
        return {
          one: (event: string, fn: () => void) => {
            layout.handlers[event] = fn
          },
          run: () => {
            layout.ran = true
          },
          stop: () => {
            layout.stopped = true
          },
        }
      },
      edgehandles: () => ({ enableDrawMode() {}, disableDrawMode() {}, destroy() {} }),
    }
    state.emit = (event, payload) => handlers[event]?.forEach((fn) => fn(payload))
    instances.push(state)
    return cy
  }
  return { instances, create: Object.assign(create, { use: () => {} }) }
})

vi.mock("cytoscape", () => ({ default: fake.create }))
vi.mock("cytoscape-fcose", () => ({ default: {} }))
vi.mock("cytoscape-edgehandles", () => ({ default: {} }))

const { CytoscapeCanvas } = await import("./CytoscapeCanvas")

function props(overrides: Partial<GraphCanvasProps> = {}): GraphCanvasProps {
  return {
    elements: {
      nodes: [
        { id: "n1", label: "Demo PM", typeKey: "person", color: null, isDraft: false },
        { id: "n2", label: "Education Ontology", typeKey: "project", color: "#336699", isDraft: true },
      ],
      edges: [{ id: "e1", source: "n1", target: "n2", label: "leads", symmetric: false }],
    },
    positions: {},
    layout: { strategy: "organic", runToken: 1, seed: 5 },
    selection: [],
    interaction: { connect: false, dragPin: true },
    on: {
      select: vi.fn(),
      activate: vi.fn(),
      connectRequest: vi.fn(),
      positionsChanged: vi.fn(),
      expandRequest: vi.fn(),
      keyCommand: vi.fn(),
    },
    ...overrides,
  }
}

describe("CytoscapeCanvas", () => {
  it("runs the seeded organic layout on the live instance under StrictMode", () => {
    fake.instances.length = 0
    const p = props()
    render(
      <StrictMode>
        <CytoscapeCanvas {...p} />
      </StrictMode>,
    )
    // StrictMode mounts, unmounts and remounts: the first instance is destroyed, the second is live.
    expect(fake.instances.length).toBe(2)
    const [stale, live] = fake.instances
    expect(stale.destroyed).toBe(true)
    expect(live.destroyed).toBe(false)
    for (const layout of stale.layouts) expect(layout.stopped).toBe(true)

    expect(live.layouts).toHaveLength(1)
    const layout = live.layouts[0]
    expect(layout.ran).toBe(true)
    expect(layout.options).toMatchObject({ name: "fcose", randomize: false, quality: "default" })
    // Seeded start positions → reproducible layout.
    const start = seededPositions(["n1", "n2"], 5)
    expect(live.records.get("n1")!.pos).toEqual(start.n1)
    expect(live.records.get("n2")!.pos).toEqual(start.n2)

    // A stale layoutstop never reports; the live one reports all positions once.
    stale.layouts[0]?.handlers.layoutstop?.()
    expect(p.on.positionsChanged).not.toHaveBeenCalled()
    layout.handlers.layoutstop()
    expect(p.on.positionsChanged).toHaveBeenCalledTimes(1)
    expect(Object.keys(vi.mocked(p.on.positionsChanged).mock.calls[0][0]).sort()).toEqual(["n1", "n2"])
  })

  it("places new nodes incrementally without re-running layout or moving existing nodes", () => {
    fake.instances.length = 0
    const p = props({ positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } }, layout: { strategy: "incremental" } })
    const { rerender } = render(<CytoscapeCanvas {...p} />)
    const live = fake.instances[fake.instances.length - 1]
    expect(live.layouts).toHaveLength(0)
    rerender(
      <CytoscapeCanvas
        {...p}
        elements={{
          nodes: [...p.elements.nodes, { id: "n3", label: "Demo Analyst", typeKey: "person", color: null, isDraft: false }],
          edges: [...p.elements.edges, { id: "e2", source: "n3", target: "n2", label: "works on", symmetric: false }],
        }}
      />,
    )
    expect(live.layouts).toHaveLength(0)
    expect(live.records.get("n1")!.pos).toEqual({ x: 0, y: 0 })
    expect(live.records.get("n2")!.pos).toEqual({ x: 150, y: 0 })
    const delta = vi.mocked(p.on.positionsChanged).mock.calls.at(-1)![0]
    expect(Object.keys(delta)).toEqual(["n3"])
  })

  it("collapses association nodes into an edge with the node's id and skips its participant edges", () => {
    fake.instances.length = 0
    const p = props({
      positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } },
      layout: { strategy: "incremental" },
      elements: {
        nodes: [
          { id: "n1", label: "Demo PM", typeKey: "person", color: null, isDraft: false },
          { id: "n2", label: "Education Ontology", typeKey: "project", color: null, isDraft: false },
          { id: "as1", label: "Demo Assignment", typeKey: "assignment", color: "#db2777", isDraft: false, association: { sourceId: "n1", targetId: "n2" } },
        ],
        edges: [
          { id: "p1", source: "as1", target: "n1", label: "has participant", symmetric: false },
          { id: "p2", source: "as1", target: "n2", label: "has participant", symmetric: false },
        ],
      },
    })
    const { rerender } = render(<CytoscapeCanvas {...p} />)
    const live = fake.instances.at(-1)!
    expect(live.records.get("as1")).toMatchObject({ group: "edges", data: { source: "n1", target: "n2", association: true, glyph: "⬡" } })
    expect(live.records.has("p1")).toBe(false)
    expect(live.records.has("p2")).toBe(false)

    // "Expand associations": the same id without `association` becomes a node again.
    rerender(<CytoscapeCanvas {...p} elements={{ ...p.elements, nodes: p.elements.nodes.map((n) => ({ ...n, association: undefined })) }} />)
    expect(live.records.get("as1")?.group).toBe("nodes")
    expect(live.records.has("p1")).toBe(true)
  })

  it("lod.maxVisible caps rendered nodes in element order", () => {
    fake.instances.length = 0
    render(<CytoscapeCanvas {...props({ lod: { labelZoomThreshold: 0.5, maxVisible: 1 } })} />)
    const live = fake.instances.at(-1)!
    expect([...live.records.values()].filter((r) => r.group === "nodes").map((r) => r.id)).toEqual(["n1"])
    expect(live.records.has("e1")).toBe(false)
  })

  it("applies overlay classes and clears them when overlays go away", () => {
    fake.instances.length = 0
    const p = props({ positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } }, layout: { strategy: "incremental" } })
    const { rerender } = render(<CytoscapeCanvas {...p} overlays={{ paths: [["n1", "n2"]], dimOthers: true, halos: ["n2"] }} />)
    const live = fake.instances.at(-1)!
    expect(live.records.get("e1")!.classes.has("ov-path")).toBe(true)
    expect(live.records.get("n2")!.classes.has("ov-halo")).toBe(true)
    rerender(<CytoscapeCanvas {...p} overlays={{ highlight: ["n1"], dimOthers: true }} />)
    expect(live.records.get("n2")!.classes.has("ov-dim")).toBe(true)
    expect(live.records.get("e1")!.classes.has("ov-path")).toBe(false)
    rerender(<CytoscapeCanvas {...p} />)
    expect([...live.records.values()].some((r) => [...r.classes].some((c) => c.startsWith("ov-")))).toBe(false)
  })

  it("lasso adds the boxed nodes to the selection", async () => {
    fake.instances.length = 0
    const p = props({ selection: ["n2"], interaction: { connect: false, dragPin: true, lasso: true } })
    render(<CytoscapeCanvas {...p} />)
    const live = fake.instances.at(-1)!
    const target = (id: string) => ({ target: { id: () => id, hasClass: () => false } })
    live.emit!("boxstart")
    live.emit!("boxend")
    live.emit!("box", target("n1"))
    await Promise.resolve()
    expect(p.on.select).toHaveBeenCalledWith(["n2", "n1"])
  })
})
