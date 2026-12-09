import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import fixture from "../../../../fixtures/validation/currencies.json" with { type: "json" }
import { emptyConstraintDraft } from "@/features/ontology/constraints"
import { ConstraintsEditor } from "@/features/ontology/ConstraintsEditor"

import { CURRENCY_CODES, formatMoney } from "./currencies"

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

  it("formats amounts to the currency's minor units without changing the stored value", () => {
    const grouped = (text: string) => text.replace(/[\s\u00a0\u202f',.]/g, "")
    expect(formatMoney("1250000", "CHF")).toMatch(/ CHF$/)
    expect(grouped(formatMoney("1250000", "CHF"))).toBe("125000000CHF")
    expect(grouped(formatMoney("5000", "JPY"))).toBe("5000JPY")
    expect(grouped(formatMoney("-12.5", "EUR"))).toBe("-1250EUR")
    // exact for amounts beyond float precision
    expect(grouped(formatMoney("12345678901234567.89", "USD"))).toBe("1234567890123456789USD")
  })
})
