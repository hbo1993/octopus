import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { ClientPage } from "./ClientPage"

const WS = "33333333-3333-4333-8333-333333333333"

const workspace = (role: Workspace["role"]): Workspace =>
  ({ id: WS, name: "Synthetic", data_flag: "synthetic", role, version: 1, team_group: "Unit8" })

const entry = (id: string, position: number, title: string, extra: object = {}) => ({
  id, position, title, body: `${title} text.`, claim_type: "observation", archived: false, version: 1,
  author: { id: "u1", display_name: "Demo Admin" }, created_at: "2026-12-10T09:00:00Z",
  updated_at: "2026-12-10T09:00:00Z", edited: false, ...extra,
})

const ENTRIES = [
  entry("e1", 0, "Engagement overview", { claim_type: "fact" }),
  entry("e2", 1, "Rules of engagement", { edited: true, updated_at: "2026-12-12T09:00:00Z", version: 2 }),
]

function serve(role: Workspace["role"], items: unknown[] = ENTRIES) {
  setCsrfToken("csrf-synthetic-token")
  const writes: { method: string; path: string; body: unknown }[] = []
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (request.method !== "GET") {
      writes.push({ method: request.method, path, body: await request.json() })
      return jsonResponse(entry("e3", 2, "Sponsor priorities"), 201)
    }
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse(workspace(role))
    if (path === `/api/v1/workspaces/${WS}/client-entries`) return jsonResponse(items)
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  }))
  return writes
}

const render = () => renderWithProviders(<ClientPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

describe("ClientPage", () => {
  it("lists entries in order with claim type, author and date", async () => {
    serve("viewer")
    await render()
    expect(await screen.findByRole("heading", { level: 1, name: /Client/ })).toBeInTheDocument()
    const items = screen.getAllByRole("listitem")
    expect(items.map((item) => within(item).getByRole("heading").textContent)).toEqual([
      "Engagement overview", "Rules of engagement",
    ])
    expect(within(items[0]!).getByText("Fact")).toBeInTheDocument()
    expect(within(items[0]!).getByText(/Demo Admin/)).toBeInTheDocument()
    expect(within(items[1]!).getByText("Observation")).toBeInTheDocument()
    expect(within(items[1]!).getByText(/edited/)).toBeInTheDocument()
  })

  it("viewers read only: no add, edit, move or remove", async () => {
    serve("viewer")
    await render()
    await screen.findByText("Engagement overview")
    expect(screen.queryByRole("button", { name: "New entry" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Edit / })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Move / })).not.toBeInTheDocument()
  })

  it("an editor adds, moves, edits and removes entries with their versions", async () => {
    const writes = serve("editor")
    await render()
    await userEvent.click(await screen.findByRole("button", { name: "New entry" }))
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Sponsor priorities")
    await userEvent.type(screen.getByRole("textbox", { name: "Text" }), "Cost first.")
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Claim type" }), "assumption")
    await userEvent.click(screen.getByRole("button", { name: "Add entry" }))
    await userEvent.click(screen.getByRole("button", { name: "Move Rules of engagement up" }))
    expect(screen.getByRole("button", { name: "Move Engagement overview up" })).toBeDisabled()
    await userEvent.click(screen.getByRole("button", { name: "Remove Engagement overview" }))
    await waitFor(() => expect(writes).toEqual([
      {
        method: "POST", path: `/api/v1/workspaces/${WS}/client-entries`,
        body: { title: "Sponsor priorities", body: "Cost first.", claim_type: "assumption" },
      },
      {
        method: "PATCH", path: `/api/v1/workspaces/${WS}/client-entries/e2`,
        body: { position: 0, expected_version: 2 },
      },
      {
        method: "POST", path: `/api/v1/workspaces/${WS}/client-entries/e1/archive`,
        body: { expected_version: 1 },
      },
    ]))

    await userEvent.click(screen.getByRole("button", { name: "Edit Rules of engagement" }))
    const text = screen.getByRole("textbox", { name: "Text" })
    await userEvent.clear(text)
    await userEvent.type(text, "Weekly status on Tuesdays.")
    await userEvent.click(screen.getByRole("button", { name: "Save entry" }))
    await waitFor(() => expect(writes.at(-1)).toEqual({
      method: "PATCH", path: `/api/v1/workspaces/${WS}/client-entries/e2`,
      body: {
        title: "Rules of engagement", body: "Weekly status on Tuesdays.", claim_type: "observation",
        expected_version: 2,
      },
    }))
  })

  it("an empty list invites editors to add the first entry", async () => {
    serve("editor", [])
    await render()
    expect(await screen.findByText("No client entries yet")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "New entry" })).toBeInTheDocument()
  })
})
