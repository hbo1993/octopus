import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { NotesSection } from "./NotesSection"

const WS = "33333333-3333-4333-8333-333333333333"
const NODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const POLICY = "Write anything useful, including personal information, but nothing harmful or disrespectful."

const workspace = (role: Workspace["role"]): Workspace =>
  ({ id: WS, name: "Synthetic", role, version: 1, team_group: "Unit8", can_delete: false })

const note = {
  id: "n1", node_id: NODE, body: "Prefers a short written brief.", claim_type: "observation", personal: true,
  author: { id: "u1", display_name: "Demo Admin" }, created_at: "2026-12-10T09:00:00Z",
  updated_at: "2026-12-10T09:00:00Z", edited: false, version: 1,
}

function serve(role: Workspace["role"], enabled = true) {
  setCsrfToken("csrf-synthetic-token")
  const writes: { method: string; path: string; body: unknown }[] = []
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (request.method !== "GET") {
      writes.push({ method: request.method, path, body: await request.json() })
      return jsonResponse({ ...note, id: "n2", body: "Coaches youth football.", claim_type: "fact", personal: false }, 201)
    }
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse(workspace(role))
    if (path.endsWith(`/nodes/${NODE}/notes`)) return jsonResponse({ enabled, policy: POLICY, items: enabled ? [note] : [] })
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  }))
  return writes
}

describe("NotesSection", () => {
  it("lists notes with author, date, claim type and the personal marker; an editor adds one", async () => {
    const writes = serve("editor")
    await renderWithProviders(<NotesSection workspaceId={WS} nodeId={NODE} />, { queryClient: createTestQueryClient() })
    expect(await screen.findByText("Prefers a short written brief.")).toBeInTheDocument()
    expect(screen.getByText(/Demo Admin/)).toBeInTheDocument()
    const item = screen.getByRole("listitem")
    expect(within(item).getByText("Observation")).toBeInTheDocument()
    expect(within(item).getByText("Personal")).toBeInTheDocument()
    expect(screen.queryByRole("textbox", { name: "Note" })).not.toBeInTheDocument()  // the form opens on demand
    await userEvent.click(screen.getByRole("button", { name: "Note" }))
    expect(screen.getByText(POLICY)).toBeInTheDocument()  // the one-line policy on the form

    await userEvent.type(screen.getByRole("textbox", { name: "Note" }), "Coaches youth football.")
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Claim type" }), "fact")
    await userEvent.click(screen.getByRole("button", { name: "Add note" }))
    await waitFor(() =>
      expect(writes).toEqual([{
        method: "POST", path: `/api/v1/workspaces/${WS}/nodes/${NODE}/notes`,
        body: { body: "Coaches youth football.", claim_type: "fact", personal: false },
      }]),
    )
  })

  it("an editor edits a note with its version", async () => {
    const writes = serve("editor")
    await renderWithProviders(<NotesSection workspaceId={WS} nodeId={NODE} />, { queryClient: createTestQueryClient() })
    await userEvent.click(await screen.findByRole("button", { name: /Edit note/ }))
    const box = screen.getAllByRole("textbox", { name: "Note" })[0]!
    await userEvent.clear(box)
    await userEvent.type(box, "Prefers a call first.")
    await userEvent.click(screen.getByRole("button", { name: "Save note" }))
    await waitFor(() => expect(writes).toEqual([{
      method: "PATCH", path: `/api/v1/workspaces/${WS}/notes/n1`,
      body: { body: "Prefers a call first.", claim_type: "observation", personal: true, expected_version: 1 },
    }]))
  })

  it("a viewer reads notes but has no form or edit button", async () => {
    serve("viewer")
    await renderWithProviders(<NotesSection workspaceId={WS} nodeId={NODE} />, { queryClient: createTestQueryClient() })
    expect(await screen.findByText("Prefers a short written brief.")).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add note" })).not.toBeInTheDocument())
    expect(screen.queryByRole("button", { name: /Edit note/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Remove note/ })).not.toBeInTheDocument()
  })

  it("shows nothing when the type has notes off", async () => {
    serve("editor", false)
    const { container } = await renderWithProviders(<NotesSection workspaceId={WS} nodeId={NODE} />, { queryClient: createTestQueryClient() })
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled())
    expect(container).not.toHaveTextContent("Notes")
  })
})
