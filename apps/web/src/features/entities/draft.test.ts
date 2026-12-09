import { describe, expect, it } from "vitest"

import type { PropertyDef } from "@/api/types"

import { implicitSaveMode, type Draft } from "./draft"

function def(key: string, required: boolean): PropertyDef {
  return {
    id: `00000000-0000-4000-8000-00000000000${key.length}`,
    key,
    label: key,
    description: null,
    datatype: "short_text",
    required_for_complete: required,
    is_personal_data: false,
    distribution_default: "standard",
    default_value: null,
    options: [],
    constraints: {},
    display_order: 1,
    version: 1,
  }
}

describe("implicitSaveMode (keeps CP2 behaviour until the explicit save choice lands)", () => {
  const defs = [def("title", true), def("note", false)]
  const values = (title: Draft): ((d: PropertyDef) => Draft) => (d) => (d.key === "title" ? title : null)

  it("saves active when every required property is answered (empty and none count)", () => {
    expect(implicitSaveMode(defs, values({ state: "value", value: "Lead" }))).toBe("active")
    expect(implicitSaveMode(defs, values({ state: "empty" }))).toBe("active")
    expect(implicitSaveMode(defs, values({ state: "none" }))).toBe("active")
  })

  it("saves as a draft when a required property is unknown", () => {
    expect(implicitSaveMode(defs, values(null))).toBe("draft")
  })

  it("saves as a draft when an edit clears a stored required value", () => {
    // EntityPage's draftFor: the edit (null = clear to unknown) wins over the stored value.
    const stored: Record<string, Draft> = { title: { state: "value", value: "Lead" } }
    const edits: Record<string, Draft> = { title: null }
    const draftFor = (d: PropertyDef): Draft => (d.key in edits ? edits[d.key] : (stored[d.key] ?? null))
    expect(implicitSaveMode(defs, draftFor)).toBe("draft")
  })
})
