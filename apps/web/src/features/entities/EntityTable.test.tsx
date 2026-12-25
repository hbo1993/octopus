import { screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import type { NodeSummary, NodeType } from "@/api/types"
import { jsonResponse, renderWithProviders } from "@/test/utils"

import { EntityTable } from "./EntityTable"
import { CLAIM } from "@/test/claims"

const WS = "33333333-3333-4333-8333-333333333333"
const project: NodeType = {
  id: "66666666-6666-4666-8666-666666666666",
  key: "project",
  label: "Project",
  description: null,
  icon: null,
  icon_unrecognised: false,
  is_association: false,
  is_context_capable: false,
  has_power_interest: false, is_event: false, is_milestone: false, is_person: false, has_notes: false, can_have_events: true, can_have_milestones: true,
  color: null,
  archived_at: null,
  version: 1,
  participants: [],
  properties: [
    {
      id: "77777777-7777-4777-8777-777777777777",
      key: "budget_available_until",
      label: "Budget available until",
      description: null,
      datatype: "date",
      required_for_complete: false,
      is_personal_data: false,
      default_value: null,
      is_temporal: false,
      options: [],
      constraints: {},
      display_order: 1,
      version: 1,
    },
  ],
}
const row: NodeSummary = {
  id: "00000001-0000-4000-8000-000000000000",
  type: { id: project.id, key: "project", label: "Project" },
  display_name: "Synthetic Project",
  is_important: false,
  claim: CLAIM,
  is_draft: false,
  saved_as_draft: false,
  lifecycle: "active",
  version: 1,
  updated_at: "2026-01-02T00:00:00Z",
  properties: {},
}

function stubTypes(respond: () => Promise<Response>) {
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    if (new URL(request.url).pathname.endsWith("/node-types")) return respond()
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("EntityTable", () => {
  it("adds one column per property of the selected type", async () => {
    stubTypes(async () => jsonResponse([project]))
    await renderWithProviders(<EntityTable workspaceId={WS} typeKey="project" rows={[row]} />)
    const table = await screen.findByRole("table", { name: "Entities of type Project" })
    expect(within(table).getByRole("columnheader", { name: "Budget available until" })).toBeInTheDocument()
  })

  it("says the type's columns are loading instead of silently hiding them", async () => {
    stubTypes(() => new Promise<Response>(() => {}))
    await renderWithProviders(<EntityTable workspaceId={WS} typeKey="project" rows={[row]} />)
    expect(screen.getByRole("status")).toHaveTextContent("Loading this type's columns…")
    // The rows stay readable with the shared columns.
    expect(screen.getByRole("link", { name: "Synthetic Project" })).toBeInTheDocument()
  })

  it("shows an error with a retry when the types cannot be loaded", async () => {
    let fail = true
    const fetchMock = stubTypes(async () =>
      fail ? jsonResponse({ type: "internal_error", title: "Internal error", status: 500 }, 500) : jsonResponse([project]),
    )
    await renderWithProviders(<EntityTable workspaceId={WS} typeKey="project" rows={[row]} />)
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("Couldn't load this type's columns.")
    expect(screen.getByRole("link", { name: "Synthetic Project" })).toBeInTheDocument()

    fail = false
    await userEvent.setup().click(within(alert).getByRole("button", { name: "Try again" }))
    expect(await screen.findByRole("columnheader", { name: "Budget available until" })).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([r]) => new URL(r.url).pathname.endsWith("/node-types")).length).toBe(2)
  })

  it("shows no column state without a selected type", async () => {
    stubTypes(() => new Promise<Response>(() => {}))
    await renderWithProviders(<EntityTable workspaceId={WS} typeKey={null} rows={[row]} />)
    expect(screen.getByRole("table", { name: "Entities" })).toBeInTheDocument()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
    expect(screen.getByRole("columnheader", { name: "Type" })).toBeInTheDocument()
  })

  it("keeps Status to draft, incomplete and archived: no origin mark", async () => {
    stubTypes(async () => jsonResponse([project]))
    const fromAi: NodeSummary = { ...row, is_draft: true, claim: { ...CLAIM, origin: "ai_extracted" } }
    await renderWithProviders(<EntityTable workspaceId={WS} typeKey={null} rows={[fromAi]} />)
    const table = screen.getByRole("table", { name: "Entities" })
    expect(within(table).getByText("Incomplete")).toBeInTheDocument()
    expect(within(table).queryByRole("img", { name: /origin/i })).not.toBeInTheDocument()
    expect(within(table).queryByText(/AI|imported file/)).not.toBeInTheDocument()
  })
})
