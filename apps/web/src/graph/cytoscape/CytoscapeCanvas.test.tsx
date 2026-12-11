import { render } from "@testing-library/react"
import { createRef, StrictMode } from "react"
import { describe, expect, it, vi } from "vitest"

import { seededPositions } from "../seed"
import type { GraphCanvasHandle, GraphCanvasProps } from "../types"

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
    /** Math.random() as seen inside run() (the canvas seeds it for every organic run). */
    randomInRun?: number
    handlers: Record<string, () => void>
  }
  interface FakeCore {
    destroyed: boolean
    layouts: FakeLayout[]
    records: Map<string, Rec>
    emit?: (event: string, payload?: unknown) => void
    emitArgs?: (event: string, ...args: unknown[]) => void
  }
  const instances: FakeCore[] = []
  /** When true, run() emits layoutstop synchronously (as fcose does without animation). */
  const flags = { syncStop: false }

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
        for (const name of event.split(" ")) (handlers[name] ??= []).push(fn)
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
      zoom: () => 1.5,
      layout: (options: Record<string, unknown>) => {
        const layout: FakeLayout = { options, stopped: false, ran: false, handlers: {} }
        state.layouts.push(layout)
        return {
          one: (event: string, fn: () => void) => {
            layout.handlers[event] = fn
          },
          run: () => {
            layout.ran = true
            layout.randomInRun = Math.random()
            if (flags.syncStop) layout.handlers.layoutstop?.()
          },
          // Like fcose: stopping a run emits its layoutstop.
          stop: () => {
            layout.stopped = true
            layout.handlers.layoutstop?.()
          },
        }
      },
      edgehandles: () => ({ enableDrawMode() {}, disableDrawMode() {}, destroy() {} }),
    }
    state.emit = (event, payload) => handlers[event]?.forEach((fn) => fn(payload))
    state.emitArgs = (event, ...args) => handlers[event]?.forEach((fn) => (fn as (...a: unknown[]) => void)(...args))
    instances.push(state)
    return cy
  }
  return { instances, flags, create: Object.assign(create, { use: () => {} }) }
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
    expect(layout.options).toMatchObject({ name: "fcose", randomize: true, quality: "default" })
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

  it("opens node details on a plain tap and preserves shift selection", () => {
    const p = props({ selection: ["n2"], interaction: { connect: false, dragPin: true, openOnTap: true } })
    render(<CytoscapeCanvas {...p} />)
    const live = fake.instances.at(-1)!
    const target = { id: () => "n1", isNode: () => true }

    live.emit!("tap", { target, originalEvent: { shiftKey: true } })
    expect(p.on.select).toHaveBeenCalledWith(["n2", "n1"])
    expect(p.on.activate).not.toHaveBeenCalled()

    live.emit!("tap", { target })
    expect(p.on.select).toHaveBeenLastCalledWith(["n1"])
    expect(p.on.activate).toHaveBeenCalledWith("n1")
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

  it("signals layoutDone with the run token after layoutstop, and at once when there is nothing to lay out", () => {
    fake.instances.length = 0
    const layoutDone = vi.fn()
    const p = props({ layout: { strategy: "organic", runToken: 4, seed: 5, animate: false } })
    render(<CytoscapeCanvas {...p} on={{ ...p.on, layoutDone }} />)
    const live = fake.instances.at(-1)!
    expect(layoutDone).not.toHaveBeenCalled()
    live.layouts[0].handlers.layoutstop()
    expect(layoutDone).toHaveBeenCalledTimes(1)
    expect(layoutDone.mock.calls[0][0]).toMatchObject({ runToken: 4 })
    expect(typeof layoutDone.mock.calls[0][0].ms).toBe("number")

    const emptyDone = vi.fn()
    const e = props({ elements: { nodes: [], edges: [] }, layout: { strategy: "organic", runToken: 7 } })
    render(<CytoscapeCanvas {...e} on={{ ...e.on, layoutDone: emptyDone }} />)
    expect(emptyDone).toHaveBeenCalledWith({ runToken: 7 })
  })

  it("a superseded run reports nothing when stopped (fcose emits layoutstop on stop); only the new run reports", () => {
    fake.instances.length = 0
    const layoutDone = vi.fn()
    const p = props({ layout: { strategy: "organic", runToken: 1, seed: 5 } })
    const { rerender } = render(<CytoscapeCanvas {...p} on={{ ...p.on, layoutDone }} />)
    const live = fake.instances.at(-1)!
    expect(live.layouts).toHaveLength(1)
    rerender(<CytoscapeCanvas {...p} layout={{ ...p.layout, runToken: 2 }} on={{ ...p.on, layoutDone }} />)
    expect(live.layouts).toHaveLength(2)
    // The fake stop() emitted the superseded run's layoutstop synchronously.
    expect(live.layouts[0].stopped).toBe(true)
    expect(p.on.positionsChanged).not.toHaveBeenCalled()
    expect(layoutDone).not.toHaveBeenCalled()
    live.layouts[1].handlers.layoutstop()
    expect(p.on.positionsChanged).toHaveBeenCalledTimes(1)
    expect(layoutDone).toHaveBeenCalledTimes(1)
    expect(layoutDone.mock.calls[0][0]).toMatchObject({ runToken: 2 })
  })

  it("production layout seeds Math.random only during the run, animated or not", () => {
    const original = Math.random
    for (const animate of [true, false]) {
      fake.instances.length = 0
      const p = props({ layout: { strategy: "organic", runToken: 1, seed: 11, animate } })
      render(<CytoscapeCanvas {...p} />)
      render(<CytoscapeCanvas {...p} />)
      const [a, b] = fake.instances.map((i) => i.layouts[0])
      expect(a.options).toMatchObject({ randomize: true, nodeDimensionsIncludeLabels: true, initialEnergyOnIncremental: 0.05, animate })
      expect(a.randomInRun).toBe(b.randomInRun)
      expect(Math.random).toBe(original)
    }
    // A different seed gives a different start.
    fake.instances.length = 0
    render(<CytoscapeCanvas {...props({ layout: { strategy: "organic", runToken: 1, seed: 12, animate: false } })} />)
    render(<CytoscapeCanvas {...props({ layout: { strategy: "organic", runToken: 1, seed: 11, animate: false } })} />)
    expect(fake.instances[0].layouts[0].randomInRun).not.toBe(fake.instances[1].layouts[0].randomInRun)

    // layoutstop fires inside run(): Math.random is already restored when the callbacks emit.
    fake.flags.syncStop = true
    try {
      const seen: { done?: boolean; positions?: boolean } = {}
      const p2 = props({ layout: { strategy: "organic", runToken: 2, seed: 11, animate: false } })
      render(
        <CytoscapeCanvas
          {...p2}
          on={{
            ...p2.on,
            positionsChanged: () => (seen.positions = Math.random === original),
            layoutDone: () => (seen.done = Math.random === original),
          }}
        />,
      )
      expect(seen).toEqual({ positions: true, done: true })
      expect(Math.random).toBe(original)
    } finally {
      fake.flags.syncStop = false
    }
  })

  it("snapshot reports rendered ids, selection, active, highlighted and dimmed", () => {
    fake.instances.length = 0
    const handle = createRef<GraphCanvasHandle>()
    const p = props({ positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } }, layout: { strategy: "incremental" } })
    const three = { nodes: [...p.elements.nodes, { id: "n3", label: "Demo C", typeKey: "person", color: null, isDraft: false }], edges: p.elements.edges }
    render(<CytoscapeCanvas ref={handle} {...p} elements={three} selection={["n2"]} activeId="n1" overlays={{ paths: [["n1", "n2"]], dimOthers: true }} />)
    const live = fake.instances.at(-1)!
    // edgehandles ghosts live in the same core while a connection is drawn.
    live.records.set("ghost", { id: "ghost", group: "nodes", data: { id: "ghost" }, pos: { x: 0, y: 0 }, classes: new Set(["eh-ghost-node", "ov-dim"]) })
    live.records.set("preview", { id: "preview", group: "edges", data: { id: "preview", source: "n1", target: "ghost" }, pos: { x: 0, y: 0 }, classes: new Set(["eh-ghost-edge", "eh-preview"]) })
    const snap = handle.current!.snapshot!()
    expect(snap.nodeIds.sort()).toEqual(["n1", "n2", "n3"])
    expect(snap.edgeIds).toEqual(["e1"])
    expect(snap.selection).toEqual(["n2"])
    expect(snap.activeId).toBe("n1")
    expect(snap.highlighted.sort()).toEqual(["e1", "n1", "n2"])
    expect(snap.dimmed).toBe(true)
    expect(snap.zoom).toBe(1.5)

    expect(snap.connectTarget).toBeNull()

    // After edgehandles' hover delay the target is marked (eh-target, and eh-preview on the node itself):
    // it stays a rendered node, and the snapshot reports it as the connect target.
    live.records.get("n3")!.classes = new Set(["eh-presumptive-target", "eh-target", "eh-preview", "eh-preview-active"])
    const previewing = handle.current!.snapshot!()
    expect(previewing.nodeIds.sort()).toEqual(["n1", "n2", "n3"])
    expect(previewing.connectTarget).toBe("n3")

    live.records.delete("ghost")
    live.records.delete("preview")
  })

  it("re-adds a plain edge whose endpoints changed (Cytoscape cannot move an edge through data())", () => {
    fake.instances.length = 0
    const p = props({ positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } }, layout: { strategy: "incremental" } })
    const { rerender } = render(<CytoscapeCanvas {...p} />)
    const live = fake.instances.at(-1)!
    rerender(<CytoscapeCanvas {...p} elements={{ ...p.elements, edges: [{ id: "e1", source: "n2", target: "n1", label: "leads", symmetric: false }] }} />)
    expect(live.records.get("e1")!.data).toMatchObject({ source: "n2", target: "n1" })
  })

  it("production path (no layout profile, as the CP3 graph page): dims targets canConnect rejects on ehstart, clears on ehstop", () => {
    fake.instances.length = 0
    const canConnect = vi.fn((s: string, t: string) => s === "n1" && t === "n2")
    const p = props({ interaction: { connect: true, connectMode: true, dragPin: true, canConnect } })
    expect(p.layout.profile).toBeUndefined()
    render(
      <CytoscapeCanvas
        {...p}
        elements={{ nodes: [...p.elements.nodes, { id: "n3", label: "Demo C", typeKey: "person", color: null, isDraft: false }], edges: p.elements.edges }}
      />,
    )
    const live = fake.instances.at(-1)!
    live.emitArgs!("ehstart", {}, { id: () => "n1" })
    expect(canConnect).toHaveBeenCalledWith("n1", "n3")
    expect(live.records.get("n3")!.classes.has("connect-invalid")).toBe(true)
    expect(live.records.get("n2")!.classes.has("connect-invalid")).toBe(false)
    expect(live.records.get("n1")!.classes.has("connect-invalid")).toBe(false)
    live.emitArgs!("ehstop", {})
    expect(live.records.get("n3")!.classes.has("connect-invalid")).toBe(false)
  })

  it("dims invalid targets while a connection is dragged and clears them afterwards", () => {
    fake.instances.length = 0
    const p = props({
      positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } },
      layout: { strategy: "incremental" },
      interaction: { connect: true, connectMode: true, dragPin: true, canConnect: (s, t) => s === "n1" && t === "n3" },
      elements: { nodes: [...props().elements.nodes, { id: "n3", label: "Demo C", typeKey: "person", color: null, isDraft: false }], edges: [] },
    })
    render(<CytoscapeCanvas {...p} />)
    const live = fake.instances.at(-1)!
    const source = { id: () => "n1" }
    live.emitArgs!("ehstart", {}, source)
    expect(live.records.get("n2")!.classes.has("connect-invalid")).toBe(true)
    expect(live.records.get("n3")!.classes.has("connect-invalid")).toBe(false)
    expect(live.records.get("n1")!.classes.has("connect-invalid")).toBe(false)
    live.emitArgs!("ehstop", {})
    expect([...live.records.values()].some((r) => r.classes.has("connect-invalid"))).toBe(false)
  })

  it("clears invalid-target dimming when connect is turned off mid-drag (edgehandles destroyed)", () => {
    fake.instances.length = 0
    const p = props({
      positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } },
      layout: { strategy: "incremental" },
      interaction: { connect: true, connectMode: true, dragPin: true, canConnect: () => false },
    })
    const { rerender } = render(<CytoscapeCanvas {...p} />)
    const live = fake.instances.at(-1)!
    live.emitArgs!("ehstart", {}, { id: () => "n1" })
    expect(live.records.get("n2")!.classes.has("connect-invalid")).toBe(true)
    // No ehstop/ehcancel: connect is revoked while the drag is in progress.
    rerender(<CytoscapeCanvas {...p} interaction={{ ...p.interaction, connect: false, connectMode: false }} />)
    expect([...live.records.values()].some((r) => r.classes.has("connect-invalid"))).toBe(false)
  })

  it("reports node hover for the card overlay and draws icons from same-origin SVG files", () => {
    fake.instances.length = 0
    const hover = vi.fn()
    const p = props({ positions: { n1: { x: 0, y: 0 }, n2: { x: 150, y: 0 } }, layout: { strategy: "incremental" } })
    render(
      <CytoscapeCanvas
        {...p}
        elements={{ ...p.elements, nodes: [{ ...p.elements.nodes[0], iconKey: "user", color: "#16a34a" }, { ...p.elements.nodes[1], iconKey: "not-in-set" }] }}
        on={{ ...p.on, hover }}
      />,
    )
    const live = fake.instances.at(-1)!
    live.emit!("mouseover", { target: { id: () => "n1", hasClass: () => false, addClass() {}, removeClass() {} } })
    expect(hover).toHaveBeenLastCalledWith("n1")
    live.emit!("mouseout", { target: { id: () => "n1", hasClass: () => false, addClass() {}, removeClass() {} } })
    expect(hover).toHaveBeenLastCalledWith(null)
    expect(live.records.get("n1")!.data.iconUrl).toBe("/graph-icons/user-dark.svg")
    // Unknown keys fall back to the neutral glyph; never a data: URI.
    expect(live.records.get("n2")!.data.iconUrl).toBe("/graph-icons/circle-light.svg")
  })
})
