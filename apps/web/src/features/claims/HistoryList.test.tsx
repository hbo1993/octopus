import { render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import type { ClaimHistory, HistoryEntry, PropertyDef } from "@/api/types"
import { TooltipProvider } from "@/components/ui/tooltip"

import { HistoryList } from "./HistoryList"

const REL = "22222222-2222-4222-8222-222222222222"
const VALUE = "55555555-5555-4555-8555-555555555555"
const EDU = "66666666-6666-4666-8666-666666666666"
const GONE = "77777777-7777-4777-8777-777777777777"
const AT = "2026-12-01T09:00:00Z"

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    at: AT,
    actor: { id: "11111111-1111-4111-8111-111111111111", display_name: "Synthetic Editor" },
    target: { kind: "relationship", id: REL, property_key: null },
    change: "superseded",
    field_keys: ["validity"],
    prior: { validity: { from: { date: "2026-03-01", precision: "month" }, to: { status: "open" } } },
    successor_id: null,
    note: null,
    ...overrides,
  }
}

const TITLE_DEF = { key: "title", label: "Title", datatype: "short_text", options: [] } as unknown as PropertyDef

function renderList(history: Partial<ClaimHistory>, propertyDefs?: PropertyDef[]) {
  return render(
    <TooltipProvider>
      <HistoryList history={{ items: [], truncated: false, names: {}, ...history }} propertyDefs={propertyDefs} />
    </TooltipProvider>,
  )
}

describe("HistoryList", () => {
  it("superseded shows the actor, date and prior validity", () => {
    renderList({ items: [entry()] })
    expect(screen.getByText(/^Superseded by Synthetic Editor · /)).toBeInTheDocument()
    expect(screen.getByText("Before:")).toBeInTheDocument()
    expect(screen.getByText("Mar 2026 → open")).toBeInTheDocument()
  })

  it("corrected and ended read as such", () => {
    renderList({
      items: [entry({ change: "ended", prior: { validity: { from: { status: "unknown" }, to: { status: "open" } } } }), entry({ change: "corrected" })],
    })
    expect(screen.getByText(/^Ended by Synthetic Editor/)).toBeInTheDocument()
    expect(screen.getByText(/^Corrected by Synthetic Editor/)).toBeInTheDocument()
  })

  it("dimension change shows from → to and the reason", () => {
    render(
      <HistoryList
        history={{
          items: [entry({ change: "dimension_change", field_keys: ["verification"], prior: { verification: "unverified" }, note: "Org chart says otherwise" })],
          truncated: false,
          names: {},
        }}
        currentClaims={{ [REL]: { verification: "disputed" } as never }}
      />,
    )
    expect(screen.getByText("Verification: Unverified → Disputed")).toBeInTheDocument()
    expect(screen.getByText("Reason: Org chart says otherwise")).toBeInTheDocument()
  })

  it("value entries keep Unknown, Empty and None distinct", () => {
    const target = { kind: "property_value" as const, id: VALUE, property_key: "title" }
    renderList(
      {
        items: [
          entry({ target, change: "superseded", prior: { state: "value", value: "Programme lead" } }),
          entry({ target, change: "superseded", prior: { state: "empty" } }),
          entry({ target, change: "cleared", prior: { state: "none" } }),
        ],
      },
      [TITLE_DEF],
    )
    const [first, second, third] = screen.getAllByRole("listitem")
    expect(within(first).getByText("Programme lead")).toBeInTheDocument()
    expect(within(first).getByText("Title:")).toBeInTheDocument()
    expect(within(second).getByText("Empty")).toBeInTheDocument()
    expect(within(third).getByText("Not applicable")).toBeInTheDocument()
    expect(within(third).getByText(/^Cleared by/)).toBeInTheDocument()
  })

  it("context entries name the old context or a deleted entity", () => {
    renderList({
      items: [entry({ change: "corrected", prior: { context_node_id: EDU } }), entry({ change: "corrected", prior: { context_node_id: GONE } })],
      names: { [EDU]: "Education Ontology" },
    })
    expect(screen.getByText("in Education Ontology")).toBeInTheDocument()
    expect(screen.getByText("in a deleted entity")).toBeInTheDocument()
  })

  it("truncated, empty and text-only rendering", () => {
    const { container, unmount } = renderList({
      items: [entry({ target: { kind: "node", id: REL, property_key: null }, prior: { display_name: "<img src=x onerror=alert(1)>" } })],
      truncated: true,
    })
    expect(screen.getByText("Showing the latest 200 changes.")).toBeInTheDocument()
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument()
    expect(container.querySelector("img")).toBeNull()
    unmount()
    renderList({})
    expect(screen.getByText("No changes recorded yet.")).toBeInTheDocument()
  })
})
