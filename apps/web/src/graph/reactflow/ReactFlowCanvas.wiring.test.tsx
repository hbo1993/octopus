import { act, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { beforeAll, describe, expect, it, vi } from "vitest"

import type { StoredPosition } from "../positions"
import type { GraphCanvasProps } from "../types"
import type { OntologyEdge, OntologyNode } from "./elements"

/**
 * Captures the props the canvas hands to <ReactFlow> (the real component still renders), so the
 * wiring of callbacks can be asserted without simulating pointer gestures in jsdom.
 */
type FlowProps = ComponentProps<typeof import("@xyflow/react").ReactFlow<OntologyNode, OntologyEdge>>
const captured = vi.hoisted(() => ({ props: null as FlowProps | null }))
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>()
  const Real = actual.ReactFlow
  return {
    ...actual,
    ReactFlow: (props: FlowProps) => {
      captured.props = props
      return <Real {...props} />
    },
  }
})

const { ReactFlowCanvas } = await import("./ReactFlowCanvas")

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 800 })
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 600 })
})

function props(overrides: Partial<GraphCanvasProps> = {}) {
  const on = {
    select: vi.fn(),
    activate: vi.fn(),
    connectRequest: vi.fn<(s: string, t: string) => void>(),
    positionsChanged: vi.fn<(delta: Record<string, StoredPosition>) => void>(),
    expandRequest: vi.fn(),
    keyCommand: vi.fn(),
  }
  const base: GraphCanvasProps = {
    elements: {
      nodes: [
        { id: "a", label: "Demo A", typeKey: "person", color: null, isDraft: false },
        { id: "b", label: "Demo B", typeKey: "org", color: null, isDraft: false },
        { id: "c", label: "Demo C", typeKey: "org", color: null, isDraft: false },
      ],
      edges: [],
    },
    positions: { a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, c: { x: 0, y: 200 } },
    layout: { strategy: "incremental" },
    selection: [],
    interaction: { connect: true, dragPin: true },
    on,
    ...overrides,
  }
  return { ...base, on }
}

describe("ReactFlowCanvas wiring", () => {
  it("passes our validator as isValidConnection and turns a completed connection into connectRequest only", async () => {
    const canConnect = vi.fn((s: string, t: string) => s === "a" && t === "b")
    const p = props({ interaction: { connect: true, dragPin: true, canConnect } })
    render(<ReactFlowCanvas {...p} />)
    await screen.findByTestId("rf-node-a")
    const flow = captured.props!
    expect(flow.nodesConnectable).toBe(true)
    expect(flow.isValidConnection!({ source: "a", target: "b", sourceHandle: null, targetHandle: null })).toBe(true)
    expect(flow.isValidConnection!({ source: "b", target: "a", sourceHandle: null, targetHandle: null })).toBe(false)
    expect(flow.isValidConnection!({ source: "a", target: "a", sourceHandle: null, targetHandle: null })).toBe(false)
    expect(canConnect).toHaveBeenCalledWith("a", "b")
    expect(canConnect).toHaveBeenCalledWith("b", "a")
    act(() => flow.onConnect!({ source: "a", target: "b", sourceHandle: "connect", targetHandle: "t" }))
    expect(p.on.connectRequest).toHaveBeenCalledWith("a", "b")
    // The library never gets an edge added locally: the server decides.
    expect(captured.props!.edges).toHaveLength(0)
  })

  it("viewers get no connectable nodes", async () => {
    render(<ReactFlowCanvas {...props({ interaction: { connect: false, dragPin: false } })} />)
    await screen.findByTestId("rf-node-a")
    expect(captured.props!.nodesConnectable).toBe(false)
    expect(captured.props!.nodesDraggable).toBe(false)
  })

  it("dragging a selected node moves and pins only that node (selection is not React Flow's node.selected)", async () => {
    const p = props({ selection: ["a", "b"] })
    render(<ReactFlowCanvas {...p} />)
    await screen.findByTestId("rf-node-a")
    const flow = captured.props!
    // React Flow drags every node whose `selected` is true; ours carry selection in data only.
    expect(flow.nodes!.every((n) => n.selected === undefined)).toBe(true)
    expect(flow.nodes!.filter((n) => n.data.selected).map((n) => n.id)).toEqual(["a", "b"])
    expect(flow.selectNodesOnDrag).toBe(false)
    expect(screen.getByTestId("rf-node-a")).toHaveAttribute("data-selected", "true")

    // React Flow reports position changes for the dragged node only; drag stop pins exactly that node.
    const nodeA = flow.nodes!.find((n) => n.id === "a")!
    act(() => {
      const changes = [{ id: "a", type: "position" as const, position: { x: 40, y: 30 }, dragging: true }]
      flow.onNodesChange!({ [Symbol.iterator]: () => changes[Symbol.iterator]() } as never)
    })
    act(() => flow.onNodeDragStop!(new MouseEvent("mouseup") as never, nodeA, [nodeA]))
    expect(p.on.positionsChanged).toHaveBeenLastCalledWith({ a: { x: 40, y: 30, pinned: true } })
    const positions = Object.fromEntries(captured.props!.nodes!.map((n) => [n.id, n.position]))
    expect(positions).toEqual({ a: { x: 40, y: 30 }, b: { x: 200, y: 0 }, c: { x: 0, y: 200 } })
  })
})
