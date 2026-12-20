import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Member, Workspace } from "@/api/types"
import { lastWorkspace, workspaceKeys } from "@/features/workspaces/api"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { MembersPage } from "./MembersPage"

const WS = "33333333-3333-4333-8333-333333333333"
const ADMIN_ID = "44444444-4444-4444-8444-444444444444"

const workspace: Workspace = { id: WS, name: "Synthetic Gamma", role: "admin", version: 1, team_group: "Unit8", can_delete: true }
const members: Member[] = [
  {
    user_id: ADMIN_ID,
    email: "demo.admin@example.test",
    display_name: "Demo Admin",
    role: "admin",
    added_at: "2026-12-01T10:00:00Z",
  },
]

function seededClient() {
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(workspaceKeys.detail(WS), workspace)
  queryClient.setQueryData(workspaceKeys.members(WS), members)
  return queryClient
}

describe("MembersPage", () => {
  it("requires a reason before submitting a new member", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => {
      if (request.method === "POST") {
        return jsonResponse(
          {
            user_id: "55555555-5555-4555-8555-555555555555",
            email: "demo.fde@example.test",
            display_name: "Demo FDE",
            role: "viewer",
            added_at: "2026-12-08T10:00:00Z",
          },
          201,
        )
      }
      return jsonResponse(members)
    })
    vi.stubGlobal("fetch", fetchMock)

    await renderWithProviders(<MembersPage workspaceId={WS} />, {
      queryClient: seededClient(),
      initialPath: `/w/${WS}/admin/members`,
    })

    await user.click(await screen.findByRole("button", { name: /add member/i }))
    const dialog = await screen.findByRole("dialog")

    await user.type(within(dialog).getByLabelText(/email/i), "demo.fde@example.test")
    await user.click(within(dialog).getByRole("button", { name: /add member/i }))

    const reason = within(dialog).getByLabelText(/reason/i)
    expect(await within(dialog).findByText(/reason is required/i)).toBeInTheDocument()
    expect(reason).toHaveAttribute("aria-invalid", "true")
    expect(fetchMock.mock.calls.filter(([req]) => req.method === "POST")).toHaveLength(0)

    await user.type(reason, "Joining the synthetic delivery team")
    await user.click(within(dialog).getByRole("button", { name: /add member/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([req]) => req.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([req]) => req.method === "POST")!
    expect(post.headers.get("X-Octopus-CSRF")).toBe("csrf-synthetic-token")
    expect(await post.clone().json()).toEqual({
      email: "demo.fde@example.test",
      role: "viewer",
      reason: "Joining the synthetic delivery team",
    })
  })

  it("hides the delete section from anyone but the creating administrator", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(members)))
    const queryClient = seededClient()
    queryClient.setQueryData(workspaceKeys.detail(WS), { ...workspace, can_delete: false })
    await renderWithProviders(<MembersPage workspaceId={WS} />, {
      queryClient,
      initialPath: `/w/${WS}/admin/members`,
    })
    expect(await screen.findByText("Demo Admin")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /delete workspace/i })).not.toBeInTheDocument()
  })

  it("deletes the workspace only after its exact name is typed, then leaves it", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    lastWorkspace.set(WS)
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "DELETE" ? jsonResponse(undefined, 204) : jsonResponse(members),
    )
    vi.stubGlobal("fetch", fetchMock)
    const queryClient = seededClient()
    queryClient.setQueryData(["workspaces"], [{ id: WS, name: workspace.name, role: "admin" }])
    const { router } = await renderWithProviders(<MembersPage workspaceId={WS} />, {
      queryClient,
      initialPath: `/w/${WS}/admin/members`,
    })

    await user.click(await screen.findByRole("button", { name: /delete workspace/i }))
    const dialog = await screen.findByRole("alertdialog")
    expect(within(dialog).getByText(/permanently deleted for all members/i)).toBeInTheDocument()
    const confirm = within(dialog).getByRole("button", { name: /delete workspace/i })
    expect(confirm).toBeDisabled()

    const input = within(dialog).getByLabelText(/to confirm/i)
    await user.type(input, "Synthetic")
    expect(confirm).toBeDisabled()
    await user.type(input, " Gamma")
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(router.state.location.pathname).toBe("/workspaces"))
    const [del] = fetchMock.mock.calls.find(([req]) => req.method === "DELETE")!
    expect(new URL(del.url).pathname).toBe(`/api/v1/workspaces/${WS}`)
    expect(del.headers.get("If-Match")).toBe('"1"')
    expect(del.headers.get("X-Octopus-CSRF")).toBe("csrf-synthetic-token")
    expect(await del.clone().json()).toEqual({ confirm_name: "Synthetic Gamma" })
    await waitFor(() => expect(queryClient.getQueryData(workspaceKeys.detail(WS))).toBeUndefined())
    expect(queryClient.getQueryData(["workspaces"])).toEqual([])
    expect(lastWorkspace.get()).toBeNull()
  })
})
