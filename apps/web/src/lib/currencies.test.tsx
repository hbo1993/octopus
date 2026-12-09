import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import fixture from "../../../../fixtures/validation/currencies.json" with { type: "json" }
import { emptyConstraintDraft } from "@/features/ontology/constraints"
import { ConstraintsEditor } from "@/features/ontology/ConstraintsEditor"

import { CURRENCY_CODES } from "./currencies"

describe("currencies", () => {
  it("exposes exactly the committed ISO 4217 codes", () => {
    expect([...CURRENCY_CODES]).toEqual(fixture.map((c) => c.code))
  })

  it("the currency select offers exactly the codes in currencies.json", () => {
    render(<ConstraintsEditor datatype="money" value={emptyConstraintDraft()} onChange={() => {}} errors={{}} />)
    const select = screen.getByRole("combobox", { name: /add currency/i })
    const offered = Array.from(select.querySelectorAll("option")).map((o) => o.value).filter(Boolean)
    expect(offered).toEqual(fixture.map((c) => c.code))
  })
})
