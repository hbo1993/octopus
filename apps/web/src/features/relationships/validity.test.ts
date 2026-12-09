import { describe, expect, it } from "vitest"

import { periodEnd, todayIso, validityProblem } from "./validity"

describe("validity helpers", () => {
  it("today is the UTC date, like the server's ended test", () => {
    // 23:30 on 31 Dec in UTC-5 is already 1 Jan in UTC.
    expect(todayIso(new Date("2027-01-01T04:30:00Z"))).toBe("2027-01-01")
    expect(todayIso(new Date("2026-12-10T23:59:59Z"))).toBe("2026-12-10")
  })

  it("compares a start with the end of a coarse end period", () => {
    expect(periodEnd("2026-04-01", "quarter")).toBe("2026-06-30")
    expect(periodEnd("2024-02-01", "month")).toBe("2024-02-29")
    expect(validityProblem({ from: { date: "2026-06-15", precision: "day" }, to: { date: "2026-06-01", precision: "month" } })).toBeUndefined()
    expect(validityProblem({ from: { date: "2026-07-01", precision: "day" }, to: { date: "2026-06-01", precision: "month" } })).toMatch(/start/)
    expect(validityProblem({ from: { status: "unknown" }, to: { date: "", precision: "day" } })).toMatch(/Enter a date/)
  })
})
