import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeSummary, NodeType, Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { EntitiesPage } from "./EntitiesPage"
import { CLAIM, claim } from "@/test/claims"

const WS = "33333333-3333-4333-8333-333333333333"

function type(key: string, label: string, properties: NodeType["properties"] = []): NodeType {
  return {
    id: `6666666${key.length}-6666-4666-8666-666666666666`,
    key,
    label,
    description: null,
    icon: null,
    icon_unrecognised: false,
    is_association: false,
    is_context_capable: false,
    distribution_default: "standard",
    color: null,
    archived_at: null,
    version: 1,
    properties,
    participants: [],
  }
}
const organisation = type("organisation", "Organisation", [
  {
    id: "77777777-7777-4777-8777-777777777777",
    key: "region",
    label: "Region",
    description: null,
    datatype: "short_text",
    required_for_complete: true,
    is_personal_data: false,
    distribution_default: "standard",
    default_value: null,
    is_temporal: false,
    options: [],
    constraints: {},
    display_order: 1,
    version: 1,
  },
])
const person = type("person", "Person")

function summary(i: number, overrides: Partial<NodeSummary> = {}): NodeSummary {
  return {
    id: `0000000${i}-0000-4000-8000-000000000000`,
    type: { id: organisation.id, key: "organisation", label: "Organisation" },
    display_name: `Synthetic Org ${i}`,
    is_draft: false,
    saved_as_draft: false,
    lifecycle: "active",
    distribution: "standard",
    version: 1,
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
    // Like the server: an Internal Only record is effectively Internal Only.
    claim: overrides.claim ?? claim({ distribution: overrides.distribution ?? "standard" }),
  }
}

function setup(role: Workspace["role"], pages: (url: URL) => { items: NodeSummary[]; next_cursor: string | null }) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/node-types")) return jsonResponse([organisation, person])
    if (url.pathname.endsWith("/nodes")) return jsonResponse(pages(url))
    if (url.pathname === `/api/v1/workspaces/${WS}`)
      return jsonResponse({ id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role, version: 1 })
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}
const nodeCalls = (m: ReturnType<typeof setup>) => m.mock.calls.map(([r]) => new URL(r.url)).filter((u) => u.pathname.endsWith("/nodes"))

