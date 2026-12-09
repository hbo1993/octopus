import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"

import { INTERNAL_ONLY_EXPLANATION, InternalOnlyTag } from "./InternalOnlyTag"

describe("InternalOnlyTag", () => {
  it("announces its label once as the name and the explanation once as the description", () => {
    render(
      <TooltipProvider>
        <InternalOnlyTag />
      </TooltipProvider>,
    )
    const tag = document.querySelector<HTMLElement>("[data-slot=internal-only-tag]")!
    expect(tag).toHaveAttribute("tabindex", "0")
    // The explanation is not part of the tag's own text (it would be read twice: content, then description).
    expect(tag).toHaveTextContent(/^⊘\s*Internal only$/)
    expect(tag).not.toHaveTextContent(INTERNAL_ONLY_EXPLANATION)
    expect(tag).toHaveAccessibleDescription(INTERNAL_ONLY_EXPLANATION)
    // The glyph is decorative; no padlock wording anywhere (ADR-0002: not access control).
    expect(screen.getByText("⊘")).toHaveAttribute("aria-hidden")
    expect(document.body.textContent?.toLowerCase()).not.toContain("lock")
  })
})
