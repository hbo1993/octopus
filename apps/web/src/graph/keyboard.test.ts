import { describe, expect, it } from "vitest"

import { canvasKeyAction } from "./keyboard"

const key = (k: string, mods: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) =>
  canvasKeyAction({ key: k, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods })

describe("canvasKeyAction", () => {
  it("opens relationship details with Shift+Enter", () => {
    expect(key("Enter", { shiftKey: true })).toEqual({ kind: "command", command: "openRelationship" })
    expect(key("Enter")).toEqual({ kind: "command", command: "open" })
  })

  it("maps P to path and ⇧E to collapse; plain E still expands", () => {
    expect(key("p")).toEqual({ kind: "command", command: "path" })
    expect(key("P")).toEqual({ kind: "command", command: "path" })
    expect(key("E", { shiftKey: true })).toEqual({ kind: "command", command: "collapse" })
    expect(key("e")).toEqual({ kind: "command", command: "expand" })
    expect(key("p", { metaKey: true })).toBeNull()
    expect(key("P", { shiftKey: true })).toBeNull()
  })
})