describe("EntitiesPage", () => {
  it("labels saved drafts Draft and incomplete active records Incomplete", async () => {
    setup("editor", () => ({
      items: [
        summary(1, { is_draft: true, saved_as_draft: true }),
        summary(2, { is_draft: true, saved_as_draft: false }),
        summary(3),
      ],
      next_cursor: null,
    }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    const row = async (name: string) => (await screen.findByRole("link", { name })).closest("tr") as HTMLElement
    expect(within(await row("Synthetic Org 1")).getByText("Draft")).toBeInTheDocument()
    expect(within(await row("Synthetic Org 1")).queryByText("Incomplete")).not.toBeInTheDocument()
    expect(within(await row("Synthetic Org 2")).getByText("Incomplete")).toBeInTheDocument()
    expect(within(await row("Synthetic Org 2")).queryByText("Draft")).not.toBeInTheDocument()
    expect(within(await row("Synthetic Org 3")).queryByText(/^(Draft|Incomplete)$/)).not.toBeInTheDocument()
  })

  it("list filters by type and search", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("editor", () => ({ items: [summary(1, { is_draft: true, saved_as_draft: true })], next_cursor: null }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    expect(await screen.findByRole("link", { name: "Synthetic Org 1" })).toBeInTheDocument()
    expect(screen.getByText("Draft")).toBeInTheDocument()

    await user.click(screen.getByRole("combobox", { name: "Type" }))
    await user.click(await screen.findByRole("option", { name: "Person" }))
    await waitFor(() => expect(nodeCalls(fetchMock).some((u) => u.searchParams.get("type") === "person")).toBe(true))

    await user.type(screen.getByRole("searchbox", { name: /search/i }), "gamma")
    await waitFor(() => expect(nodeCalls(fetchMock).some((u) => u.searchParams.get("q") === "gamma")).toBe(true))
    // debounced: no request per keystroke
    expect(nodeCalls(fetchMock).filter((u) => (u.searchParams.get("q") ?? "") !== "" && u.searchParams.get("q") !== "gamma")).toHaveLength(0)

    await user.click(screen.getByRole("checkbox", { name: /show archived/i }))
    await waitFor(() => expect(nodeCalls(fetchMock).some((u) => u.searchParams.get("include_archived") === "true")).toBe(true))
  })

  it("loads more with the keyset cursor", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("viewer", (url) =>
      url.searchParams.get("cursor") === "c1"
        ? { items: [summary(2)], next_cursor: null }
        : { items: [summary(1)], next_cursor: "c1" },
    )
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /load more/i }))
    expect(await screen.findByRole("link", { name: "Synthetic Org 2" })).toBeInTheDocument()
    expect(nodeCalls(fetchMock).some((u) => u.searchParams.get("cursor") === "c1")).toBe(true)
    expect(screen.queryByRole("button", { name: /load more/i })).not.toBeInTheDocument()
  })

  it("viewer sees an empty state without create actions", async () => {
    setup("viewer", () => ({ items: [], next_cursor: null }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    expect(await screen.findByText(/no entities yet/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /new entity/i })).not.toBeInTheDocument()
  })

  it("editor creates an incomplete entity, sending only the typed property values", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Organisation" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Org New")
    await user.type(within(dialog).getByRole("textbox", { name: /region/i }), "Nordics")
    fetchMock.mockImplementation(async (request) => {
      if (request.method === "POST")
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: true, display_name: "Synthetic Org New" }, 201)
      return jsonResponse({ items: [], next_cursor: null })
    })
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({ node_type_key: "organisation", display_name: "Synthetic Org New", properties: { region: { state: "value", value: "Nordics" } }, mode: "active" })
  })

  it("does not offer archived types in the filter or the New entity picker", async () => {
    const user = userEvent.setup()
    const archivedType = { ...type("legacy_kind", "Legacy Kind"), archived_at: "2026-01-01T00:00:00Z" }
    const base = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = base.getMockImplementation()!
    base.mockImplementation(async (request) =>
      new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([organisation, person, archivedType]) : inner(request),
    )
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("combobox", { name: "Type" }))
    expect(await screen.findByRole("option", { name: "Person" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: /legacy kind/i })).not.toBeInTheDocument()
    await user.keyboard("{Escape}")

    await user.click(screen.getByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    expect(await screen.findByRole("option", { name: "Organisation" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: /legacy kind/i })).not.toBeInTheDocument()
  })

  it("shows the type icon beside each entity", async () => {
    const m = setup("viewer", () => ({ items: [summary(1), summary(2, { type: { id: person.id, key: "person", label: "Person" } })], next_cursor: null }))
    const inner = m.getMockImplementation()!
    m.mockImplementation(async (r) =>
      new URL(r.url).pathname.endsWith("/node-types") ? jsonResponse([{ ...organisation, icon: "building-2" }, person]) : inner(r),
    )
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    const orgRow = (await screen.findByRole("link", { name: "Synthetic Org 1" })).closest("tr")!
    await waitFor(() => expect(orgRow.querySelector('[data-icon="building-2"]')).not.toBeNull())
    const personRow = screen.getByRole("link", { name: "Synthetic Org 2" }).closest("tr")!
    expect(personRow.querySelector("[data-icon]")).toBeNull() // icon: null draws nothing
  })

  it("prefills default_value but sends only what the user keeps", async () => {
    const user = userEvent.setup()
    const withDefaults = type("initiative", "Initiative", [
      { ...organisation.properties[0], id: "77777777-7777-4777-8777-000000000001", key: "region", label: "Region", required_for_complete: false, default_value: { state: "value", value: "Nordics" } },
      { ...organisation.properties[0], id: "77777777-7777-4777-8777-000000000002", key: "tier", label: "Tier", required_for_complete: false, display_order: 2, default_value: { state: "empty" } },
      { ...organisation.properties[0], id: "77777777-7777-4777-8777-000000000003", key: "note", label: "Note", required_for_complete: false, display_order: 3 },
    ])
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (r) => {
      if (new URL(r.url).pathname.endsWith("/node-types")) return jsonResponse([withDefaults])
      if (r.method === "POST")
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: true, saved_as_draft: true, display_name: "Synthetic Initiative" }, 201)
      return inner(r)
    })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Initiative" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Initiative")
    expect(within(dialog).getByRole("textbox", { name: "Region" })).toHaveValue("Nordics")
    expect(within(within(dialog).getByRole("group", { name: "Tier" })).getByText("Empty")).toBeInTheDocument()
    // The user drops the Empty default back to Unknown; the Region default is kept.
    await user.click(within(dialog).getByRole("button", { name: /value state of tier/i }))
    await user.click(await screen.findByRole("menuitem", { name: /set unknown/i }))
    await user.click(within(dialog).getByRole("button", { name: /save as draft/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({
      node_type_key: "initiative",
      display_name: "Synthetic Initiative",
      properties: { region: { state: "value", value: "Nordics" } },
      mode: "draft",
    })
  })

  it("clearing the amount of a single-currency money field returns it to Unknown and sends nothing", async () => {
    const user = userEvent.setup()
    const deal = type("deal", "Deal", [
      {
        ...organisation.properties[0],
        id: "77777777-7777-4777-8777-000000000010",
        key: "budget",
        label: "Budget",
        datatype: "money",
        required_for_complete: false,
        constraints: { currencies: ["CHF"] },
      },
    ])
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (r) => {
      if (new URL(r.url).pathname.endsWith("/node-types")) return jsonResponse([deal])
      if (r.method === "POST")
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: false, saved_as_draft: false, display_name: "Synthetic Deal" }, 201)
      return inner(r)
    })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Deal" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Deal")
    const amount = within(dialog).getByRole("textbox", { name: "Budget" })
    expect(within(dialog).getByRole("combobox", { name: "Currency of Budget" })).toHaveValue("CHF")
    await user.type(amount, "12")
    await user.clear(amount)
    expect(within(dialog).getByRole("combobox", { name: "Currency of Budget" })).toHaveValue("CHF")
    expect(within(within(dialog).getByRole("group", { name: "Budget" })).getByText(/^Unknown/)).toBeInTheDocument()
    expect(amount).not.toHaveAttribute("aria-invalid")
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({ node_type_key: "deal", display_name: "Synthetic Deal", properties: {}, mode: "active" })
  })

  it("create dialog shows missing required inline on Save and keeps the input for Save as draft", async () => {
    const user = userEvent.setup()
    const MISSING = "Region is required for an active record. Fill it in or save as draft."
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = fetchMock.getMockImplementation()!
    let posts = 0
    fetchMock.mockImplementation(async (r) => {
      if (r.method === "POST") {
        posts += 1
        if (posts === 1)
          return jsonResponse({ type: "validation_failed", title: "Validation failed", status: 422, errors: [{ loc: ["properties", "region"], code: "missing_required", msg: MISSING }] }, 422)
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: true, saved_as_draft: true, display_name: "Synthetic Org New" }, 201)
      }
      return inner(r)
    })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Organisation" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Org New")
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))

    const region = within(dialog).getByRole("textbox", { name: "Region" })
    await waitFor(() => expect(region).toHaveAccessibleDescription(MISSING))
    expect(within(dialog).getByRole("textbox", { name: /display name/i })).toHaveValue("Synthetic Org New")
    await user.click(within(dialog).getByRole("button", { name: /save as draft/i }))
    await waitFor(() => expect(posts).toBe(2))
    const second = fetchMock.mock.calls.filter(([r]) => r.method === "POST")[1][0]
    expect(await second.clone().json()).toEqual({ node_type_key: "organisation", display_name: "Synthetic Org New", properties: {}, mode: "draft" })
  })

  it("create sends aliases", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (r) =>
      r.method === "POST"
        ? jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: false, saved_as_draft: false, display_name: "Synthetic Person" }, 201)
        : inner(r),
    )
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Person" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Person")
    await user.type(within(dialog).getByRole("textbox", { name: /add alias/i }), "S. Person{Enter}")
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({
      node_type_key: "person",
      display_name: "Synthetic Person",
      properties: {},
      mode: "active",
      aliases: ["S. Person"],
    })
  })

  /** POSTs answer 409 possible_duplicate until acknowledged; the candidates are read by id. */
  function duplicateSetup(existing: { id: string; name: string }) {
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = fetchMock.getMockImplementation()!
    const posts: Record<string, unknown>[] = []
    fetchMock.mockImplementation(async (r) => {
      const url = new URL(r.url)
      if (r.method === "POST") {
        const body = (await r.clone().json()) as Record<string, unknown>
        posts.push(body)
        if (!body.acknowledge_duplicates)
          return jsonResponse(
            { type: "confirmation_required", title: "Confirmation required", status: 409, code: "possible_duplicate", conflicting_ids: [existing.id] },
            409,
          )
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: false, saved_as_draft: false, display_name: "demo pm" }, 201)
      }
      if (url.pathname.endsWith(`/nodes/${existing.id}`))
        return jsonResponse({ ...summary(9), id: existing.id, display_name: existing.name, type: { id: person.id, key: "person", label: "Person" } })
      return inner(r)
    })
    return { fetchMock, posts }
  }

  it("create shows possible duplicates with links and creates anyway", async () => {
    const user = userEvent.setup()
    const EXISTING = "44444444-4444-4444-8444-444444444444"
    const { fetchMock, posts } = duplicateSetup({ id: EXISTING, name: "Demo PM" })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Person" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "demo pm")
    await user.type(within(dialog).getByRole("textbox", { name: /add alias/i }), "D. PM{Enter}")
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))

    const warning = await within(dialog).findByRole("alert")
    expect(warning).toHaveTextContent("Possible duplicate")
    // The candidates are exactly the 409's conflicting_ids, read by id (no separate duplicate search).
    const link = await within(warning).findByRole("link", { name: "Demo PM (opens in new tab)" })
    expect(link).toHaveAttribute("href", `/w/${WS}/entities/${EXISTING}`)
    expect(link).toHaveAttribute("target", "_blank")
    expect(within(warning).getByText("(Person)")).toBeInTheDocument()
    const paths = fetchMock.mock.calls.map(([r]) => new URL(r.url).pathname)
    expect(paths.some((p) => p.endsWith("/nodes/possible-duplicates"))).toBe(false)
    expect(paths).toContain(`/api/v1/workspaces/${WS}/nodes/${EXISTING}`)
    // The input is kept while the warning is shown.
    expect(within(dialog).getByRole("textbox", { name: /display name/i })).toHaveValue("demo pm")
    expect(within(dialog).getByRole("button", { name: "Remove alias D. PM" })).toBeInTheDocument()
    expect(posts).toHaveLength(1)

    await user.click(within(dialog).getByRole("button", { name: /create anyway/i }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toEqual({ ...posts[0], acknowledge_duplicates: true })
    expect(posts[0]).not.toHaveProperty("acknowledge_duplicates")
  })

  it("Create anyway sends the current form, including edits made while the warning is open", async () => {
    const user = userEvent.setup()
    const EXISTING = "44444444-4444-4444-8444-444444444444"
    const { posts } = duplicateSetup({ id: EXISTING, name: "Synthetic Org" })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Organisation" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Org")
    const region = within(dialog).getByRole("textbox", { name: /region/i })
    await user.type(region, "North")
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))
    await within(dialog).findByRole("alert")
    expect(posts).toHaveLength(1)

    // Edits while the warning is open: a property and the distribution.
    await user.clear(region)
    await user.type(region, "South")
    await user.click(within(dialog).getByRole("radio", { name: "Internal only" }))
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Possible duplicate")
    await user.click(within(dialog).getByRole("button", { name: /create anyway/i }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[0].properties).toEqual({ region: { state: "value", value: "North" } })
    expect(posts[1]).toEqual({
      node_type_key: "organisation",
      display_name: "Synthetic Org",
      properties: { region: { state: "value", value: "South" } },
      mode: "active",
      distribution: "internal_only",
      acknowledge_duplicates: true,
    })
  })

  it("create offers Internal only, defaulting to the type default", async () => {
    const user = userEvent.setup()
    const internal = { ...type("dossier", "Dossier"), distribution_default: "internal_only" as const }
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    const inner = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (r) => {
      if (new URL(r.url).pathname.endsWith("/node-types")) return jsonResponse([organisation, person, internal])
      if (r.method === "POST")
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: false, saved_as_draft: false, display_name: "Synthetic Person" }, 201)
      return inner(r)
    })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Dossier" }))
    const standard = within(dialog).getByRole("radio", { name: "Standard" })
    expect(standard).toBeDisabled()
    expect(within(dialog).getByRole("radio", { name: "Internal only" })).toBeChecked()
    expect(within(dialog).getByText("This type defaults to Internal only.")).toBeInTheDocument()

    // On a Standard type both are offered; choosing Internal only is sent explicitly.
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Person" }))
    expect(within(dialog).getByRole("radio", { name: "Standard" })).toBeChecked()
    expect(within(dialog).getByRole("radio", { name: "Standard" })).toBeEnabled()
    expect(within(dialog).queryByText("This type defaults to Internal only.")).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole("radio", { name: "Internal only" }))
    await user.type(within(dialog).getByRole("textbox", { name: /display name/i }), "Synthetic Person")
    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({
      node_type_key: "person",
      display_name: "Synthetic Person",
      properties: {},
      mode: "active",
      distribution: "internal_only",
    })
  })

  it("table view shows one column per property when a type is selected", async () => {
    const user = userEvent.setup()
    const project = type("project", "Project", [
      { ...organisation.properties[0], id: "77777777-7777-4777-8777-000000000021", key: "budget", label: "Budget", datatype: "number", required_for_complete: false, display_order: 2 },
      { ...organisation.properties[0], id: "77777777-7777-4777-8777-000000000022", key: "phase", label: "Phase", required_for_complete: false, display_order: 1 },
      { ...organisation.properties[0], id: "77777777-7777-4777-8777-000000000023", key: "owner", label: "Owner", required_for_complete: false, display_order: 3 },
    ])
    const projectRef = { id: project.id, key: "project", label: "Project" }
    const fetchMock = setup("viewer", (url) =>
      url.searchParams.get("type") === "project"
        ? {
            items: [
              summary(1, {
                type: projectRef,
                display_name: "Synthetic Project",
                properties: {
                  phase: { id: "v1", state: "value", value: "Discovery", version: 1, conformance: "ok", claim: CLAIM },
                  budget: { id: "v2", state: "empty", version: 1, conformance: "ok", claim: CLAIM },
                  owner: { id: "v3", state: "none", version: 1, conformance: "ok", claim: CLAIM },
                },
              }),
            ],
            next_cursor: null,
          }
        : { items: [summary(1)], next_cursor: null },
    )
    const inner = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (r) =>
      new URL(r.url).pathname.endsWith("/node-types") ? jsonResponse([organisation, person, project]) : inner(r),
    )
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("link", { name: "Synthetic Org 1" })
    expect(nodeCalls(fetchMock).every((u) => !u.searchParams.has("with_properties"))).toBe(true)

    await user.click(screen.getByRole("combobox", { name: "Type" }))
    await user.click(await screen.findByRole("option", { name: "Project" }))
    const link = await screen.findByRole("link", { name: "Synthetic Project" })
    const projectCall = nodeCalls(fetchMock).find((u) => u.searchParams.get("type") === "project")!
    expect(projectCall.searchParams.get("with_properties")).toBe("true")

    const table = screen.getByRole("table", { name: /entities/i })
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent)
    expect(headers).toEqual(["Name", "Status", "Phase", "Budget", "Owner", "Updated"])
    const cells = within(link.closest("tr") as HTMLElement).getAllByRole("cell").map((c) => c.textContent)
    expect(cells.slice(2, 5)).toEqual(["Discovery", "Empty", "Not applicable"])
    expect(link).toHaveAttribute("href", `/w/${WS}/entities/${summary(1).id}`)
  })

  it("table view shows Unknown for a missing value", async () => {
    const user = userEvent.setup()
    setup("viewer", (url) =>
      url.searchParams.get("type") === "organisation" ? { items: [summary(1, { properties: {} })], next_cursor: null } : { items: [summary(1)], next_cursor: null },
    )
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("link", { name: "Synthetic Org 1" })
    await user.click(screen.getByRole("combobox", { name: "Type" }))
    await user.click(await screen.findByRole("option", { name: "Organisation" }))
    await waitFor(() => expect(within(screen.getByRole("table")).getAllByRole("columnheader").map((h) => h.textContent)).toContain("Region"))
    const row = screen.getByRole("link", { name: "Synthetic Org 1" }).closest("tr") as HTMLElement
    expect(within(row).getAllByRole("cell")[2]).toHaveTextContent("Unknown")
  })

  it("table view hides property columns when no type is selected", async () => {
    setup("viewer", () => ({ items: [summary(1)], next_cursor: null }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("link", { name: "Synthetic Org 1" })
    const headers = within(screen.getByRole("table", { name: /entities/i }))
      .getAllByRole("columnheader")
      .map((h) => h.textContent)
    expect(headers).toEqual(["Name", "Type", "Status", "Updated"])
  })

  it("filters by claim dimensions", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("viewer", () => ({
      items: [summary(1, { claim: claim({ claim_type: "proposal", verification: "disputed" }) }), summary(2)],
      next_cursor: null,
    }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    const row = async (name: string) => (await screen.findByRole("link", { name })).closest("tr") as HTMLElement
    const status = within(await row("Synthetic Org 1")).getAllByRole("cell")[2]
    expect(within(status).getByRole("img", { name: "Claim type: Proposal" })).toHaveTextContent("◈ Proposal")
    expect(within(status).getByRole("img", { name: "Verification: Disputed" })).toBeInTheDocument()
    expect(within(await row("Synthetic Org 2")).queryAllByRole("img")).toEqual([])

    const choose = async (filter: string, option: string) => {
      await user.click(screen.getByRole("combobox", { name: filter }))
      await user.click(await screen.findByRole("option", { name: option }))
    }
    await choose("Claim type", "Proposal")
    await waitFor(() => expect(nodeCalls(fetchMock).some((u) => u.searchParams.get("claim_type") === "proposal")).toBe(true))
    await choose("Verification", "Disputed")
    await choose("Origin", "AI extracted")
    await choose("Distribution", "Internal only")
    await waitFor(() => {
      const last = nodeCalls(fetchMock).at(-1)!
      const params = (k: string) => last.searchParams.get(k)
      expect(["claim_type", "verification", "origin", "distribution"].map(params)).toEqual([
        "proposal",
        "disputed",
        "ai_extracted",
        "internal_only",
      ])
    })
    await user.click(screen.getByRole("combobox", { name: "Claim type" }))
    expect(screen.queryByRole("option", { name: "Assessment" })).not.toBeInTheDocument()
    await user.click(await screen.findByRole("option", { name: "Any claim type" }))
    await waitFor(() => expect(nodeCalls(fetchMock).at(-1)!.searchParams.has("claim_type")).toBe(false))
  })

  it("lists show the Internal only tag", async () => {
    setup("viewer", () => ({ items: [summary(1, { distribution: "internal_only" }), summary(2)], next_cursor: null }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    const row = async (name: string) => (await screen.findByRole("link", { name })).closest("tr") as HTMLElement
    expect(within(await row("Synthetic Org 1")).getByText("Internal only")).toBeInTheDocument()
    expect(within(await row("Synthetic Org 2")).queryByText("Internal only")).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/private|restricted|secure/i)
  })

  describe("page states", () => {
    it("shows permission denied on 403", async () => {
      const m = setup("editor", () => ({ items: [], next_cursor: null }))
      const inner = m.getMockImplementation()!
      m.mockImplementation(async (r) =>
        new URL(r.url).pathname.endsWith("/nodes") ? jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403 }, 403) : inner(r),
      )
      await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByRole("heading", { name: /can't view entities/i })).toBeInTheDocument()
    })

    it("shows an error with a working Retry on 500", async () => {
      const user = userEvent.setup()
      const fetchMock = setup("editor", () => ({ items: [summary(1)], next_cursor: null }))
      let fail = true
      const inner = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation(async (r) =>
        fail && new URL(r.url).pathname.endsWith("/nodes") ? jsonResponse({ type: "internal_error", title: "Boom", status: 500 }, 500) : inner(r),
      )
      await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
      const retry = await screen.findByRole("button", { name: /retry/i })
      const before = nodeCalls(fetchMock).length
      fail = false
      await user.click(retry)
      expect(await screen.findByRole("link", { name: "Synthetic Org 1" })).toBeInTheDocument()
      expect(nodeCalls(fetchMock).length).toBeGreaterThan(before)
    })

    it("shows a loading skeleton while fetching", async () => {
      const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
      const inner = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation((r) => (new URL(r.url).pathname.endsWith("/nodes") ? new Promise<Response>(() => {}) : inner(r)))
      await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByRole("status", { name: /loading entities/i })).toBeInTheDocument()
    })
  })

  it("creating an association picks participants and may leave the name blank", async () => {
    const user = userEvent.setup()
    const project = { ...type("project", "Project"), id: "66666666-6666-4666-8666-666666666670" }
    const ref = (t: NodeType) => ({ id: t.id, key: t.key, label: t.label })
    const assignedPerson = { id: "99999999-9999-4999-8999-999999999981", key: "assigned_person", label: "Assigned Person" }
    const assignedTo = { id: "99999999-9999-4999-8999-999999999982", key: "assigned_to", label: "Assigned To" }
    const assignment: NodeType = {
      ...type("assignment", "Assignment"),
      id: "66666666-6666-4666-8666-666666666671",
      is_association: true,
      participants: [
        { id: "99999999-9999-4999-8999-999999999991", role_key: "assignee", label: "Assignee", relationship_type: assignedPerson, required: true, display_slot: 1, version: 1 },
        { id: "99999999-9999-4999-8999-999999999992", role_key: "project", label: "Project", relationship_type: assignedTo, required: true, display_slot: 2, version: 1 },
      ],
    }
    const relType = (r: typeof assignedPerson, target: NodeType) => ({
      ...r,
      description: null,
      color: null,
      forward_label: r.label.toLowerCase(),
      inverse_label: "has assignment",
      is_symmetric: false,
      allow_self_loop: false,
      context_types: null,
      max_per_source: null,
      max_per_target: null,
      cardinality_scope: "global",
      duplicate_policy: "flag_overlapping",
      distribution_default: "standard",
      source_types: [ref(assignment)],
      target_types: [ref(target)],
      archived_at: null,
      version: 1,
    })
    const FDE = "00000000-0000-4000-8000-0000000000f1"
    const EDU = "00000000-0000-4000-8000-0000000000e1"
    const fetchMock = setup("editor", () => ({ items: [], next_cursor: null }))
    fetchMock.mockImplementation(async (request) => {
      const url = new URL(request.url)
      if (request.method === "POST")
        return jsonResponse({ id: "99999999-9999-4999-8999-999999999999", is_draft: false, saved_as_draft: false, display_name: "Demo FDE A – Education Ontology" }, 201)
      if (url.pathname.endsWith("/node-types")) return jsonResponse([person, project, assignment])
      if (url.pathname.endsWith("/relationship-types")) return jsonResponse([relType(assignedPerson, person), relType(assignedTo, project)])
      if (url.pathname === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role: "editor", version: 1 })
      if (url.pathname.endsWith("/nodes")) {
        const t = url.searchParams.get("type")
        const q = url.searchParams.get("q")
        if (t === "person" && q)
          return jsonResponse({ items: [summary(1, { id: FDE, display_name: "Demo FDE A", type: ref(person), distribution: "internal_only" })], next_cursor: null })
        if (t === "project" && q)
          return jsonResponse({ items: [summary(2, { id: EDU, display_name: "Education Ontology", type: ref(project) })], next_cursor: null })
        return jsonResponse({ items: [], next_cursor: null })
      }
      return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
    })
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /new entity/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("combobox", { name: /type/i }))
    await user.click(await screen.findByRole("option", { name: "Assignment" }))
    const name = within(dialog).getByRole("textbox", { name: /display name/i })
    expect(name).not.toHaveAttribute("aria-required")
    expect(within(dialog).getByText("Leave blank to name it after its participants")).toBeInTheDocument()

    const participants = within(dialog).getByRole("group", { name: "Participants" })
    await user.type(await within(participants).findByRole("searchbox", { name: "Search Person entities for Assignee" }), "Demo")
    await user.click(await within(participants).findByRole("button", { name: /Demo FDE A/ }))
    await user.type(within(participants).getByRole("searchbox", { name: "Search Project entities for Project" }), "Edu")
    await user.click(await within(participants).findByRole("button", { name: /Education Ontology/ }))
    expect(within(participants).getByRole("button", { name: "Clear Assignee Demo FDE A" })).toBeInTheDocument()
    // The derived name comes from an Internal Only participant: predicted inline, decided by the server.
    const hint = "This entity will be Internal Only because its name comes from an Internal Only participant."
    expect(within(dialog).getByText(hint)).toBeInTheDocument()
    await user.type(name, "Synthetic Named Assignment")
    expect(within(dialog).queryByText(hint)).not.toBeInTheDocument()
    await user.clear(name)
    expect(within(dialog).getByText(hint)).toBeInTheDocument()
    const searches = nodeCalls(fetchMock).filter((u) => u.searchParams.get("q"))
    expect(searches.map((u) => u.searchParams.get("type"))).toEqual(expect.arrayContaining(["person", "project"]))

    await user.click(within(dialog).getByRole("button", { name: /^save$/i }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({
      node_type_key: "assignment",
      properties: {},
      mode: "active",
      participants: [
        { role_key: "assignee", node_id: FDE },
        { role_key: "project", node_id: EDU },
      ],
    })
  })
})
