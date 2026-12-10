import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { claim } from "@/test/claims"

import { ClaimMarks } from "./ClaimMarks"

function renderMarks(overrides: Parameters<typeof claim>[0]) {
  return render(
    <TooltipProvider>
      <ClaimMarks claim={claim(overrides)} density="compact" />
    </TooltipProvider>,
  )
}

describe("ClaimMarks (compact)", () => {
  it("renders nothing for fact, unverified, manual, active and standard", () => {
    const { container } = renderMarks({})
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ["observation", "◔ Obs", "Claim type: Observation"],
    ["assumption", "◇ Assumption", "Claim type: Assumption"],
    ["proposal", "◈ Proposal", "Claim type: Proposal"],
  ] as const)("shows claim type %s as %s", (claimType, text, name) => {
    renderMarks({ claim_type: claimType })
    const mark = screen.getByRole("img", { name })
    expect(mark).toHaveTextContent(text)
  })

  it.each([
    ["verified", "✓ Verified", "Verification: Verified"],
    ["disputed", "⚠ Disputed", "Verification: Disputed"],
  ] as const)("shows verification %s as %s", (verification, text, name) => {
    renderMarks({ verification })
    expect(screen.getByRole("img", { name })).toHaveTextContent(text)
  })

  it("shows AI origins as ✦ AI", () => {
    renderMarks({ origin: "ai_extracted" })
    expect(screen.getByRole("img", { name: "Origin: AI extracted" })).toHaveTextContent("✦ AI")
  })

  it("names every mark with its full label and adds the Internal only tag", () => {
    renderMarks({ claim_type: "proposal", verification: "disputed", origin: "ai_inferred", distribution: "internal_only", lifecycle: "superseded" })
    expect(screen.getAllByRole("img").map((m) => m.getAttribute("aria-label"))).toEqual([
      "Claim type: Proposal",
      "Verification: Disputed",
      "Origin: AI inferred",
      "Lifecycle: Superseded",
    ])
    expect(screen.getByText("Internal only")).toBeInTheDocument()
  })
})
