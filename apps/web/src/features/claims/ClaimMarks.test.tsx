import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { claim } from "@/test/claims"

import { ClaimMarks } from "./ClaimMarks"

describe("ClaimMarks", () => {
  it("hides claim type and verification", () => {
    const { container } = render(<ClaimMarks claim={claim({ claim_type: "proposal", verification: "disputed" })} />)
    expect(container).toBeEmptyDOMElement()
  })

  it("shows the origin in plain words and superseded lifecycle", () => {
    render(<ClaimMarks claim={claim({ origin: "ai_inferred", lifecycle: "superseded" })} />)
    expect(screen.getByRole("img", { name: "Origin: Suggested by Octopilot" })).toHaveTextContent("Suggested by Octopilot")
    expect(screen.getByRole("img", { name: "Lifecycle: Superseded" })).toHaveTextContent("Superseded")
  })
})
