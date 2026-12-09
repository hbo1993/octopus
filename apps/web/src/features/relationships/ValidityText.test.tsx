import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { ValidityText } from "./ValidityText"

describe("ValidityText", () => {
  it("distinguishes unknown from open-ended", () => {
    const { rerender, container } = render(
      <ValidityText validity={{ from: { date: "2026-03-01", precision: "month" }, to: { status: "open" } }} ended={false} />,
    )
    expect(container).toHaveTextContent("Mar 2026 → open")
    rerender(<ValidityText validity={{ from: { status: "unknown" }, to: { status: "open" } }} ended={false} />)
    expect(container).toHaveTextContent("Unknown → open")
    rerender(
      <ValidityText
        validity={{ from: { date: "2026-03-01", precision: "day" }, to: { date: "2026-06-30", precision: "day" } }}
        ended={false}
      />,
    )
    expect(container).toHaveTextContent("1 Mar 2026 → 30 Jun 2026")
    expect(screen.queryByText("Ended")).not.toBeInTheDocument()
    rerender(<ValidityText validity={{ from: { date: "2026-03-01", precision: "month" }, to: { status: "unknown" } }} ended={false} />)
    expect(container).toHaveTextContent("Mar 2026 → Unknown")
    expect(container).not.toHaveTextContent(/open/i)
    rerender(
      <ValidityText
        validity={{ from: { status: "unknown" }, to: { date: "2026-06-01", precision: "month" } }}
        ended
      />,
    )
    expect(container).toHaveTextContent("Unknown → Jun 2026")
    expect(screen.getByText("Ended")).toBeInTheDocument()
  })
})
