import { fireEvent, render, screen } from "@testing-library/react"
import { useImperativeHandle, type Ref } from "react"
import { describe, expect, it, vi } from "vitest"

import type { CanvasSnapshot, GraphCanvasHandle, GraphCanvasProps } from "./types"

const SNAPSHOT: CanvasSnapshot = { nodeIds: ["n1"], edgeIds: [], selection: [], activeId: null, highlighted: [], dimmed: false, zoom: 1, connectTarget: null }

// jsdom cannot render Cytoscape: a stand-in implementation with a fixed handle and a focusable child.
vi.mock("./cytoscape/CytoscapeCanvas", () => ({
  CytoscapeCanvas: ({ ref }: { ref?: Ref<GraphCanvasHandle> }) => {
    useImperativeHandle(ref, () => ({
      fit() {},
      center() {},
      zoomBy() {},
      screenPositionOf: (id: string) => (id === "n1" ? { x: 10, y: 20 } : null),
      nodePositions: () => ({ n1: { x: 1, y: 2 } }),
      snapshot: () => SNAPSHOT,
    }))
    return <button type="button">inner</button>
  },
}))

const { GraphCanvas } = await import("./GraphCanvas")

function props(on: Partial<GraphCanvasProps["on"]> = {}): GraphCanvasProps {
  return {
    elements: { nodes: [{ id: "n1", label: "Demo PM", typeKey: "person", color: null, isDraft: false }], edges: [] },
    positions: {},
    layout: { strategy: "incremental" },
    selection: [],
    interaction: { connect: false, dragPin: true },
    on: { select: vi.fn(), activate: vi.fn(), connectRequest: vi.fn(), positionsChanged: vi.fn(), expandRequest: vi.fn(), keyCommand: vi.fn(), ...on },
  }
}

describe("GraphCanvas", () => {
  it("registers window.__octopusCanvas in dev and removes it on unmount", () => {
    expect(import.meta.env.DEV).toBe(true)
    const { unmount } = render(<GraphCanvas label="Graph" {...props()} />)
    vi.spyOn(screen.getByRole("application"), "getBoundingClientRect").mockReturnValue({ left: 100, top: 50 } as DOMRect)
    const hook = window.__octopusCanvas
    expect(hook).toBeDefined()
    expect(hook!.snapshot()).toEqual(SNAPSHOT)
    expect(hook!.nodePositions()).toEqual({ n1: { x: 1, y: 2 } })
    // Viewport coordinates: the container offset is added.
    expect(hook!.screenPositionOf("n1")).toEqual({ x: 110, y: 70 })
    expect(hook!.screenPositionOf("missing")).toBeNull()
    unmount()
    expect(window.__octopusCanvas).toBeUndefined()
  })

  it("focusIn fires when the widget itself receives focus", () => {
    const focusIn = vi.fn()
    render(<GraphCanvas label="Graph" {...props({ focusIn })} />)
    fireEvent.focus(screen.getByRole("button", { name: "inner" }))
    expect(focusIn).not.toHaveBeenCalled()
    fireEvent.focus(screen.getByRole("application"))
    expect(focusIn).toHaveBeenCalledTimes(1)
  })
})
