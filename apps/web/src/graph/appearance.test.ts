import { describe, expect, it } from "vitest"

import { DEFAULT_APPEARANCE, isDefaultAppearance, isHexColor, nodeGeometry, shade, withDefaults } from "./appearance"

describe("appearance helpers", () => {
  it("fills missing fields with the defaults", () => {
    expect(withDefaults(null)).toEqual(DEFAULT_APPEARANCE)
    expect(withDefaults({ shape: "diamond" })).toEqual({ ...DEFAULT_APPEARANCE, shape: "diamond" })
    expect(isDefaultAppearance(withDefaults(undefined))).toBe(true)
  })

  it("keeps sizes ordered and wide shapes wider than tall", () => {
    const s = nodeGeometry({ shape: "circle", size: "small" }).height
    const m = nodeGeometry({ shape: "circle", size: "medium" })
    const l = nodeGeometry({ shape: "circle", size: "large" }).height
    expect(m).toMatchObject({ width: 34, height: 34, shape: "ellipse" })
    expect(s).toBeLessThan(m.height)
    expect(l).toBeGreaterThan(m.height)
    const rect = nodeGeometry({ shape: "rounded_rectangle", size: "medium" })
    expect(rect.shape).toBe("round-rectangle")
    expect(rect.width).toBeGreaterThan(rect.height)
  })

  it("shades a colour darker and validates HEX", () => {
    expect(shade("#ffffff")).not.toBe("#ffffff")
    expect(shade("#000000")).toBe("#000000")
    expect(isHexColor("#4f46e5")).toBe(true)
    expect(isHexColor("#abc")).toBe(true)
    expect(isHexColor("4f46e5")).toBe(false)
  })
})
