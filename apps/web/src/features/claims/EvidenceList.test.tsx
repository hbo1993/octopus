import { render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import type { Evidence } from "@/api/types"
import { TooltipProvider } from "@/components/ui/tooltip"

import { EvidenceList } from "./EvidenceList"

const VALUE_ID = "55555555-5555-4555-8555-555555555555"

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    id: "e1111111-1111-4111-8111-111111111111",
    link_id: "l1111111-1111-4111-8111-111111111111",
    target: { kind: "property_value", id: VALUE_ID, property_key: "title", lifecycle: "active" },
    source_type: "meeting_record",
    title: "Steering committee 3",
    body: null,
    reference: null,
    observed_on: "2026-11-20",
    distribution: "standard",
    author: { id: "11111111-1111-4111-8111-111111111111", display_name: "Synthetic Editor" },
    created_at: "2026-12-01T09:00:00Z",
    version: 1,
    ...overrides,
  }
}

function renderList(items: Evidence[]) {
  return render(
    <TooltipProvider>
      <EvidenceList items={items} />
    </TooltipProvider>,
  )
}

describe("EvidenceList", () => {
  it("evidence renders text and only http links", () => {
    const { container } = renderList([
      evidence({ id: "e1", body: "<img src=x onerror=alert(1)>", reference: "javascript:alert(1)", title: "Unsafe" }),
      evidence({ id: "e2", source_type: "link", reference: "https://example.test/doc", title: "Safe" }),
    ])
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument()
    expect(container.querySelector("img")).toBeNull()
    const [unsafe, safe] = screen.getAllByRole("listitem")
    expect(within(unsafe).getByText("javascript:alert(1)")).toBeInTheDocument()
    expect(within(unsafe).queryByRole("link")).not.toBeInTheDocument()
    const link = within(safe).getByRole("link", { name: "https://example.test/doc" })
    expect(link).toHaveAttribute("href", "https://example.test/doc")
    expect(link).toHaveAttribute("rel", "noopener noreferrer")
  })

  it("shows source, title, author, observed date and markers", () => {
    renderList([
      evidence({ id: "e1", source_type: "note", title: "Synthetic note", observed_on: null }),
      evidence({ id: "e2", source_type: "document_ref", title: "Synthetic doc", distribution: "internal_only" }),
      evidence({ id: "e3", source_type: "meeting_record", title: "Synthetic meeting" }),
      evidence({
        id: "e4",
        source_type: "link",
        title: "Synthetic link",
        target: { kind: "property_value", id: VALUE_ID, property_key: "title", lifecycle: "superseded" },
      }),
    ])
    const [note, doc, meeting, link] = screen.getAllByRole("listitem")
    expect(note).toHaveTextContent("Note")
    expect(note).toHaveTextContent("Synthetic note")
    expect(note).toHaveTextContent(/Added by Synthetic Editor on .*2026/)
    expect(note).toHaveTextContent("Observed date unknown")
    expect(note).not.toHaveTextContent("Internal only")
    expect(doc).toHaveTextContent("Document reference")
    expect(doc).not.toHaveTextContent("⊘")
    expect(doc).not.toHaveTextContent("Internal only")
    expect(meeting).toHaveTextContent("Meeting record")
    expect(meeting).toHaveTextContent("Observed 20 Nov 2026")
    expect(meeting).not.toHaveTextContent("on a previous value")
    expect(link).toHaveTextContent("Link")
    expect(link).toHaveTextContent("on a previous value")
  })

  it("says when no evidence is recorded", () => {
    renderList([])
    expect(screen.getByText("No evidence recorded")).toBeInTheDocument()
  })
})
