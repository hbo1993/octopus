import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createRef } from "react"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { GraphCanvas } from "../GraphCanvas"
import type { StoredPosition } from "../positions"
import type { GraphCanvasHandle, GraphCanvasProps } from "../types"
import { edgeGeometry } from "./edgeGeometry"
import { connectionValidator } from "./interaction"
import { FORCE_FAST, forceLayout } from "./layout"
import { ReactFlowCanvas } from "./ReactFlowCanvas"

/**
 * React Flow renders real DOM in jsdom once the container has a size (it reads offsetWidth/Height)
 * and ResizeObserver exists (stubbed in test/setup.ts).
 */
const originals = {
  w: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth"),
  h: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight"),
}
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 800 })
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 600 })
  if (!("DOMMatrixReadOnly" in window)) {
    ;(window as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class {
      m22 = 1
      constructor(transform?: string) {
        const scale = transform?.match(/scale\(([\d.]+)\)/)?.[1]
        this.m22 = scale ? Number(scale) : 1
      }
    }
  }
})
afterAll(() => {
  if (originals.w) Object.defineProperty(HTMLElement.prototype, "offsetWidth", originals.w)
  if (originals.h) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originals.h)
})

function callbacks() {
  const positionsChanged = vi.fn<(delta: Record<string, StoredPosition>) => void>()
  return {
    positionsChanged,
    select: vi.fn(),
    activate: vi.fn(),
    connectRequest: vi.fn(),
    expandRequest: vi.fn(),
    keyCommand: vi.fn(),
    layoutDone: vi.fn<(info: { runToken?: number; ms?: number }) => void>(),
    hover: vi.fn<(id: string | null) => void>(),
  }
}

function baseProps(overrides: Partial<GraphCanvasProps> = {}): GraphCanvasProps & { on: ReturnType<typeof callbacks> } {
  return {
    elements: {
      nodes: [
        { id: "a", label: "Demo A", typeKey: "person", color: "#16a34a", isDraft: false },
        { id: "b", label: "Demo B", typeKey: "org", color: null, isDraft: false },
      ],
      edges: [],
    },
    positions: { a: { x: 0, y: 0 }, b: { x: 200, y: 50 } },
    layout: { strategy: "incremental" },
    selection: [],
    interaction: { connect: false, dragPin: true },
    ...overrides,
    on: callbacks(),
  }
}

