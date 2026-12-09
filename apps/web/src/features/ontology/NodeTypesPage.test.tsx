import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeType, Workspace } from "@/api/types"
import { entityKeys } from "@/features/entities/api"
import { workspaceKeys } from "@/features/workspaces/api"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { NodeTypesPage } from "./NodeTypesPage"

const WS = "33333333-3333-4333-8333-333333333333"

const nodeType: NodeType = {
  id: "66666666-6666-4666-8666-666666666666",
  key: "organisation",
  label: "Organisation",
  description: null,
  icon: null,
  icon_unrecognised: false,
  distribution_default: "standard",
  color: "#1343F0",
  archived_at: null,
  version: 3,
  properties: [
    {
      id: "77777777-7777-4777-8777-777777777777",
      key: "sector",
      label: "Sector",
      description: null,
      datatype: "single_select",
      required_for_complete: false,
      is_personal_data: false,
      distribution_default: "standard",
      default_value: null,
      options: [{ key: "energy", label: "Energy", order: 1, deprecated: false }],
      constraints: {},
      display_order: 1,
      version: 1,
    },
  ],
}

function workspace(role: Workspace["role"]): Workspace {
  return { id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role, version: 1 }
}

function seeded(role: Workspace["role"], types: NodeType[] = [nodeType]) {
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(workspaceKeys.detail(WS), workspace(role))
  queryClient.setQueryData(["w", WS, "node-types"], types)
  return queryClient
}

describe("NodeTypesPage", () => {
  it("admin can create a node type and sees derived key preview", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => {
      if (request.method === "POST") return jsonResponse({ ...nodeType, id: "88888888-8888-4888-8888-888888888888", key: "customer_account", label: "Customer Account", properties: [], version: 1 }, 201)
      return jsonResponse([nodeType])
    })
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /new node type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Customer  Account!")
    expect(within(dialog).getByLabelText(/^key/i)).toHaveValue("customer_account")
    await user.click(within(dialog).getByRole("button", { name: /create node type/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(post.headers.get("X-Octopus-CSRF")).toBe("csrf-synthetic-token")
    expect(await post.clone().json()).toMatchObject({ label: "Customer  Account!" })
  })

  it("refetches entities after an ontology edit so stale draft flags are dropped", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) =>
        request.method === "POST" ? jsonResponse({ ...nodeType, id: "88888888-8888-4888-8888-888888888888", key: "other", label: "Other", properties: [], version: 1 }, 201) : jsonResponse([nodeType]),
      ),
    )
    const queryClient = seeded("admin")
    queryClient.setQueryData(entityKeys.detail(WS, "99999999-9999-4999-8999-999999999999"), { id: "x" })
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient })

    await user.click(await screen.findByRole("button", { name: /new node type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Other")
    await user.click(within(dialog).getByRole("button", { name: /create node type/i }))

    await waitFor(() => expect(queryClient.getQueryState(entityKeys.detail(WS, "99999999-9999-4999-8999-999999999999"))?.isInvalidated).toBe(true))
  })

  it("editor sees node types read-only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([nodeType])))
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("editor") })

    expect(await screen.findByText("Organisation")).toBeInTheDocument()
    expect(screen.getByText(/1 propert/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /new node type/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
  })

  it("select property requires at least one option", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async () => jsonResponse([nodeType]))
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
    await user.click(await screen.findByRole("button", { name: /add property to organisation/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Tier")
    await user.click(within(dialog).getByRole("combobox", { name: /data type/i }))
    await user.click(await screen.findByRole("option", { name: "Single select" }))
    await user.click(within(dialog).getByRole("button", { name: /add property$/i }))

    expect(await within(dialog).findByText(/at least one option/i)).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(0)
  })

  it("version conflict shows reload prompt", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => {
      if (request.method === "PATCH")
        return jsonResponse({ type: "version_conflict", title: "Version conflict", status: 409, current_version: 4 }, 409)
      return jsonResponse([nodeType])
    })
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), " Group")
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))

    expect(await within(dialog).findByText(/changed while you were working/i)).toBeInTheDocument()
    expect(within(dialog).getByRole("button", { name: /reload latest/i })).toBeInTheDocument()
    const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
    expect(patch.headers.get("If-Match")).toBe('"3"')
    expect(within(dialog).getByLabelText(/^label/i)).toHaveValue("Organisation Group")
  })

  describe("page states", () => {
    const fresh = () => {
      setCsrfToken("csrf-synthetic-token")
      const qc = createTestQueryClient()
      qc.setQueryData(workspaceKeys.detail(WS), workspace("admin"))
      return qc
    }

    it("shows permission denied on 403", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403 }, 403)))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: fresh() })
      expect(await screen.findByRole("heading", { name: /can't view node types/i })).toBeInTheDocument()
    })

    it("shows an error with a working Retry on 500", async () => {
      const user = userEvent.setup()
      let fail = true
      const fetchMock = vi.fn(async () => (fail ? jsonResponse({ type: "internal_error", title: "Boom", status: 500 }, 500) : jsonResponse([nodeType])))
      vi.stubGlobal("fetch", fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: fresh() })
      const retry = await screen.findByRole("button", { name: /retry/i })
      const before = fetchMock.mock.calls.length
      fail = false
      await user.click(retry)
      expect(await screen.findByText("Organisation")).toBeInTheDocument()
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
    })

    it("shows a loading skeleton while fetching", async () => {
      vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: fresh() })
      expect(await screen.findByRole("status", { name: /loading node types/i })).toBeInTheDocument()
    })
  })

  describe("dialogs", () => {
    it("edit dialog keeps its title and has named, arrow-navigable color swatches", async () => {
      const user = userEvent.setup()
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([nodeType])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      const blue = within(dialog).getByRole("radio", { name: "Blue" })
      expect(blue).toBeChecked()
      blue.focus()
      await user.keyboard("{ArrowRight}")
      expect(within(dialog).getByRole("radio", { name: "Green" })).toBeChecked()
      expect(within(dialog).getByRole("radio", { name: "Green" })).toHaveFocus()
      await user.click(within(dialog).getByRole("button", { name: /cancel/i }))
      expect(screen.queryByRole("heading", { name: "New node type" })).not.toBeInTheDocument()
    })

    it("shows the personal-data reminder only while the toggle is on", async () => {
      const user = userEvent.setup()
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([nodeType])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
      await user.click(await screen.findByRole("button", { name: /add property to organisation/i }))
      const dialog = await screen.findByRole("dialog")
      const reminder = /Only enter information appropriate for every workspace member\./
      expect(within(dialog).queryByText(reminder)).not.toBeInTheDocument()
      await user.click(within(dialog).getByRole("checkbox", { name: /contains personal data/i }))
      expect(within(dialog).getByText(reminder)).toBeInTheDocument()
    })
  })
})
