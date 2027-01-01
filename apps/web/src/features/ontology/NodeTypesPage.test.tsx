import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeType, PropertyDef, RelationshipType, Workspace } from "@/api/types"
import { entityKeys } from "@/features/entities/api"
import type { GroupCategory } from "@/features/groups/api"
import { workspaceKeys } from "@/features/workspaces/api"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { DATATYPES } from "./datatypes"
import { NodeTypesPage } from "./NodeTypesPage"

const WS = "33333333-3333-4333-8333-333333333333"

const nodeType: NodeType = {
  id: "66666666-6666-4666-8666-666666666666",
  key: "organisation",
  label: "Organisation",
  description: null,
  icon: null,
  icon_unrecognised: false,
  is_association: false,
  is_context_capable: false,
  has_power_interest: false, is_event: false, is_milestone: false, is_person: false, has_notes: false, can_have_events: true, can_have_milestones: true,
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
      default_value: null,
      is_temporal: false,
      options: [{ key: "energy", label: "Energy", order: 1, deprecated: false }],
      constraints: {},
      display_order: 1,
      version: 1,
    },
  ],
  participants: [],
}

const COMPANY_ID = "55555555-5555-4555-8555-555555555551"
const categories: GroupCategory[] = [
  { id: COMPANY_ID, built_in: null, name: "Company", node_type_ids: [], version: 2,
    values: [{ id: "55555555-5555-4555-8555-555555555552", key: null, name: "Unit8", orientation: "vertical", version: 1 }] },
  { id: null, built_in: "power_interest", name: "Power & interest", node_type_ids: [], version: 0, values: [] },
]

/** Stub fetch; GET group-categories is answered with the fixture so the dialog's Groups list stays stable. */
function stubFetch(mock: (request: Request) => Promise<Response>) {
  vi.stubGlobal("fetch", async (request: Request) =>
    request.method === "GET" && request.url.includes("/group-categories") ? jsonResponse(categories) : mock(request))
}

function workspace(role: Workspace["role"]): Workspace {
  return { id: WS, name: "Synthetic Gamma", role, version: 1, team_group: "Unit8", can_delete: false }
}

function seeded(role: Workspace["role"], types: NodeType[] = [nodeType]) {
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(workspaceKeys.detail(WS), workspace(role))
  queryClient.setQueryData(["w", WS, "node-types"], types)
  queryClient.setQueryData(["w", WS, "group-categories"], categories)
  return queryClient
}

