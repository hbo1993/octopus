import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeSummary, NodeType, Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { EntitiesPage } from "./EntitiesPage"

const WS = "33333333-3333-4333-8333-333333333333"

function type(key: string, label: string, properties: NodeType["properties"] = []): NodeType {
  return {
    id: `6666666${key.length}-6666-4666-8666-666666666666`,
    key,
    label,
    description: null,
    icon: null,
    color: null,
    archived_at: null,
    version: 1,
    properties,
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
    lifecycle: "active",
    version: 1,
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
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
  it("list filters by type and search", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("editor", () => ({ items: [summary(1, { is_draft: true })], next_cursor: null }))
    await renderWithProviders(<EntitiesPage workspaceId={WS} />, { queryClient: createTestQueryClient() })

    expect(await screen.findByRole("link", { name: "Synthetic Org 1" })).toBeInTheDocument()
    expect(screen.getByText("Incomplete")).toBeInTheDocument()

    await user.click(screen.getByRole("combobox", { name: /type/i }))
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
    await user.click(within(dialog).getByRole("button", { name: /create entity/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const post = fetchMock.mock.calls.find(([r]) => r.method === "POST")![0]
    expect(await post.clone().json()).toEqual({ node_type_key: "organisation", display_name: "Synthetic Org New", properties: { region: { state: "value", value: "Nordics" } } })
  })
})
