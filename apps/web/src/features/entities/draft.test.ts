import { describe, expect, it } from "vitest"

import type { PropertyDef } from "@/api/types"

import { entityStatus, normalise } from "./draft"

function def(key: string, label: string, required: boolean): PropertyDef {
  return {
    id: `00000000-0000-4000-8000-00000000000${key.length}`,
    key,
    label,
    description: null,
    datatype: "short_text",
    required_for_complete: required,
    is_personal_data: false,
    distribution_default: "standard",
    default_value: null,
    is_temporal: false,
    options: [],
    constraints: {},
    display_order: 1,
    version: 1,
  }
}

describe("entityStatus", () => {
  const defs = [def("title", "Title", true), def("budget", "Budget", true), def("note", "Note", false)]

  it("is null for an active record", () => {
    expect(entityStatus({ is_draft: false, saved_as_draft: false, missing_required: [] }, defs)).toBeNull()
  })

  it("says Draft when the user saved it as a draft, complete or not", () => {
    expect(entityStatus({ is_draft: true, saved_as_draft: true, missing_required: [] }, defs)).toEqual({ label: "Draft", missing: [] })
    expect(entityStatus({ is_draft: true, saved_as_draft: true, missing_required: ["budget"] }, defs)).toEqual({ label: "Draft", missing: ["Budget"] })
  })

  it("says Incomplete with the missing labels in server order when not saved as a draft", () => {
    expect(entityStatus({ is_draft: true, saved_as_draft: false, missing_required: ["title", "budget"] }, defs)).toEqual({
      label: "Incomplete (missing: Title, Budget)",
      missing: ["Title", "Budget"],
    })
  })

  it("falls back to the key when a definition is unknown to the client", () => {
    expect(entityStatus({ is_draft: true, saved_as_draft: false, missing_required: ["gone"] }, defs)?.label).toBe("Incomplete (missing: gone)")
  })
})

describe("normalise", () => {
  it("treats an untouched money or date range control as Unknown", () => {
    expect(normalise({ state: "value", value: { amount: "", currency: "" } })).toBeNull()
    expect(normalise({ state: "value", value: { from: { date: "", precision: "day" }, to: { date: "", precision: "day" } } })).toBeNull()
  })

  it("treats a money value without an amount as Unknown whatever the currency", () => {
    // A single allowed currency is preselected, so clearing the amount must return to Unknown.
    expect(normalise({ state: "value", value: { amount: "", currency: "CHF" } })).toBeNull()
    expect(normalise({ state: "value", value: { amount: "", currency: "" } })).toBeNull()
    expect(normalise({ state: "value", value: { amount: "12", currency: "" } })).not.toBeNull()
  })

  it("keeps partly filled date ranges so validation can explain them", () => {
    expect(normalise({ state: "value", value: { from: { status: "unknown" }, to: { date: "", precision: "day" } } })).not.toBeNull()
  })
})
