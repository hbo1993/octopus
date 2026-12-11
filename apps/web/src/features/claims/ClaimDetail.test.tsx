import { render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { claim } from "@/test/claims"

import { ClaimDetail } from "./ClaimDetail"

describe("ClaimDetail", () => {
  it("keeps evidence and provenance visible without showing classification controls", () => {
    render(
      <ClaimDetail claim={claim({ claim_type: "proposal", verification: "verified", distribution: "internal_only", asserted_by_name: "Synthetic Editor" })} label="Title">
        <p>Evidence from the org chart</p>
      </ClaimDetail>,
    )
    const detail = screen.getByRole("region", { name: "Evidence and history for Title" })
    expect(detail).toHaveTextContent("Recorded by Synthetic Editor")
    expect(detail).toHaveTextContent("Evidence from the org chart")
    expect(detail).not.toHaveTextContent(/Claim type|Verification|Distribution|Internal only/)
    expect(within(detail).queryByRole("button")).not.toBeInTheDocument()
  })
})
