import { render } from "@testing-library/react"
import { createRef } from "react"
import { describe, expect, it, vi } from "vitest"

import type { StoredPosition } from "../positions"
import type { CanvasNode, GraphCanvasHandle, GraphCanvasProps } from "../types"

// The real Cytoscape core and fcose, run headless (jsdom has no canvas): only the renderer is swapped out.
vi.mock("cytoscape", async (importOriginal) => {
  const actual = (await importOriginal<{ default: typeof import("cytoscape") }>()).default
  const headless = (options: Record<string, unknown>) => actual({ ...options, container: undefined, headless: true, styleEnabled: true })
  return { default: Object.assign(headless, { use: actual.use }) }
})

const { CytoscapeCanvas } = await import("./CytoscapeCanvas")

const node = (id: string): CanvasNode => ({ id, label: `Demo ${id}`, typeKey: "person", color: null, isDraft: false })

describe("CytoscapeCanvas organic layout with real fcose", () => {
  it("re-layout keeps pinned nodes exactly where they are, in the delta and on the canvas", () => {
    const ids = ["a", "b", "c", "d", "e", "f"]
    const pinned: Record<string, StoredPosition> = { a: { x: 123.4, y: -56.7, pinned: true }, d: { x: -300, y: 210.5, pinned: true } }
    const positionsChanged = vi.fn()
    const layoutDone = vi.fn()
    const handle = createRef<GraphCanvasHandle>()
    const props: GraphCanvasProps = {
      elements: {
        nodes: ids.map(node),
        edges: [
          ["a", "b"],
          ["b", "c"],
          ["c", "d"],
          ["d", "e"],
          ["e", "f"],
          ["f", "a"],
        ].map(([s, t]) => ({ id: `${s}${t}`, source: s, target: t, label: "knows", symmetric: true })),
      },
      positions: pinned,
      layout: { strategy: "organic", runToken: 1, seed: 3, animate: false },
      selection: [],
      interaction: { connect: false, dragPin: true },
      on: { select: vi.fn(), activate: vi.fn(), connectRequest: vi.fn(), positionsChanged, expandRequest: vi.fn(), keyCommand: vi.fn(), layoutDone },
    }
    render(<CytoscapeCanvas ref={handle} {...props} />)

    expect(layoutDone).toHaveBeenCalledTimes(1)
    expect(positionsChanged).toHaveBeenCalledTimes(1)
    const delta = positionsChanged.mock.calls[0][0] as Record<string, StoredPosition>
    expect(Object.keys(delta).sort()).toEqual(ids)
    expect(delta.a).toEqual(pinned.a)
    expect(delta.d).toEqual(pinned.d)
    const final = handle.current!.nodePositions()
    expect(final.a).toEqual({ x: 123.4, y: -56.7 })
    expect(final.d).toEqual({ x: -300, y: 210.5 })
    // The unpinned nodes were actually laid out (not left at the seeded start on top of each other).
    const free = ["b", "c", "e", "f"].map((id) => `${Math.round(final[id].x)},${Math.round(final[id].y)}`)
    expect(new Set(free).size).toBe(4)
  })
})
