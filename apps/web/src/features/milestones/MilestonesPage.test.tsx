import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Node, Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { MilestoneDetails } from "./MilestoneDetails"
import { MilestonesPage } from "./MilestonesPage"

const WS = "33333333-3333-4333-8333-333333333333"
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const PM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

const workspace = (role: Workspace["role"]): Workspace =>
  ({ id: WS, name: "Synthetic", data_flag: "synthetic", role, version: 1, team_group: "Unit8" })

const row = (over: Record<string, unknown>) => ({
  id: A, display_name: "Data access", milestone_status: "not_started", target_date: "2027-01-31",
  owner: null, confirmed_events: 0, planned_events: 0, next_date: null, open_dependencies: [],
  status_changed_at: "2026-12-01T09:00:00Z", status_changed_by: { id: "u1", display_name: "Demo Admin" },
  ...over,
})

function serve(role: Workspace["role"], handler?: (request: Request) => Response | Promise<Response> | undefined) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn(async (request: Request) => {
    const custom = handler?.(request)
    if (custom) return custom
    const path = new URL(request.url).pathname
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse(workspace(role))
    if (path.endsWith("/milestones")) {
      return jsonResponse({
        items: [
          row({ id: A, display_name: "Data access", target_date: "2027-01-31", milestone_status: "achieved" }),
          row({
            id: B, display_name: "Pilot live", target_date: "2027-03-31", milestone_status: "at_risk",
            owner: { id: PM, display_name: "Demo PM" }, confirmed_events: 1, planned_events: 2, next_date: "2027-02-10",
            open_dependencies: [{ id: A, display_name: "Model ready", milestone_status: "in_progress" }],
          }),
        ],
      })
    }
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("MilestonesPage", () => {
  it("lists milestones by target date with status, owner, progress, next date and open dependencies", async () => {
    serve("viewer")
    await renderWithProviders(<MilestonesPage workspaceId={WS} />, { queryClient: createTestQueryClient(), initialPath: `/w/${WS}/milestones` })
    const table = await screen.findByRole("table")
    const rows = within(table).getAllByRole("row").slice(1)
    expect(rows.map((r) => within(r).getAllByRole("cell")[0]!.textContent)).toEqual(["Data access", "Pilot live"])
    const pilot = rows[1]!
    expect(pilot).toHaveTextContent("At risk")
    expect(pilot).toHaveTextContent("31 Mar 2027")
    expect(pilot).toHaveTextContent("Demo PM")
    expect(pilot).toHaveTextContent("1 confirmed · 2 planned")
    expect(pilot).toHaveTextContent("10 Feb 2027")
    expect(pilot).toHaveTextContent("Model ready (in progress)")
    expect(pilot).toHaveTextContent("by Demo Admin")
    expect(within(pilot).getByRole("link", { name: "Pilot live" })).toHaveAttribute("href", `/w/${WS}/graph?focus=${B}`)

    await userEvent.selectOptions(screen.getByLabelText("Sort by"), "name")
    await userEvent.selectOptions(screen.getByLabelText("Sort by"), "target")
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent("Data access")
  })
})

describe("MilestoneDetails", () => {
  const node = (over: Partial<Node> = {}) => ({
    id: B, type: { id: "t", key: "milestone", label: "Milestone" }, display_name: "Pilot live", groups: [],
    is_draft: false, saved_as_draft: false, lifecycle: "active", version: 3, starts_on: "2027-03-31",
    milestone_status: "in_progress", milestone_status_changed_at: "2026-12-01T09:00:00Z",
    milestone_status_changed_by: { id: "u1", display_name: "Demo Admin" }, open_dependencies: [],
    claim: { claim_type: "fact", verification: "unverified", origin: "manual", lifecycle: "active" },
    properties: {}, missing_required: [], aliases: [], participants: [], missing_participants: [],
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    ...over,
  }) as unknown as Node

  it("an editor marks it achieved; an open dependency shows a warning and the change still saves", async () => {
    const patches: unknown[] = []
    serve("editor", (request) => {
      if (request.method !== "PATCH") return undefined
      return request.json().then((body: unknown) => {
        patches.push(body)
        return jsonResponse(node({ milestone_status: "achieved", version: 4, open_dependencies: [{ id: A, display_name: "Model ready", milestone_status: "in_progress" }] }))
      })
    })
    const first = await renderWithProviders(<MilestoneDetails workspaceId={WS} node={node()} />, { queryClient: createTestQueryClient() })
    await userEvent.click(await screen.findByRole("button", { name: "Change status" }))
    expect(screen.getByRole("menuitemradio", { name: "In progress" })).toHaveAttribute("aria-checked", "true")
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Achieved" }))
    await waitFor(() => expect(patches).toEqual([{ milestone_status: "achieved", mode: "active" }]))
    first.unmount()
    // The saved node (the PATCH response) lists the open dependency; the inspector shows it.
    await renderWithProviders(
      <MilestoneDetails workspaceId={WS} node={node({ milestone_status: "achieved", version: 4, open_dependencies: [{ id: A, display_name: "Model ready", milestone_status: "in_progress" }] })} />,
      { queryClient: createTestQueryClient() },
    )
    expect(await screen.findByRole("status")).toHaveTextContent("depends on Model ready, which is not achieved yet")
  })

  it("a viewer reads the status without a control", async () => {
    serve("viewer")
    await renderWithProviders(<MilestoneDetails workspaceId={WS} node={node()} />, { queryClient: createTestQueryClient() })
    expect(await screen.findByText("In progress")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Change status" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Change target date" })).toBeNull()
    expect(screen.getByText(/by Demo Admin/)).toBeInTheDocument()
  })
})
