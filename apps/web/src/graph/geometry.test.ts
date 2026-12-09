import { describe, expect, it } from "vitest"

import { nearestInDirection } from "./geometry"
import { canvasKeyAction } from "./keyboard"

describe("geometry", () => {
  const positions = {
    centre: { x: 0, y: 0 },
    right: { x: 100, y: 10 },
    farRight: { x: 300, y: 0 },
    upRightClose: { x: 40, y: -90 },
    left: { x: -120, y: 0 },
    up: { x: 5, y: -150 },
    down: { x: -10, y: 80 },
  }

  it("geometry picks spatially nearest node per arrow direction", () => {
    expect(nearestInDirection("centre", positions, "right")).toBe("right")
    expect(nearestInDirection("centre", positions, "left")).toBe("left")
    // Both lie in the up cone; upRightClose is nearer.
    expect(nearestInDirection("centre", positions, "up")).toBe("upRightClose")
    expect(nearestInDirection("centre", positions, "down")).toBe("down")
  })

  it("prefers nodes inside the direction cone over closer off-axis nodes", () => {
    const pts = { a: { x: 0, y: 0 }, offAxis: { x: 30, y: -60 }, straight: { x: 150, y: 0 } }
    expect(nearestInDirection("a", pts, "right")).toBe("straight")
  })

  it("falls back to the half-plane, and returns null when nothing lies that way", () => {
    const pts = { a: { x: 0, y: 0 }, steep: { x: 10, y: -200 } }
    expect(nearestInDirection("a", pts, "right")).toBe("steep")
    expect(nearestInDirection("a", pts, "left")).toBeNull()
    expect(nearestInDirection("missing", pts, "left")).toBeNull()
  })

  it("breaks ties deterministically by id", () => {
    const pts = { o: { x: 0, y: 0 }, b: { x: 100, y: 20 }, a: { x: 100, y: -20 } }
    expect(nearestInDirection("o", pts, "right")).toBe("a")
  })
})

describe("canvas key map", () => {
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
    canvasKeyAction({ key: k, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods })

  it("maps the graph keyboard model", () => {
    expect(key("ArrowRight")).toEqual({ kind: "move", direction: "right", extend: false })
    expect(key("ArrowUp", { shiftKey: true })).toEqual({ kind: "move", direction: "up", extend: true })
    expect(key("0")).toEqual({ kind: "fit" })
    expect(key("e")).toEqual({ kind: "command", command: "expand" })
    expect(key("F")).toEqual({ kind: "command", command: "focus" })
    expect(key("c")).toEqual({ kind: "command", command: "connect" })
    expect(key("]")).toEqual({ kind: "command", command: "nextEdge" })
    expect(key("[")).toEqual({ kind: "command", command: "prevEdge" })
    expect(key("Enter")).toEqual({ kind: "command", command: "open" })
    expect(key("Escape")).toEqual({ kind: "command", command: "clear" })
  })

  it("leaves modified keys to the browser and app", () => {
    expect(key("c", { metaKey: true })).toBeNull()
    expect(key("l", { altKey: true })).toBeNull()
    expect(key("Tab")).toBeNull()
  })
})