describe("NodeTypesPage", () => {
  it("admin can create a node type without entering a key", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => {
      if (request.method === "POST") return jsonResponse({ ...nodeType, id: "88888888-8888-4888-8888-888888888888", key: "customer_account", label: "Customer Account", properties: [], version: 1 }, 201)
      return jsonResponse([nodeType])
    })
    stubFetch(fetchMock)
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /new node type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Customer  Account!")
    expect(within(dialog).queryByLabelText(/^key/i)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: /create node type/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(post.headers.get("X-Octopus-CSRF")).toBe("csrf-synthetic-token")
    expect(await post.clone().json()).toMatchObject({ label: "Customer  Account!" })
  })

  it("lists the groups that apply to a type with its properties", async () => {
    const user = userEvent.setup()
    stubFetch(async () => jsonResponse([nodeType]))
    const queryClient = seeded("viewer", [{ ...nodeType, has_power_interest: true }])
    queryClient.setQueryData(["w", WS, "group-categories"], [
      { ...categories[0], node_type_ids: [nodeType.id] },
      { ...categories[1], node_type_ids: [nodeType.id] },
    ])
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient })

    expect(await screen.findByText(/1 property · 2 groups/)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: `Show properties of ${nodeType.label}` }))
    const groups = within(screen.getByRole("list", { name: `Groups of ${nodeType.label}` }))
    expect(groups.getByText("Company")).toBeInTheDocument()
    expect(groups.getByText("Power & interest")).toBeInTheDocument()
  })

  it("refetches entities after an ontology edit so stale draft flags are dropped", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    stubFetch(vi.fn(async (request: Request) =>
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

  it.each(["viewer", "editor"] as const)("viewer and editor see no ontology edit affordances (%s)", async (role) => {
    const user = userEvent.setup()
    stubFetch(vi.fn(async () => jsonResponse([{ ...nodeType, icon: "user" }])))
    await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded(role) })

    expect(await screen.findByText("Organisation")).toBeInTheDocument()
    expect(screen.getByText(/1 propert/i)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /show properties of organisation/i }))
    expect(screen.queryByRole("button", { name: /new node type/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /add property/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /delete property/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /move .* (up|down)/i })).not.toBeInTheDocument()
  })

  it("select property requires at least one option", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async () => jsonResponse([nodeType]))
    stubFetch(fetchMock)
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
    stubFetch(fetchMock)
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
      stubFetch(vi.fn(async () => jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403 }, 403)))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: fresh() })
      expect(await screen.findByRole("heading", { name: /can't view node types/i })).toBeInTheDocument()
    })

    it("shows an error with a working Retry on 500", async () => {
      const user = userEvent.setup()
      let fail = true
      const fetchMock = vi.fn(async () => (fail ? jsonResponse({ type: "internal_error", title: "Boom", status: 500 }, 500) : jsonResponse([nodeType])))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: fresh() })
      const retry = await screen.findByRole("button", { name: /retry/i })
      const before = fetchMock.mock.calls.length
      fail = false
      await user.click(retry)
      expect(await screen.findByText("Organisation")).toBeInTheDocument()
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
    })

    it("shows a loading skeleton while fetching", async () => {
      stubFetch(vi.fn(() => new Promise<Response>(() => {})))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: fresh() })
      expect(await screen.findByRole("status", { name: /loading node types/i })).toBeInTheDocument()
    })
  })

  describe("dialogs", () => {
    it("edit dialog keeps its title and has named, arrow-navigable color swatches", async () => {
      const user = userEvent.setup()
      stubFetch(vi.fn(async () => jsonResponse([nodeType])))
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

    it("locks an event type's notes, context and association, and keeps its channels on the type", async () => {
      const user = userEvent.setup()
      const eventType: NodeType = {
        ...nodeType, id: "66666666-6666-4666-8666-666666666667", key: "event", label: "Event", icon: "calendar",
        is_event: true, has_notes: true, is_context_capable: true, color: "none", properties: [],
      }
      const channels = [{ id: "57575757-5757-4575-8575-575757575751", name: "Meeting", icon_key: "users", position: 0, archived: false, version: 1 }]
      stubFetch(vi.fn(async (request: Request) => jsonResponse(request.url.includes("event-channels") ? channels : [eventType])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [eventType]) })

      await user.click(await screen.findByRole("button", { name: "Show properties of Event" }))
      const section = await screen.findByRole("region", { name: "Event channels" })
      expect(within(section).getByRole("listitem", { name: "Meeting" })).toBeInTheDocument()

      await user.click(screen.getByRole("button", { name: "Edit Event" }))
      const dialog = await screen.findByRole("dialog")
      for (const name of ["Context-capable", "Association", "Notes"]) {
        const box = within(dialog).getByRole("checkbox", { name })
        expect(box).toBeChecked()
        expect(box).toBeDisabled()
      }
      expect(within(dialog).getByText(/shows its channel’s icon/)).toBeInTheDocument()
    })

    it("lists the built-in Person first and locks its power / interest, Company and notes", async () => {
      const user = userEvent.setup()
      const personType: NodeType = {
        ...nodeType, id: "66666666-6666-4666-8666-666666666668", key: "person", label: "Person", icon: "user",
        is_person: true, has_power_interest: true, has_notes: true, properties: [],
      }
      const companyBuiltIn = { ...categories[0], built_in: "company" as const, node_type_ids: [personType.id] }
      vi.stubGlobal("fetch", async (request: Request) => jsonResponse(
        request.url.includes("/group-categories") ? [companyBuiltIn, categories[1]] : [personType, nodeType]))
      const queryClient = seeded("admin", [personType, nodeType])
      queryClient.setQueryData(["w", WS, "group-categories"], [companyBuiltIn, categories[1]])
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient })

      await user.click(await screen.findByRole("button", { name: "Edit Person" }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).getByText(/Built-in person type/)).toBeInTheDocument()
      for (const name of ["Notes", "Power & interest", "Company"]) {
        const box = within(dialog).getByRole("checkbox", { name })
        expect(box).toBeChecked()
        expect(box).toBeDisabled()
      }
      expect(within(dialog).getByRole("checkbox", { name: "Events" })).toBeEnabled()
    })

    it("omits the personal-data checkbox", async () => {
      const user = userEvent.setup()
      stubFetch(vi.fn(async () => jsonResponse([nodeType])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
      await user.click(await screen.findByRole("button", { name: /add property to organisation/i }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).queryByRole("checkbox", { name: /contains personal data/i })).not.toBeInTheDocument()
    })
  })
  describe("M1.2 ontology core", () => {
    const patchBodies = (fetchMock: ReturnType<typeof vi.fn>) =>
      Promise.all(
        fetchMock.mock.calls
          .map(([r]) => r as Request)
          .filter((r) => r.method === "PATCH" || r.method === "POST")
          .map((r) => r.clone().json() as Promise<Record<string, unknown>>),
      )

    function mutatingFetch(saved: unknown = nodeType) {
      return vi.fn(async (request: Request) => {
        if (request.method === "PATCH" || request.method === "POST") return jsonResponse(saved, request.method === "POST" ? 201 : 200)
        return jsonResponse([nodeType])
      })
    }

    async function openAddProperty(user: ReturnType<typeof userEvent.setup>, datatypeLabel: string) {
      await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
      await user.click(await screen.findByRole("button", { name: /add property to organisation/i }))
      const dialog = await screen.findByRole("dialog")
      await user.type(within(dialog).getByLabelText(/^label/i), "Synthetic field")
      await user.click(within(dialog).getByRole("combobox", { name: /data type/i }))
      await user.click(await screen.findByRole("option", { name: datatypeLabel }))
      return dialog
    }

    it("sets the appearance (shape, size, custom colour) and resets it to the defaults", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch({ ...nodeType, version: 4 })
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).getByRole("radio", { name: "Circle" })).toBeChecked()
      await user.click(within(dialog).getByRole("radio", { name: "Hexagon" }))
      await user.click(within(dialog).getByRole("radio", { name: "Large" }))
      await user.type(within(dialog).getByLabelText("Custom color (HEX)"), "#7c3aed")
      expect(within(dialog).getByRole("figure", { name: /preview of organisation/i })).toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({
        color: "#7c3aed",
        appearance: { shape: "hexagon", size: "large", fill: "solid", border: "none", show_label: true, show_secondary_label: true },
      })
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    })

    it("Reset restores the default look and sends null", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const shaped: NodeType = { ...nodeType, appearance: { shape: "diamond", size: "small", border: "dashed", fill: "tinted", show_label: false, show_secondary_label: true } }
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...nodeType, version: 5 }) : jsonResponse([shaped]))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [shaped]) })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).getByRole("radio", { name: "Diamond" })).toBeChecked()
      await user.click(within(dialog).getByRole("button", { name: /reset shape, size and style/i }))
      expect(within(dialog).getByRole("radio", { name: "Circle" })).toBeChecked()
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ appearance: null })
    })

    it("offers all thirteen datatypes", async () => {
      const user = userEvent.setup()
      stubFetch(vi.fn(async () => jsonResponse([nodeType])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
      await user.click(await screen.findByRole("button", { name: /add property to organisation/i }))
      const dialog = await screen.findByRole("dialog")
      await user.click(within(dialog).getByRole("combobox", { name: /data type/i }))
      const options = await screen.findAllByRole("option")
      expect(DATATYPES).toHaveLength(13)
      expect(options.map((o) => o.textContent)).toEqual(DATATYPES.map((d) => d.label))
      for (const label of ["Money", "Date range", "Workspace user", "Text list"]) expect(screen.getByRole("option", { name: label })).toBeInTheDocument()
    })

    it("picks an icon by keyboard", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch({ ...nodeType, icon: "user", version: 4 })
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      let dialog = await screen.findByRole("dialog")
      await user.click(within(dialog).getByRole("button", { name: /icon: no icon/i }))
      const search = within(dialog).getByRole("combobox", { name: /search icons/i })
      expect(search).toHaveFocus()
      await user.keyboard("user")
      const listbox = within(dialog).getByRole("listbox", { name: /icons/i })
      // "user" matches User, Role (user-cog) and Users, in the curated order.
      expect(within(listbox).getAllByRole("option").map((o) => o.textContent)).toEqual(["User", "Role", "Users"])
      const user1 = within(listbox).getByRole("option", { name: "User" }).id
      const role = within(listbox).getByRole("option", { name: "Role" }).id
      const users = within(listbox).getByRole("option", { name: "Users" }).id
      await user.keyboard("{ArrowDown}{ArrowDown}")
      expect(search).toHaveAttribute("aria-activedescendant", role)
      await user.keyboard("{Home}")
      expect(search).toHaveAttribute("aria-activedescendant", user1)
      await user.keyboard("{End}")
      expect(search).toHaveAttribute("aria-activedescendant", users)
      // Left/Right belong to the caret while there is search text.
      await user.keyboard("{ArrowLeft}")
      expect(search).toHaveAttribute("aria-activedescendant", users)
      await user.keyboard("{ArrowUp}")
      expect(search).toHaveAttribute("aria-activedescendant", role)
      await user.keyboard("{ArrowUp}")
      expect(search).toHaveAttribute("aria-activedescendant", user1)
      await user.keyboard("{Enter}")
      expect(within(dialog).getByRole("button", { name: /icon: user/i })).toHaveFocus()
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ icon: "user" })
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

      // "No icon" clears the icon.
      fetchMock.mockClear()
      await user.click(screen.getByRole("button", { name: /edit organisation/i }))
      dialog = await screen.findByRole("dialog")
      await user.click(within(dialog).getByRole("button", { name: /icon: no icon/i }))
      await user.click(within(dialog).getByRole("option", { name: "User" }))
      await user.click(within(dialog).getByRole("button", { name: /icon: user/i }))
      await user.click(within(dialog).getByRole("option", { name: "No icon" }))
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const body = (await patchBodies(fetchMock))[0]
      // Unchanged from the stored null: not sent at all, so re-saving never touches the icon.
      expect(body).not.toHaveProperty("icon")
    })

    it("sends icon null when a stored icon is removed, and flags unsupported stored icons", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const withIcon = { ...nodeType, icon: "briefcase" as const }
      const unsupported = { ...nodeType, id: "12121212-1212-4212-8212-121212121212", key: "legacy", label: "Legacy", icon: null, icon_unrecognised: true }
      const fetchMock = vi.fn(async (request: Request) => (request.method === "PATCH" ? jsonResponse(withIcon) : jsonResponse([withIcon, unsupported])))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [withIcon, unsupported]) })

      await user.click(await screen.findByRole("button", { name: /edit legacy/i }))
      let dialog = await screen.findByRole("dialog")
      expect(within(dialog).getByText("Stored icon is not supported; choose one")).toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: /cancel/i }))

      await user.click(screen.getByRole("button", { name: /edit organisation/i }))
      dialog = await screen.findByRole("dialog")
      expect(within(dialog).queryByText(/stored icon is not supported/i)).not.toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: /icon: briefcase/i }))
      await user.click(within(dialog).getByRole("option", { name: "No icon" }))
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ icon: null })
    })

    it("shows the type icon in the node types list", async () => {
      stubFetch(vi.fn(async () => jsonResponse([{ ...nodeType, icon: "building-2" }])))
      const { container } = await renderWithProviders(<NodeTypesPage workspaceId={WS} />, {
        queryClient: seeded("admin", [{ ...nodeType, icon: "building-2" }]),
      })
      expect(await screen.findByText("Organisation")).toBeInTheDocument()
      const list = screen.getByRole("list", { name: "Node types" })
      expect(list.querySelector('svg[data-icon="building-2"]')).not.toBeNull()
      expect(container.querySelector('svg[data-icon="building-2"]')).toHaveAttribute("aria-hidden", "true")
    })

    it("edits money currencies allowlist", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch()
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openAddProperty(user, "Money")

      expect(within(dialog).getByText(/any currency/i)).toBeInTheDocument()
      const select = within(dialog).getByRole("combobox", { name: /add currency/i })
      await user.selectOptions(select, "EUR")
      await user.click(within(dialog).getByRole("button", { name: /^add$/i }))
      await user.selectOptions(select, "CHF")
      await user.click(within(dialog).getByRole("button", { name: /^add$/i }))
      await user.selectOptions(select, "USD")
      await user.click(within(dialog).getByRole("button", { name: /^add$/i }))
      await user.click(within(dialog).getByRole("button", { name: "Remove USD" }))
      expect(within(dialog).queryByRole("button", { name: "Remove USD" })).not.toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))

      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const body = (await patchBodies(fetchMock))[0]
      expect(body).toMatchObject({ datatype: "money", constraints: { currencies: ["CHF", "EUR"] } })
    })

    it("rejects min greater than max inline", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch()
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openAddProperty(user, "Number")

      await user.type(within(dialog).getByLabelText(/^minimum/i), "10")
      await user.type(within(dialog).getByLabelText(/^maximum/i), "2")
      expect(within(dialog).getByText(/minimum must not be greater than the maximum/i)).toBeInTheDocument()
      expect(within(dialog).getByLabelText(/^minimum/i)).toHaveAttribute("aria-invalid", "true")
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(0)

      await user.clear(within(dialog).getByLabelText(/^maximum/i))
      await user.type(within(dialog).getByLabelText(/^maximum/i), "100.50")
      await user.type(within(dialog).getByLabelText(/^step/i), "0.5")
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ constraints: { min: "10", max: "100.5", step: "0.5" } })
    })

    it("default value uses the property field widget", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch()
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openAddProperty(user, "Number")

      // The same widget as the entity form: a labelled control plus the value-state menu.
      const field = within(dialog).getByRole("group", { name: /default value/i })
      expect(within(field).getByRole("button", { name: /value state of default value/i })).toBeInTheDocument()
      expect(within(field).getByText(/no default/i)).toBeInTheDocument()
      await user.type(within(dialog).getByLabelText(/^maximum/i), "5")
      await user.type(within(field).getByLabelText(/^default value/i), "7")
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      expect(await within(field).findByText(/at most 5/i)).toBeInTheDocument()
      expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(0)

      await user.clear(within(field).getByLabelText(/^default value/i))
      await user.type(within(field).getByLabelText(/^default value/i), "4")
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ default_value: { state: "value", value: "4" }, constraints: { max: "5" } })
    })

    it("money defaults use the amount and currency widget", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch()
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openAddProperty(user, "Money")
      const field = within(dialog).getByRole("group", { name: /default value/i })
      await user.type(within(field).getByLabelText(/^default value/i), "1000")
      await user.selectOptions(within(field).getByRole("combobox", { name: /currency of default value/i }), "CHF")
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ datatype: "money", default_value: { state: "value", value: { amount: "1000", currency: "CHF" } } })
    })

    it("limits workspace user defaults to empty or not applicable", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = mutatingFetch()
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openAddProperty(user, "Workspace user")
      const group = within(dialog).getByRole("radiogroup", { name: /default value/i })
      expect(within(group).getAllByRole("radio").map((r) => r.getAttribute("value"))).toEqual(["unset", "empty", "none"])
      await user.click(within(group).getByRole("radio", { name: /not applicable/i }))
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      expect((await patchBodies(fetchMock))[0]).toMatchObject({ datatype: "user_ref", default_value: { state: "none" } })
    })

    it("shows server constraint errors on the field and only sends changed constraints", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const prop: PropertyDef = {
        ...nodeType.properties[0],
        id: "13131313-1313-4313-8313-131313131313",
        key: "notes",
        label: "Notes",
        datatype: "short_text",
        options: [],
        constraints: { max_length: 200 },
      }
      const withProp = { ...nodeType, properties: [prop] }
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH"
          ? jsonResponse(
              {
                type: "validation_failed",
                title: "Validation failed",
                status: 422,
                detail: "Constraints on an existing property can only be loosened",
                code: "invalid_constraint",
                errors: [{ loc: ["body", "constraints"], code: "invalid_constraint", msg: "Constraint is not valid." }],
              },
              422,
            )
          : jsonResponse([withProp]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [withProp]) })
      await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
      await user.click(await screen.findByRole("button", { name: /edit property notes/i }))
      const dialog = await screen.findByRole("dialog")
      const maxLength = within(dialog).getByLabelText(/^maximum length/i)
      expect(maxLength).toHaveValue("200")
      await user.clear(maxLength)
      await user.type(maxLength, "100")
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(maxLength).toHaveAttribute("aria-invalid", "true"))
      // The located message is on the field; the alert keeps a generic summary (no duplicate).
      expect(within(dialog).getByText("Constraint is not valid.")).toBeInTheDocument()
      expect(within(dialog).getByRole("alert")).toHaveTextContent(/check the highlighted fields/i)
      expect(within(dialog).getByRole("alert")).not.toHaveTextContent(/constraint is not valid/i)
      expect((await patchBodies(fetchMock))[0]).toEqual({ constraints: { max_length: 100 } })
    })
    it("Escape closes only the icon picker and keeps the dialog edits", async () => {
      const user = userEvent.setup()
      stubFetch(vi.fn(async () => jsonResponse([nodeType])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      await user.type(within(dialog).getByLabelText(/^label/i), " Group")
      await user.click(within(dialog).getByRole("button", { name: /icon: no icon/i }))
      expect(within(dialog).getByRole("combobox", { name: /search icons/i })).toHaveFocus()
      await user.keyboard("{Escape}")
      expect(screen.getByRole("dialog")).toBeInTheDocument()
      expect(within(dialog).queryByRole("combobox", { name: /search icons/i })).not.toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: /icon: no icon/i })).toHaveFocus()
      expect(within(dialog).getByLabelText(/^label/i)).toHaveValue("Organisation Group")
      // The visible "Icon" label points at the trigger.
      expect(within(dialog).getByText("Icon", { selector: "label" })).toHaveAttribute(
        "for",
        within(dialog).getByRole("button", { name: /icon: no icon/i }).id,
      )
      // With the picker closed, Escape closes the dialog as usual.
      await user.keyboard("{Escape}")
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    })

    it("shows a server unknown_icon error on the icon field and clears it on change", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH"
          ? jsonResponse(
              {
                type: "validation_failed",
                title: "Validation failed",
                status: 422,
                errors: [{ loc: ["body", "icon"], code: "unknown_icon", msg: "Icon is not in the curated icon set." }],
              },
              422,
            )
          : jsonResponse([nodeType]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      await user.click(within(dialog).getByRole("button", { name: /icon: no icon/i }))
      await user.click(within(dialog).getByRole("option", { name: "Flag" }))
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))

      const message = await within(dialog).findByText("Icon is not in the curated icon set.")
      const trigger = within(dialog).getByRole("button", { name: /icon: flag/i })
      expect(trigger).toHaveAttribute("aria-invalid", "true")
      expect(trigger.getAttribute("aria-describedby")).toContain(message.id)

      await user.click(trigger)
      await user.click(within(dialog).getByRole("option", { name: "Tag" }))
      expect(within(dialog).queryByText("Icon is not in the curated icon set.")).not.toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: /icon: tag/i })).not.toHaveAttribute("aria-invalid")
    })

    it("shows a server invalid_default error on the default field and clears it on change", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "POST"
          ? jsonResponse(
              {
                type: "validation_failed",
                title: "Validation failed",
                status: 422,
                detail: "Default value does not conform to the property definition",
                code: "invalid_default",
                errors: [{ loc: ["body", "default_value"], code: "invalid_default", msg: "Default value does not conform to the property definition." }],
              },
              422,
            )
          : jsonResponse([nodeType]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openAddProperty(user, "Number")
      const field = within(dialog).getByRole("group", { name: /default value/i })
      const input = within(field).getByLabelText(/^default value/i)
      await user.type(input, "3")
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))

      expect(await within(field).findByText("Default value does not conform to the property definition.")).toBeInTheDocument()
      expect(input).toHaveAttribute("aria-invalid", "true")
      expect(within(dialog).getByRole("alert")).toHaveTextContent(/check the highlighted fields/i)

      await user.type(input, "0")
      expect(within(field).queryByText(/does not conform/i)).not.toBeInTheDocument()
      expect(input).not.toHaveAttribute("aria-invalid")
    })

  })

  describe("M1.4 ontology rules", () => {
    it("type editor shows context-capable and association flags", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...nodeType, is_context_capable: true, version: 4 }) : jsonResponse([nodeType]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      const contextFlag = within(dialog).getByRole("checkbox", { name: "Context-capable" })
      expect(contextFlag).not.toBeChecked()
      expect(contextFlag).toHaveAccessibleDescription("Relationships can name this as their context, for example a project")
      const association = within(dialog).getByRole("checkbox", { name: "Association" })
      expect(association).not.toBeChecked()
      await user.click(contextFlag)
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))

      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
      const body = await patch.clone().json()
      expect(body).toMatchObject({ is_context_capable: true })
      expect(body).not.toHaveProperty("is_association") // unchanged flags are not sent
    })

    it("type editor sends both flags on create", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "POST" ? jsonResponse({ ...nodeType, key: "assignment", is_association: true }, 201) : jsonResponse([nodeType]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /new node type/i }))
      const dialog = await screen.findByRole("dialog")
      await user.type(within(dialog).getByLabelText(/^label/i), "Assignment")
      await user.click(within(dialog).getByRole("checkbox", { name: "Association" }))
      await user.click(within(dialog).getByRole("button", { name: /create node type/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(await post.clone().json()).toMatchObject({ is_association: true, is_context_capable: false })
    })

    it("type editor turns power / interest on and off, sending only that flag", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...nodeType, has_power_interest: true, is_event: false, is_milestone: false, is_person: false, has_notes: false, version: 4 }) : jsonResponse([nodeType]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      const flag = within(dialog).getByRole("checkbox", { name: "Power & interest" })
      expect(flag).not.toBeChecked() // off by default
      await user.click(flag)
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
      expect(await patch.clone().json()).toEqual({ label: "Organisation", description: null, color: nodeType.color, has_power_interest: true })
    })

    const LEADS_ID = "99999999-9999-4999-8999-999999999991"
    const REPORTS_TO_ID = "99999999-9999-4999-8999-999999999992"
    const inUseError = {
      type: "validation_failed",
      title: "Validation failed",
      status: 422,
      code: "context_type_in_use",
      conflicting_ids: [LEADS_ID, REPORTS_TO_ID],
      errors: [
        {
          loc: ["body", "is_context_capable"],
          code: "context_type_in_use",
          msg: "Relationship types use this node type as a context type.",
        },
      ],
    }

    async function unflag(relationshipTypes: () => Response) {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const flagged = { ...nodeType, is_context_capable: true }
      stubFetch(vi.fn(async (request: Request) => {
          if (request.method === "PATCH") return jsonResponse(inUseError, 422)
          if (request.url.includes("/relationship-types")) return relationshipTypes()
          return jsonResponse([flagged])
        }),
      )
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [flagged]) })
      await user.click(await screen.findByRole("button", { name: /edit organisation/i }))
      const dialog = await screen.findByRole("dialog")
      const contextFlag = within(dialog).getByRole("checkbox", { name: "Context-capable" })
      await user.click(contextFlag)
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      return { dialog, contextFlag }
    }

    it("context_type_in_use names the blocking relationship types, archived ones included", async () => {
      const rt = (id: string, label: string, archived_at: string | null) => ({
        id,
        key: label.toLowerCase().replace(" ", "_"),
        label,
        archived_at,
      })
      const { dialog, contextFlag } = await unflag(() =>
        jsonResponse([rt(LEADS_ID, "Leads", null), rt(REPORTS_TO_ID, "Reports To", "2026-12-01T00:00:00Z")]),
      )
      await waitFor(() =>
        expect(contextFlag).toHaveAccessibleDescription(
          /Used as a context type by Leads and Reports To \(archived\), so it can't be turned off\. Context types can't be removed yet\./,
        ),
      )
      expect(contextFlag).toHaveAttribute("aria-invalid", "true")
      expect(within(dialog).queryByText(/remove it from them/i)).not.toBeInTheDocument()
    })

    it("context_type_in_use falls back to a count when the relationship types can't load", async () => {
      const { contextFlag } = await unflag(() => jsonResponse({ type: "internal_error", title: "Boom", status: 500 }, 500))
      await waitFor(() =>
        expect(contextFlag).toHaveAccessibleDescription(
          /2 relationship types use this as a context type, so it can't be turned off\. Context types can't be removed yet\./,
        ),
      )
    })

    it("add property offers validity dates only on create", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "POST" ? jsonResponse({ ...nodeType.properties[0], key: "title", is_temporal: true }, 201) : jsonResponse([nodeType]),
      )
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /show properties of organisation/i }))
      await user.click(await screen.findByRole("button", { name: /add property to organisation/i }))
      let dialog = await screen.findByRole("dialog")
      await user.type(within(dialog).getByLabelText(/^label/i), "Title")
      await user.click(within(dialog).getByRole("checkbox", { name: "Values have validity dates" }))
      await user.click(within(dialog).getByRole("button", { name: /add property$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(await post.clone().json()).toMatchObject({ label: "Title", is_temporal: true })
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

      await user.click(await screen.findByRole("button", { name: /edit property sector/i }))
      dialog = await screen.findByRole("dialog")
      expect(within(dialog).queryByRole("checkbox", { name: "Values have validity dates" })).not.toBeInTheDocument()
    })
  })

  describe("association participants", () => {
    const PERSON = { id: "66666666-6666-4666-8666-666666666601", key: "person", label: "Person" }
    const assignment: NodeType = {
      ...nodeType,
      id: "66666666-6666-4666-8666-666666666602",
      key: "assignment",
      label: "Assignment",
      is_association: true,
      properties: [],
      participants: [],
    }
    const ASSIGNMENT_REF = { id: assignment.id, key: assignment.key, label: assignment.label }
    const relType = (id: string, label: string, extra: Partial<RelationshipType>): RelationshipType => ({
      id,
      key: label.toLowerCase().replace(/ /g, "_"),
      label,
      description: null,
      color: null,
      forward_label: label.toLowerCase(),
      inverse_label: `inverse of ${label.toLowerCase()}`,
      is_symmetric: false,
      allow_self_loop: false, is_acyclic: false, is_ownership: false,
      context_types: null,
      max_per_source: null,
      max_per_target: null,
      cardinality_scope: "global",
      duplicate_policy: "flag_overlapping",
      source_types: null,
      target_types: null,
      archived_at: null,
      version: 1,
      ...extra,
    })
    const ASSIGNED_PERSON = relType("99999999-9999-4999-8999-999999999981", "Assigned Person", {
      source_types: [ASSIGNMENT_REF],
      target_types: [PERSON],
    })
    const ANY_SOURCE = relType("99999999-9999-4999-8999-999999999982", "Linked To", {})
    const PEER = relType("99999999-9999-4999-8999-999999999983", "Peer Of", {
      is_symmetric: true,
      forward_label: "peer of",
      inverse_label: "peer of",
    })
    const REPORTS = relType("99999999-9999-4999-8999-999999999984", "Reports To", { source_types: [PERSON] })

    it("association type edits participant roles", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const created = {
        id: "99999999-9999-4999-8999-999999999990",
        role_key: "assignee",
        label: "Assignee",
        relationship_type: { id: ASSIGNED_PERSON.id, key: ASSIGNED_PERSON.key, label: ASSIGNED_PERSON.label },
        required: true,
        display_slot: 1,
        version: 1,
      }
      const fetchMock = vi.fn(async (request: Request) => {
        if (request.method === "POST") return jsonResponse(created, 201)
        if (request.method === "PATCH") return jsonResponse({ ...created, label: "Person assigned", version: 2 })
        if (request.url.includes("/relationship-types")) return jsonResponse([ASSIGNED_PERSON, ANY_SOURCE, PEER, REPORTS])
        return jsonResponse([assignment])
      })
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [assignment]) })
      await user.click(await screen.findByRole("button", { name: /show properties of assignment/i }))
      expect(screen.getByText("No participant roles yet.")).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Add participant role to Assignment" }))
      const dialog = await screen.findByRole("dialog")
      await user.type(within(dialog).getByLabelText(/^label/i), "Assignee")
      expect(within(dialog).getByLabelText(/^role key/i)).toHaveValue("assignee")
      const select = within(dialog).getByLabelText(/^relationship type/i)
      await waitFor(() => expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose…", "Assigned Person", "Linked To"]))
      await user.selectOptions(select, "Assigned Person")
      expect(within(dialog).getByRole("checkbox", { name: "Required" })).toBeChecked()
      const ends = within(dialog).getByRole("radiogroup", { name: "Display as edge" })
      await user.click(within(ends).getByRole("radio", { name: "End 1" }))
      await user.click(within(dialog).getByRole("button", { name: "Add role" }))

      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(new URL(post.url).pathname).toBe(`/api/v1/workspaces/${WS}/node-types/${assignment.id}/participants`)
      expect(await post.clone().json()).toEqual({
        role_key: "assignee",
        label: "Assignee",
        relationship_type_id: ASSIGNED_PERSON.id,
        required: true,
        display_slot: 1,
      })
    })

    it("lists roles and edits label, required and end without the immutable fields", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const role = {
        id: "99999999-9999-4999-8999-999999999990",
        role_key: "assignee",
        label: "Assignee",
        relationship_type: { id: ASSIGNED_PERSON.id, key: ASSIGNED_PERSON.key, label: ASSIGNED_PERSON.label },
        required: true,
        display_slot: 1,
        version: 4,
      }
      const withRole = { ...assignment, participants: [role] }
      const fetchMock = vi.fn(async (request: Request) => {
        if (request.method === "PATCH") return jsonResponse({ ...role, required: false, display_slot: null, version: 5 })
        if (request.url.includes("/relationship-types")) return jsonResponse([ASSIGNED_PERSON])
        return jsonResponse([withRole])
      })
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [withRole]) })
      await user.click(await screen.findByRole("button", { name: /show properties of assignment/i }))
      const list = screen.getByRole("list", { name: "Participant roles of Assignment" })
      expect(within(list).getByText("Assignee")).toBeInTheDocument()
      expect(within(list).getByText(/via Assigned Person/)).toBeInTheDocument()
      expect(within(list).getByText("End 1")).toBeInTheDocument()
      await user.click(within(list).getByRole("button", { name: "Edit role Assignee of Assignment" }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).queryByLabelText(/^role key/i)).not.toBeInTheDocument()
      await user.click(within(dialog).getByRole("checkbox", { name: "Required" }))
      await user.click(within(dialog).getByRole("radio", { name: "Not shown" }))
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
      expect(patch.headers.get("If-Match")).toBe('"4"')
      expect(await patch.clone().json()).toEqual({ required: false, display_slot: null })
    })

    it("viewers see roles read-only", async () => {
      stubFetch(vi.fn(async () => jsonResponse([])))
      const role = {
        id: "99999999-9999-4999-8999-999999999990",
        role_key: "assignee",
        label: "Assignee",
        relationship_type: { id: ASSIGNED_PERSON.id, key: ASSIGNED_PERSON.key, label: ASSIGNED_PERSON.label },
        required: true,
        display_slot: null,
        version: 1,
      }
      const withRole = { ...assignment, participants: [role] }
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("viewer", [withRole]) })
      await userEvent.click(await screen.findByRole("button", { name: /show properties of assignment/i }))
      expect(screen.getByRole("list", { name: "Participant roles of Assignment" })).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /add participant role/i })).not.toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /edit role/i })).not.toBeInTheDocument()
    })
  })

  describe("built-in types and Can have", () => {
    const eventType: NodeType = { ...nodeType, id: "66666666-6666-4666-8666-666666666601", key: "event", label: "Event", is_event: true, properties: [] }
    const milestoneType: NodeType = { ...nodeType, id: "66666666-6666-4666-8666-666666666602", key: "milestone", label: "Milestone", is_milestone: true, properties: [] }

    it("lists Event, Milestone, Opportunity and Notes as built-in, apart from your own types", async () => {
      stubFetch(async () => jsonResponse([eventType, milestoneType, nodeType]))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [nodeType, milestoneType, eventType]) })
      const builtIn = await screen.findByRole("list", { name: "Built-in types" })
      expect(within(builtIn).getByText("Event")).toBeInTheDocument()
      expect(within(builtIn).getByText("Milestone")).toBeInTheDocument()
      expect(within(builtIn).getByText("Opportunity")).toBeInTheDocument()
      expect(within(builtIn).getByText("Created with your first opportunity")).toBeInTheDocument()
      expect(within(builtIn).getByText("Notes")).toBeInTheDocument()
      expect(within(builtIn).queryByText("Organisation")).not.toBeInTheDocument()
      expect(within(screen.getByRole("list", { name: "Node types" })).getByText("Organisation")).toBeInTheDocument()
    })

    it("a new type has Can have checkboxes and no Event or Milestone flag", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const created = { ...nodeType, id: "88888888-8888-4888-8888-888888888888", key: "client", label: "Client", properties: [], version: 1 }
      const fetchMock = vi.fn(async (request: Request) => {
        if (request.method === "POST") return jsonResponse(created, 201)
        if (request.method === "PATCH") return jsonResponse({ ...categories[0], node_type_ids: [created.id], version: 3 })
        return jsonResponse([nodeType])
      })
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /new node type/i }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).queryByRole("checkbox", { name: "Event" })).not.toBeInTheDocument()
      expect(within(dialog).queryByRole("checkbox", { name: "Milestone" })).not.toBeInTheDocument()
      const canHave = within(dialog).getByRole("group", { name: "Can have" })
      expect(within(canHave).getByRole("checkbox", { name: "Events" })).toBeChecked()
      expect(within(canHave).getByRole("checkbox", { name: "Milestones" })).toBeChecked()
      expect(within(canHave).getByRole("checkbox", { name: "Notes" })).not.toBeChecked()
      await user.click(within(canHave).getByRole("checkbox", { name: "Milestones" }))
      await user.click(within(canHave).getByRole("checkbox", { name: "Notes" }))
      const groups = within(dialog).getByRole("group", { name: "Groups" })
      await user.click(within(groups).getByRole("checkbox", { name: "Company" }))
      await user.type(within(dialog).getByLabelText(/^label/i), "Client")
      await user.click(within(dialog).getByRole("button", { name: /create node type/i }))

      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(await post.clone().json()).toMatchObject({
        is_event: false, is_milestone: false, is_person: false, can_have_events: true, can_have_milestones: false, has_notes: true, has_power_interest: false,
      })
      const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
      expect(patch.url).toContain(`/group-categories/${COMPANY_ID}`)
      expect(patch.headers.get("If-Match")).toBe('"2"')
      expect(await patch.clone().json()).toEqual({ node_type_ids: [created.id] })
    })

    it("a built-in event type shows a read-only line instead of the Events and Milestones flags", async () => {
      const user = userEvent.setup()
      stubFetch(async () => jsonResponse([eventType]))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [eventType]) })
      await user.click(await screen.findByRole("button", { name: /edit event/i }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).getByText("Built-in event type")).toBeInTheDocument()
      expect(within(dialog).queryByRole("checkbox", { name: "Events" })).not.toBeInTheDocument()
      expect(within(dialog).getByRole("checkbox", { name: "Notes" })).toBeInTheDocument()
    })
  })

  describe("delete and reorder properties", () => {
    const second: PropertyDef = { ...nodeType.properties[0]!, id: "77777777-7777-4777-8777-777777777778", key: "size", label: "Size", datatype: "number", options: [], display_order: 2, version: 4 }
    const two: NodeType = { ...nodeType, properties: [second, nodeType.properties[0]!] } // unsorted on purpose
    const FINGERPRINT = "a".repeat(64)

    it("lists the record's name as Display 1 and tags the secondary property Display 2", async () => {
      const user = userEvent.setup()
      const tagged: NodeType = { ...two, secondary_display_property_id: second.id }
      stubFetch(vi.fn(async () => jsonResponse([tagged])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [tagged]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const rows = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` })).getAllByRole("listitem")
      expect(rows[0]).toHaveTextContent(/^Name.*Display 1/)
      expect(within(rows[2]!).getByLabelText(/^Display 2/)).toBeInTheDocument()
      expect(within(rows[1]!).queryByLabelText(/^Display/)).not.toBeInTheDocument()
    })

    it("sets and clears Display 2 straight from a property row", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...two, secondary_display_property_id: second.id, version: two.version + 1 }) : jsonResponse([two]))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [two]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const list = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` }))
      await user.click(list.getByRole("button", { name: "Show Size under the label on the graph (Display 2)" }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
      expect(new URL(patch.url).pathname).toBe(`/api/v1/workspaces/${WS}/node-types/${nodeType.id}`)
      expect(await patch.clone().json()).toEqual({ secondary_display_property_id: second.id })
    })

    it("offers Display 1 only on short text fields and clears a Display 2 tag", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const acronym: PropertyDef = { ...second, id: "77777777-7777-4777-8777-777777777779", key: "acronym", label: "Acronym", datatype: "short_text", display_order: 3 }
      const three: NodeType = { ...two, properties: [...two.properties, acronym], secondary_display_property_id: acronym.id }
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...three, primary_display_property_id: acronym.id, secondary_display_property_id: null, version: three.version + 1 }) : jsonResponse([three]))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [three]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const list = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` }))
      expect(list.queryByRole("button", { name: /^Use Size as the record's label/ })).not.toBeInTheDocument()
      await user.click(list.getByRole("button", { name: /^Display 2: Acronym/ }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({ secondary_display_property_id: null })
    })

    it("moves a Display 2 field to Display 1 in one change", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const acronym: PropertyDef = { ...second, id: "77777777-7777-4777-8777-777777777779", key: "acronym", label: "Acronym", datatype: "short_text", display_order: 3 }
      const three: NodeType = { ...two, properties: [...two.properties, acronym], secondary_display_property_id: acronym.id }
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...three, primary_display_property_id: acronym.id, secondary_display_property_id: null, version: three.version + 1 }) : jsonResponse([three]))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [three]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const list = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` }))
      await user.click(list.getByRole("button", { name: "Use Acronym as the record's label on the graph (Display 1)" }))
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Use as Display 1" }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json())
        .toEqual({ primary_display_property_id: acronym.id, secondary_display_property_id: null })
    })

    it("asks before using a field as Display 1", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const acronym: PropertyDef = { ...second, id: "77777777-7777-4777-8777-777777777779", key: "acronym", label: "Acronym", datatype: "short_text", display_order: 3 }
      const three: NodeType = { ...two, properties: [...two.properties, acronym] }
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PATCH" ? jsonResponse({ ...three, primary_display_property_id: acronym.id, version: three.version + 1 }) : jsonResponse([three]))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [three]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const list = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` }))
      await user.click(list.getByRole("button", { name: "Use Acronym as the record's label on the graph (Display 1)" }))
      const dialog = await screen.findByRole("alertdialog")
      expect(dialog).toHaveTextContent("take it as their name")
      expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(0)
      await user.click(within(dialog).getByRole("button", { name: "Use as Display 1" }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({ primary_display_property_id: acronym.id })
    })

    it("lets a viewer see the Display 2 tag without a toggle", async () => {
      const user = userEvent.setup()
      const tagged: NodeType = { ...two, secondary_display_property_id: second.id }
      stubFetch(vi.fn(async () => jsonResponse([tagged])))
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("viewer", [tagged]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const list = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` }))
      expect(list.getByLabelText(/^Display 2/)).toBeInTheDocument()
      expect(list.queryByRole("button", { name: /Display 2/ })).not.toBeInTheDocument()
    })

    it("shows properties in their saved order and moves one with one request", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "PUT" ? jsonResponse({ ...two, version: 4 }) : jsonResponse([two]))
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [two]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      const list = within(screen.getByRole("list", { name: `Properties of ${nodeType.label}` }))
      expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Display 1"), expect.stringContaining("Sector"), expect.stringContaining("Size")])
      expect(list.getByRole("button", { name: "Move Sector up" })).toBeDisabled()
      expect(list.getByRole("button", { name: "Move Size down" })).toBeDisabled()

      await user.click(list.getByRole("button", { name: "Move Sector down" }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(1))
      const [put] = fetchMock.mock.calls.find(([r]) => r.method === "PUT")!
      expect(new URL(put.url).pathname).toBe(`/api/v1/workspaces/${WS}/node-types/${nodeType.id}/property-order`)
      expect(await put.clone().json()).toEqual({ property_ids: [second.id, nodeType.properties[0]!.id], expected_version: 3 })
    })

    it("warns how many entities lose the value, then deletes with the preview's fingerprint", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith("/impact")) return jsonResponse({ node_type_id: nodeType.id, property_id: second.id, entity_count: 7, fingerprint: FINGERPRINT })
        if (request.method === "POST") return jsonResponse({ node_type_id: nodeType.id, property_id: second.id, deleted_value_count: 9 })
        return jsonResponse([two])
      })
      stubFetch(fetchMock)
      await renderWithProviders(<NodeTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [two]) })
      await user.click(await screen.findByRole("button", { name: `Show properties of ${nodeType.label}` }))
      await user.click(screen.getByRole("button", { name: `Delete property Size of ${nodeType.label}` }))

      const dialog = await screen.findByRole("alertdialog")
      expect(within(dialog).getByRole("heading", { name: "Delete property Size?" })).toBeInTheDocument()
      expect(await within(dialog).findByText(
        "This permanently deletes the Size value from all 7 entities of type Organisation, including its history. This can't be undone.",
      )).toBeInTheDocument()
      await user.click(within(dialog).getByRole("button", { name: "Delete property" }))

      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(new URL(post.url).pathname).toBe(`/api/v1/workspaces/${WS}/node-types/${nodeType.id}/properties/${second.id}/delete`)
      expect(post.headers.get("If-Match")).toBe('"4"')
      expect(await post.clone().json()).toEqual({ confirm_fingerprint: FINGERPRINT })
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
    })
  })
})
