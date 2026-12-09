import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { ApiError } from "@/api/problem"
import type { PropertyDef } from "@/api/types"

import { mapFieldErrors } from "./api"
import { PropertyField } from "./PropertyField"

const ERROR = "Synthetic field error."

function def(datatype: PropertyDef["datatype"], overrides: Partial<PropertyDef> = {}): PropertyDef {
  return {
    id: "77777777-7777-4777-8777-000000000001",
    key: "field",
    label: "Field",
    description: null,
    datatype,
    required_for_complete: false,
    is_personal_data: false,
    distribution_default: "standard",
    default_value: null,
    is_temporal: false,
    options: [],
    constraints: {},
    display_order: 1,
    version: 1,
    ...overrides,
  }
}

function renderField(d: PropertyDef, props: Partial<Parameters<typeof PropertyField>[0]> = {}) {
  return render(<PropertyField def={d} draft={null} onChange={() => {}} error={ERROR} showError {...props} />)
}

describe("PropertyField error links on compound controls", () => {
  it("the currency select is described by the field error", () => {
    renderField(def("money"), { draft: { state: "value", value: { amount: "x", currency: "CHF" } } })
    expect(screen.getByRole("textbox", { name: "Field" })).toHaveAccessibleDescription(ERROR)
    expect(screen.getByRole("combobox", { name: "Currency of Field" })).toHaveAccessibleDescription(ERROR)
  })

  it("every date range control is described by the field error", () => {
    renderField(def("date_range"), {
      draft: { state: "value", value: { from: { date: "2026-03-01", precision: "day" }, to: { date: "2026-01-01", precision: "day" } } },
    })
    for (const name of ["Start of Field", "End of Field", "Start precision of Field", "End precision of Field"])
      expect(screen.getByRole("combobox", { name })).toHaveAccessibleDescription(ERROR)
    expect(screen.getByLabelText("Start date of Field")).toHaveAccessibleDescription(ERROR)
    expect(screen.getByLabelText("End date of Field")).toHaveAccessibleDescription(ERROR)
  })

  it("a single date's precision select is described by the field error", () => {
    renderField(def("date"), { draft: { state: "value", value: { date: "2026-03-01", precision: "day" } } })
    expect(screen.getByRole("combobox", { name: "Precision of Field" })).toHaveAccessibleDescription(ERROR)
  })

  it("a user_ref field whose members failed to load is described by the load error", () => {
    renderField(def("user_ref"), { error: undefined, members: { error: true } })
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument()
    expect(screen.getByRole("group", { name: "Field" })).toHaveAccessibleDescription(
      "Workspace members couldn't be loaded. Reload the page to choose a person.",
    )
  })
})

describe("mapFieldErrors", () => {
  const problem = (code: string, key: string) =>
    new ApiError({
      status: 422,
      type: "validation_failed",
      title: "Validation failed",
      fieldErrors: [{ loc: ["properties", key], code, msg: "Value is not in the canonical format." }],
    })
  const defs = [
    { key: "amount", datatype: "number" as const },
    { key: "budget", datatype: "money" as const },
    { key: "owner", datatype: "user_ref" as const },
    { key: "site", datatype: "url" as const },
  ]

  it("words invalid_format for the field's datatype", () => {
    expect(mapFieldErrors(problem("invalid_format", "amount"), defs).properties.amount).toBe("Enter a number such as 12.5.")
    expect(mapFieldErrors(problem("invalid_format", "budget"), defs).properties.budget).toBe(
      "Enter an amount such as 1250000.00 and choose a currency.",
    )
    expect(mapFieldErrors(problem("invalid_format", "owner"), defs).properties.owner).toBe("Choose a workspace member.")
  })

  it("falls back to the server message for other datatypes or without definitions", () => {
    expect(mapFieldErrors(problem("invalid_format", "site"), defs).properties.site).toBe("Value is not in the canonical format.")
    expect(mapFieldErrors(problem("invalid_format", "budget")).properties.budget).toBe("Value is not in the canonical format.")
  })
})