describe("ReactFlowCanvas", () => {
  it("renders custom node with badges and claim marks", async () => {
    const props = baseProps({
      elements: {
        nodes: [
          {
            id: "a",
            label: "Demo PM",
            typeKey: "person",
            color: "#16a34a",
            isDraft: false,
            iconKey: "user",
            shape: "diamond",
            badges: ["★", "⚑", "⛔"],
            claim: "internal",
          },
          { id: "b", label: "Demo Risk", typeKey: "risk", color: null, isDraft: false, claim: "pending" },
        ],
        edges: [],
      },
    })
    render(<ReactFlowCanvas {...props} />)
    const node = await screen.findByTestId("rf-node-a")
    expect(node).toHaveAttribute("data-shape", "diamond")
    expect(node).toHaveTextContent("Demo PM")
    // At most two badge glyphs.
    expect(node).toHaveTextContent("★ ⚑")
    expect(node).not.toHaveTextContent("⛔")
    // Internal Only: ⊘ glyph with the text label, never a padlock.
    expect(node).toHaveTextContent("⊘")
    expect(node).toHaveTextContent("Internal only")
    expect(node.querySelector("svg.on-shape path")).not.toBeNull()
    expect(node.querySelectorAll("svg svg").length).toBe(1) // inline lucide icon
    const pending = await screen.findByTestId("rf-node-b")
    expect(pending).toHaveAttribute("data-claim", "pending")
    expect(pending).toHaveTextContent("Pending")
  })

  it("symmetric edge has no marker", async () => {
    const props = baseProps({
      elements: {
        nodes: baseProps().elements.nodes,
        edges: [
          { id: "e-dir", source: "a", target: "b", label: "leads", symmetric: false },
          { id: "e-sym", source: "b", target: "a", label: "works with", symmetric: true },
        ],
      },
    })
    render(<ReactFlowCanvas {...props} />)
    await screen.findByTestId("rf-edge-e-dir")
    expect(screen.getByTestId("rf-edge-arrow-e-dir")).toBeInTheDocument()
    expect(screen.getByTestId("rf-edge-e-sym")).toBeInTheDocument()
    expect(screen.queryByTestId("rf-edge-arrow-e-sym")).not.toBeInTheDocument()
    // Pure geometry agrees, and parallel siblings fan out instead of overlapping.
    expect(edgeGeometry(0, 0, 100, 0, { parallelIndex: 0, parallelCount: 1, reversed: false, symmetric: true }).arrow).toBeNull()
    const one = edgeGeometry(0, 0, 100, 0, { parallelIndex: 0, parallelCount: 2, reversed: false, symmetric: false })
    const two = edgeGeometry(0, 0, 100, 0, { parallelIndex: 1, parallelCount: 2, reversed: false, symmetric: false })
    expect(one.path).not.toBe(two.path)
    expect(one.arrow).not.toBeNull()
  })

  it("incremental placement does not move existing nodes", async () => {
    const ref = createRef<GraphCanvasHandle>()
    const props = baseProps()
    const { rerender } = render(<ReactFlowCanvas ref={ref} {...props} />)
    await screen.findByTestId("rf-node-a")
    const before = ref.current!.nodePositions()
    expect(before).toEqual({ a: { x: 0, y: 0 }, b: { x: 200, y: 50 } })

    const next = {
      nodes: [...props.elements.nodes, { id: "c", label: "Demo C", typeKey: "person", color: null, isDraft: false }],
      edges: [{ id: "e-ac", source: "a", target: "c", label: "knows", symmetric: false }],
    }
    rerender(<ReactFlowCanvas ref={ref} {...props} elements={next} />)
    await waitFor(() => expect(props.on.positionsChanged).toHaveBeenCalled())
    const delta = props.on.positionsChanged.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(Object.keys(delta)).toEqual(["c"])
    const after = ref.current!.nodePositions()
    expect(after.a).toEqual(before.a)
    expect(after.b).toEqual(before.b)
    expect(after.c).toBeDefined()
    await screen.findByTestId("rf-node-c")
  })

  it("isValidConnection uses canConnect", () => {
    const canConnect = vi.fn((s: string, t: string) => s === "a" && t === "b")
    const valid = connectionValidator(() => canConnect)
    expect(valid({ source: "a", target: "b" })).toBe(true)
    expect(valid({ source: "b", target: "a" })).toBe(false)
    expect(canConnect).toHaveBeenCalledWith("b", "a")
    // Self-loops are refused before asking; no predicate means any other target is valid.
    canConnect.mockClear()
    expect(valid({ source: "a", target: "a" })).toBe(false)
    expect(canConnect).not.toHaveBeenCalled()
    expect(connectionValidator(() => undefined)({ source: "a", target: "b" })).toBe(true)
  })

  it("handle.nodePositions returns model positions", async () => {
    const ref = createRef<GraphCanvasHandle>()
    render(<ReactFlowCanvas ref={ref} {...baseProps()} />)
    await screen.findByTestId("rf-node-b")
    expect(ref.current!.nodePositions()).toEqual({ a: { x: 0, y: 0 }, b: { x: 200, y: 50 } })
    // Screen positions follow the viewport transform (identity before any fit).
    expect(ref.current!.screenPositionOf("b")).toEqual({ x: 200, y: 50 })
    expect(ref.current!.screenPositionOf("missing")).toBeNull()
  })

  it("organic layout reports every node once, keeps pinned nodes fixed and runs once per token", async () => {
    const ref = createRef<GraphCanvasHandle>()
    const props = baseProps({
      positions: { a: { x: 5, y: 7, pinned: true } },
      layout: { strategy: "organic", runToken: 1, seed: 42 },
      elements: {
        nodes: [...baseProps().elements.nodes, { id: "c", label: "Demo C", typeKey: "person", color: null, isDraft: false }],
        edges: [
          { id: "e1", source: "a", target: "b", label: "knows", symmetric: false },
          { id: "e2", source: "b", target: "c", label: "knows", symmetric: false },
        ],
      },
    })
    const { rerender } = render(<ReactFlowCanvas ref={ref} {...props} />)
    await waitFor(() => expect(props.on.positionsChanged).toHaveBeenCalledTimes(1))
    const delta = props.on.positionsChanged.mock.calls[0][0] as Record<string, { x: number; y: number; pinned?: boolean }>
    expect(Object.keys(delta).sort()).toEqual(["a", "b", "c"])
    expect(delta.a).toEqual({ x: 5, y: 7, pinned: true })
    rerender(<ReactFlowCanvas ref={ref} {...props} selection={["b"]} />)
    await act(async () => {})
    expect(props.on.positionsChanged).toHaveBeenCalledTimes(1)
  })

  it("signals layoutDone after the organic layout is reported, and at once for an empty view", async () => {
    const props = baseProps({ positions: {}, layout: { strategy: "organic", runToken: 3, seed: 1, profile: "fast" } })
    render(<ReactFlowCanvas {...props} />)
    await waitFor(() => expect(props.on.layoutDone).toHaveBeenCalledTimes(1))
    expect(props.on.positionsChanged).toHaveBeenCalledTimes(1)
    expect(props.on.layoutDone.mock.calls[0][0]).toMatchObject({ runToken: 3 })
    expect(typeof props.on.layoutDone.mock.calls[0][0].ms).toBe("number")

    const empty = baseProps({ positions: {}, elements: { nodes: [], edges: [] }, layout: { strategy: "organic", runToken: 9 } })
    render(<ReactFlowCanvas {...empty} />)
    await waitFor(() => expect(empty.on.layoutDone).toHaveBeenCalledWith({ runToken: 9 }))
    expect(empty.on.positionsChanged).not.toHaveBeenCalled()
  })

  it("reports node hover for the card overlay", async () => {
    const props = baseProps()
    render(<ReactFlowCanvas {...props} />)
    const node = await screen.findByTestId("rf-node-a")
    fireEvent.mouseEnter(node.closest(".react-flow__node")!)
    expect(props.on.hover).toHaveBeenLastCalledWith("a")
    fireEvent.mouseLeave(node.closest(".react-flow__node")!)
    expect(props.on.hover).toHaveBeenLastCalledWith(null)
  })

  it("fast profile: fewer ticks, still deterministic and spread out", () => {
    const ids = Array.from({ length: 60 }, (_, i) => `n${i}`)
    const input = { nodeIds: ids, edges: ids.slice(1).map((id, i) => [ids[i], id] as [string, string]), fixed: {}, seed: 3 }
    const prod = forceLayout(input)
    const fast = forceLayout({ ...input, profile: "fast" })
    expect(fast).toEqual(forceLayout({ ...input, profile: "fast" }))
    expect(fast.ticks).toBeLessThan(prod.ticks)
    expect(fast.ticks).toBeLessThanOrEqual(FORCE_FAST.maxTicks)
    const pts = Object.values(fast.positions)
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThan(20)
  })

  it("worker layout is deterministic for the same seed", () => {
    const input = {
      nodeIds: ["a", "b", "c", "d", "e"],
      edges: [
        ["a", "b"],
        ["b", "c"],
        ["c", "d"],
        ["d", "a"],
        ["a", "e"],
      ] as [string, string][],
      fixed: { e: { x: 300, y: -40 } },
      seed: 7,
    }
    const first = forceLayout(input)
    const second = forceLayout(input)
    expect(second.positions).toEqual(first.positions)
    expect(first.positions.e).toEqual({ x: 300, y: -40 })
    expect(first.ticks).toBeGreaterThan(0)
    const other = forceLayout({ ...input, seed: 8 })
    expect(other.positions).not.toEqual(first.positions)
    // Spread out: no two nodes collapse onto each other.
    const pts = Object.values(first.positions)
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThan(30)
  })

  it("only the GraphCanvas widget is an application region; React Flow adds no live region or instructions", async () => {
    render(<GraphCanvas implementation="reactflow" label="Demo graph" {...baseProps()} />)
    await screen.findByTestId("rf-node-a")
    await waitFor(() => expect(document.querySelectorAll('[role="application"]')).toHaveLength(1))
    expect(screen.getByRole("application", { name: "Demo graph" })).toHaveAttribute("aria-roledescription", "graph")
    const surface = screen.getByTestId("graph-canvas-surface")
    expect(surface.querySelector('[role="application"]')).toBeNull()
    expect(surface.querySelector("[aria-live]")).toBeNull()
    // React Flow keeps its hidden instruction divs, but their text (about its own, disabled keyboard model) is blanked.
    const descs = Array.from(surface.querySelectorAll('[id^="react-flow__node-desc"], [id^="react-flow__edge-desc"]'))
    descs.forEach((desc) => expect(desc).toHaveTextContent(/^$/))
    expect(surface.querySelector(".react-flow")).toHaveAttribute("aria-hidden", "true")
    // Nothing focusable may sit inside the aria-hidden subtree (e.g. React Flow's attribution link).
    expect(surface.querySelector('[aria-hidden="true"]')!.querySelector('a, button, input, [tabindex]:not([tabindex="-1"])')).toBeNull()
    // The library credit stays visible as plain text outside the hidden subtree.
    const credit = screen.getByText("Graph rendering: React Flow")
    expect(credit.closest('[aria-hidden="true"]')).toBeNull()
    expect(credit.closest("a, button")).toBeNull()
    expect(credit).not.toHaveAttribute("tabindex")
  })
})
