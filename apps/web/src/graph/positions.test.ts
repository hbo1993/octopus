import { afterEach, describe, expect, it } from "vitest"

import { clearOtherWorkspacePositions, loadPositions, savePositions } from "./positions"

const WS = "33333333-3333-4333-8333-333333333333"
const OTHER_WS = "44444444-4444-4444-8444-444444444444"
const FOCUS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

afterEach(() => {
  window.sessionStorage.clear()
})

describe("positions", () => {
  it("positions persist in session storage only", () => {
    savePositions(WS, FOCUS, { n1: { x: 10, y: 20, pinned: true }, n2: { x: -5, y: 3 } })
    expect(loadPositions(WS, FOCUS)).toEqual({ n1: { x: 10, y: 20, pinned: true }, n2: { x: -5, y: 3 } })
    expect(window.localStorage.length).toBe(0)
    expect(Object.keys(window.sessionStorage)).toEqual([`octopus.graph.positions.v2:${WS}:${FOCUS}`])
  })

  it("keys by workspace and focus", () => {
    savePositions(WS, FOCUS, { n1: { x: 1, y: 1 } })
    expect(loadPositions(WS, "other-focus")).toEqual({})
    expect(loadPositions(OTHER_WS, FOCUS)).toEqual({})
  })

  it("ignores corrupt or non-finite entries", () => {
    window.sessionStorage.setItem(`octopus.graph.positions.v2:${WS}:${FOCUS}`, "{not json")
    expect(loadPositions(WS, FOCUS)).toEqual({})
    window.sessionStorage.setItem(
      `octopus.graph.positions.v2:${WS}:${FOCUS}`,
      JSON.stringify({ ok: { x: 1, y: 2 }, bad: { x: "1", y: 2 }, nan: { x: null, y: 2 }, junk: 3 }),
    )
    expect(loadPositions(WS, FOCUS)).toEqual({ ok: { x: 1, y: 2 } })
  })

  it("drops other workspaces' positions on switch", () => {
    savePositions(WS, FOCUS, { n1: { x: 1, y: 1 } })
    savePositions(OTHER_WS, FOCUS, { n1: { x: 2, y: 2 } })
    window.sessionStorage.setItem("unrelated", "keep")
    clearOtherWorkspacePositions(WS)
    expect(loadPositions(WS, FOCUS)).toEqual({ n1: { x: 1, y: 1 } })
    expect(loadPositions(OTHER_WS, FOCUS)).toEqual({})
    expect(window.sessionStorage.getItem("unrelated")).toBe("keep")
  })
})
