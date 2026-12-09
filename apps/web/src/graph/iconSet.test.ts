import { describe, expect, it } from "vitest"
import iconKeys from "../../../../fixtures/validation/icon_keys.json" with { type: "json" }
import { GRAPH_ICON_KEYS, iconKeyOrFallback } from "./iconSet"
import { ICON_COMPONENTS } from "./reactflow/icons"

describe("graph icon keys", () => {
  it("come from the shared fixture the API validates against", () => {
    expect([...GRAPH_ICON_KEYS]).toEqual(iconKeys)
    expect(new Set(GRAPH_ICON_KEYS).size).toBe(GRAPH_ICON_KEYS.length)
  })

  it("each have an inline React Flow icon (and no extra icons exist)", () => {
    expect(Object.keys(ICON_COMPONENTS).sort()).toEqual([...GRAPH_ICON_KEYS].sort())
  })

  it("fall back to circle for unknown keys", () => {
    expect(iconKeyOrFallback("user")).toBe("user")
    expect(iconKeyOrFallback("rocket-ship")).toBe("circle")
  })
})
