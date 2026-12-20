import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { SelfNodeDialog } from "./SelfNodeDialog"

const WS = "33333333-3333-4333-8333-333333333333"
const ABDALLAH = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const MINE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const PERSON_T = {
  id: "66666666-6666-4666-8666-666666666661", key: "person", label: "Person", color: null, description: null, icon: null,
  icon_unrecognised: false, is_association: false, is_context_capable: false, has_power_interest: true, is_event: false, is_milestone: false, has_notes: false,
  archived_at: null, version: 1, properties: [], participants: [],
}
const workspace = (role: Workspace["role"]): Workspace =>
  ({ id: WS, name: "Synthetic", role, version: 1, team_group: "Unit8", can_delete: false, self_node: null })

function setup(role: Workspace["role"], { people = true }: { people?: boolean } = {}) {
  setCsrfToken("csrf-synthetic-token")
  const writes: { method: string; path: string; body: unknown }[] = []
  const fetchMock = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (request.method !== "GET") {
      const body: unknown = await request.json()
      writes.push({ method: request.method, path, body })
      if (path.endsWith("/me/node")) return jsonResponse({ ...workspace(role), self_node: { id: (body as { node_id: string }).node_id, display_name: "x" } })
      if (path.endsWith("/nodes")) return jsonResponse({ id: MINE, display_name: "Demo Me", version: 1 }, 201)
    }
    if (path === "/api/v1/me") return jsonResponse({ id: "u1", email: "me@example.test", display_name: "Demo Me", can_create_workspaces: false, csrf_token: "t" })
    if (path.endsWith("/node-types")) return jsonResponse([PERSON_T])
    if (path.endsWith("/nodes")) {
      if (!people) return jsonResponse({ items: [], next_cursor: null })
      return jsonResponse({ items: [{ id: ABDALLAH, display_name: "Abdallah", type: { id: PERSON_T.id, key: "person", label: "Person" } }], next_cursor: null })
    }
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return writes
}

const render = (role: Workspace["role"]) =>
  renderWithProviders(<SelfNodeDialog workspace={workspace(role)} />, { queryClient: createTestQueryClient(), initialPath: `/w/${WS}/graph` })

afterEach(() => window.sessionStorage.clear())

describe("SelfNodeDialog", () => {
  it("waits while the workspace has nobody to pick (a new workspace)", async () => {
    setup("editor", { people: false })
    await render("editor")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("a viewer picks an existing person; no create option", async () => {
    const writes = setup("viewer")
    await render("viewer")
    expect(await screen.findByRole("dialog", { name: "Who are you in this workspace?" })).toBeInTheDocument()
    expect(screen.queryByRole("group", { name: "Or create your own" })).toBeNull()
    await userEvent.type(screen.getByLabelText("Find yourself"), "Abd")
    await userEvent.click(await screen.findByRole("button", { name: "This is me: Abdallah" }))
    await waitFor(() => expect(writes).toEqual([{ method: "PUT", path: `/api/v1/workspaces/${WS}/me/node`, body: { node_id: ABDALLAH } }]))
  })

  it("an editor creates their own node in the team group, then picks it", async () => {
    const writes = setup("editor")
    await render("editor")
    await screen.findByRole("group", { name: "Or create your own" })
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Demo Me"))
    expect(screen.getByText("Added to the Unit8 group.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Create and pick me" }))
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes[0]).toMatchObject({ method: "POST", body: { node_type_key: "person", display_name: "Demo Me", groups: ["Unit8"], mode: "active" } })
    expect(writes[1]).toEqual({ method: "PUT", path: `/api/v1/workspaces/${WS}/me/node`, body: { node_id: MINE } })
  })

  it("Later closes it for this session without writing", async () => {
    const writes = setup("editor")
    const first = await render("editor")
    await userEvent.click(await screen.findByRole("button", { name: "Later" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    first.unmount()
    await render("editor")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(writes).toEqual([])
  })
})
