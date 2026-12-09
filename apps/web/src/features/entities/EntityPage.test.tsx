import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Node, NodeType, Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { EntityPage } from "./EntityPage"

const WS = "33333333-3333-4333-8333-333333333333"
const NODE_ID = "99999999-9999-4999-8999-999999999999"
const TYPE_ID = "66666666-6666-4666-8666-666666666666"

function def(key: string, label: string, datatype: string, extra: Record<string, unknown> = {}) {
  return {
    id: `7777777${key.length}-7777-4777-8777-777777777777`,
    key,
    label,
    description: null,
    datatype,
    required_for_complete: false,
    is_personal_data: false,
    distribution_default: "standard" as const,
    default_value: null,
    options: [],
    constraints: {},
    display_order: 1,
    version: 1,
    ...extra,
  }
}

const nodeType: NodeType = {
  id: TYPE_ID,
  key: "organisation",
  label: "Organisation",
  description: null,
  icon: null,
  icon_unrecognised: false,
  distribution_default: "standard",
  color: null,
  archived_at: null,
  version: 1,
  properties: [
    def("alpha", "Alpha", "short_text"),
    def("beta", "Beta", "short_text"),
    def("gamma", "Gamma", "short_text"),
    def("delta", "Delta", "number"),
    def("sector", "Sector", "single_select", {
      options: [
        { key: "energy", label: "Energy", order: 1, deprecated: false },
        { key: "legacy", label: "Legacy", order: 2, deprecated: true },
      ],
    }),
  ],
}

function node(overrides: Partial<Node> = {}): Node {
  return {
    id: NODE_ID,
    type: { id: TYPE_ID, key: "organisation", label: "Organisation" },
    display_name: "Synthetic Org",
    is_draft: false,
    lifecycle: "active",
    version: 4,
    claim: {
      asserted_by: "11111111-1111-4111-8111-111111111111",
      claim_type: "fact",
      distribution: "normal",
      lifecycle: "active",
      origin: "manual",
      recorded_at: "2026-01-01T00:00:00Z",
      verification: "unverified",
    },
    properties: {
      beta: { id: "a1", state: "empty", version: 1, conformance: "ok" },
      gamma: { id: "a2", state: "none", version: 1, conformance: "ok" },
      delta: { id: "a3", state: "value", value: "12.5", version: 1, conformance: "ok" },
      sector: { id: "a4", state: "value", value: "legacy", version: 1, conformance: "ok", deprecated_option: true },
    },
    missing_required: [],
    saved_as_draft: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  }
}

function workspace(role: Workspace["role"]): Workspace {
  return { id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role, version: 1 }
}

function setup(role: Workspace["role"], handler?: (request: Request) => Response | undefined, current: Node = node()) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const custom = handler?.(request)
    if (custom) return custom
    const path = new URL(request.url).pathname
    if (path.endsWith("/node-types")) return jsonResponse([nodeType])
    if (path.endsWith("/relationships")) return jsonResponse([])
    if (path.endsWith(`/nodes/${NODE_ID}`) && request.method === "GET") return jsonResponse(current)
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse(workspace(role))
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("EntityPage", () => {
  it("shows Unknown, Empty and Not applicable distinctly", async () => {
    setup("editor")
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    expect(await screen.findByRole("heading", { name: "Synthetic Org" })).toBeInTheDocument()
    expect(within(screen.getByRole("group", { name: "Alpha" })).getByText("Unknown")).toBeInTheDocument()
    expect(within(screen.getByRole("group", { name: "Beta" })).getByText("Empty")).toBeInTheDocument()
    expect(within(screen.getByRole("group", { name: "Gamma" })).getByText("Not applicable")).toBeInTheDocument()
    expect(within(screen.getByRole("group", { name: "Delta" })).getByText("12.5")).toBeInTheDocument()
    const sector = within(screen.getByRole("group", { name: "Sector" }))
    expect(sector.getByText("Legacy")).toBeInTheDocument()
    expect(sector.getByText(/deprecated/i)).toBeInTheDocument()
  })

  it("incomplete banner lists only Unknown required fields, not Empty ones", async () => {
    const typed: NodeType = {
      ...nodeType,
      properties: [def("alpha", "Alpha", "short_text", { required_for_complete: true }), def("beta", "Beta", "short_text", { required_for_complete: true })],
    }
    setup(
      "editor",
      (request) => (new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([typed]) : undefined),
      node({ is_draft: true, properties: { beta: { id: "b1", state: "empty", version: 1, conformance: "ok" } } }),
    )
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    const banner = await screen.findByText(/still needs/i)
    expect(banner).toHaveTextContent("still needs Alpha.")
    expect(banner).not.toHaveTextContent("Beta")
  })

  it("renders https URLs as safe links and unsafe ones as plain text", async () => {
    const typed: NodeType = { ...nodeType, properties: [def("site", "Site", "url"), def("other", "Other", "url")] }
    setup(
      "viewer",
      (request) => (new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([typed]) : undefined),
      node({
        properties: {
          site: { id: "u1", state: "value", value: "https://example.test/a", version: 1, conformance: "ok" },
          other: { id: "u2", state: "value", value: "javascript:alert(1)", version: 1, conformance: "ok" },
        },
      }),
    )
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    const link = await screen.findByRole("link", { name: "https://example.test/a" })
    expect(link).toHaveAttribute("rel", "noopener noreferrer")
    const other = within(screen.getByRole("group", { name: "Other" }))
    expect(other.getByText("javascript:alert(1)")).toBeInTheDocument()
    expect(other.queryByRole("link")).not.toBeInTheDocument()
  })

  it("keeps input on version conflict", async () => {
    const user = userEvent.setup()
    let patches = 0
    let reloaded = false
    const fetchMock = setup("editor", (request) => {
      if (request.method === "PATCH") {
        patches += 1
        if (patches === 1) return jsonResponse({ type: "version_conflict", title: "Conflict", status: 409 }, 409)
        return jsonResponse(node({ version: 6 }))
      }
      if (request.method === "GET" && request.url.endsWith(`/nodes/${NODE_ID}`) && reloaded) return jsonResponse(node({ version: 5 }))
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    const alpha = screen.getByRole("textbox", { name: "Alpha" })
    await user.type(alpha, "My unsaved note")
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    expect(await screen.findByRole("alert")).toHaveTextContent(/changed while you were working/i)
    const patch = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0]
    expect(patch.headers.get("If-Match")).toBe('"4"')
    // only changed properties are sent; the untouched deprecated option is not re-submitted
    expect(await patch.clone().json()).toEqual({ properties: { alpha: { state: "value", value: "My unsaved note" } } , mode: "active" })
    expect(screen.getByRole("textbox", { name: "Alpha" })).toHaveValue("My unsaved note")

    reloaded = true
    const getsBefore = fetchMock.mock.calls.filter(([r]) => r.method === "GET" && r.url.endsWith(`/nodes/${NODE_ID}`)).length
    await user.click(screen.getByRole("button", { name: /reload latest/i }))
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([r]) => r.method === "GET" && r.url.endsWith(`/nodes/${NODE_ID}`)).length).toBeGreaterThan(getsBefore),
    )
    expect(screen.getByRole("textbox", { name: "Alpha" })).toHaveValue("My unsaved note")
    expect(patches).toBe(1)

    await user.click(screen.getByRole("button", { name: /^save$/i }))
    await waitFor(() => expect(patches).toBe(2))
    const second = fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")[1][0]
    expect(second.headers.get("If-Match")).toBe('"5"')
    expect(await second.clone().json()).toEqual({ properties: { alpha: { state: "value", value: "My unsaved note" } } , mode: "active" })
  })

  it("shows the personal-data reminder on a personal long_text field", async () => {
    const user = userEvent.setup()
    const typed: NodeType = { ...nodeType, properties: [def("notes", "Notes", "long_text", { is_personal_data: true }), def("alpha", "Alpha", "short_text")] }
    setup("editor", (request) => (new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([typed]) : undefined))
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    const notes = screen.getByRole("textbox", { name: "Notes" })
    expect(notes).toHaveAccessibleDescription(/Only enter information appropriate for every workspace member\./)
    expect(screen.getAllByText(/Only enter information appropriate for every workspace member\./)).toHaveLength(1)
  })

  it("clears a server field error once the user edits that field", async () => {
    const user = userEvent.setup()
    setup("editor", (request) => {
      if (request.method === "PATCH")
        return jsonResponse(
          { type: "validation_failed", title: "Validation failed", status: 422, errors: [{ loc: ["properties", "alpha"], code: "too_long", msg: "Alpha is too long for this field." }] },
          422,
        )
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    await user.type(screen.getByRole("textbox", { name: "Alpha" }), "x")
    await user.click(screen.getByRole("button", { name: /^save$/i }))
    const alpha = screen.getByRole("textbox", { name: "Alpha" })
    await waitFor(() => expect(alpha).toBeInvalid())
    await user.type(alpha, "y")
    expect(alpha).toBeValid()
    expect(screen.queryByText(/This is too long\./)).not.toBeInTheDocument()
  })

  describe("page states", () => {
    it("shows permission denied on 403", async () => {
      setup("editor", (r) => (r.method === "GET" && r.url.endsWith(`/nodes/${NODE_ID}`) ? jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403 }, 403) : undefined))
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByRole("heading", { name: /can't view this entity/i })).toBeInTheDocument()
    })

    it("shows an error with a working Retry on 500", async () => {
      const user = userEvent.setup()
      let fail = true
      const fetchMock = setup("editor", (r) =>
        fail && r.method === "GET" && r.url.endsWith(`/nodes/${NODE_ID}`) ? jsonResponse({ type: "internal_error", title: "Boom", status: 500 }, 500) : undefined,
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /retry/i }))
      const before = fetchMock.mock.calls.filter(([r]) => r.url.endsWith(`/nodes/${NODE_ID}`)).length
      fail = false
      await user.click(screen.queryByRole("button", { name: /retry/i }) ?? (await screen.findByRole("button", { name: /retry/i })))
      expect(before).toBeGreaterThan(1)
      expect(await screen.findByRole("heading", { name: "Synthetic Org" })).toBeInTheDocument()
    })

    it("shows a loading state while fetching", async () => {
      setup("editor", (r) => (r.method === "GET" && r.url.endsWith(`/nodes/${NODE_ID}`) ? new Promise<Response>(() => {}) as unknown as Response : undefined))
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByRole("status", { name: "Loading" })).toBeInTheDocument()
    })
  })

  it("viewer sees no edit controls", async () => {
    setup("viewer")
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    expect(await screen.findByRole("heading", { name: "Synthetic Org" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^edit$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /set unknown|options/i })).not.toBeInTheDocument()
  })

  it("server field errors map onto fields", async () => {
    const user = userEvent.setup()
    setup("editor", (request) => {
      if (request.method === "PATCH")
        return jsonResponse(
          {
            type: "validation_failed",
            title: "Validation failed",
            status: 422,
            errors: [
              { loc: ["properties", "alpha"], code: "too_long", msg: "Alpha is too long for this field." },
              { loc: ["display_name"], code: "too_long", msg: "Name is too long." },
            ],
          },
          422,
        )
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    await user.type(screen.getByRole("textbox", { name: "Alpha" }), "x")
    await user.type(screen.getByRole("textbox", { name: /^name/i }), "!")
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    const alpha = await screen.findByRole("textbox", { name: "Alpha" })
    await waitFor(() => expect(alpha).toHaveAccessibleDescription(/This is too long\./))
    expect(alpha).toBeInvalid()
    expect(screen.getByRole("textbox", { name: /^name/i })).toHaveAccessibleDescription(/This is too long\./)
  })

  it("rejects a locale number locally and never sends it", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("editor")
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    const delta = screen.getByRole("textbox", { name: "Delta" })
    await user.clear(delta)
    await user.type(delta, "1,5")
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    expect(delta).toBeInvalid()
    expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(false)
  })

  it("sets a property to Not applicable from the field menu", async () => {
    const user = userEvent.setup()
    const fetchMock = setup("editor", (request) => {
      if (request.method === "PATCH") return jsonResponse(node())
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    await user.click(screen.getByRole("button", { name: /value state of alpha/i }))
    await user.click(await screen.findByRole("menuitem", { name: /not applicable/i }))
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
    const patch = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0]
    expect(await patch.clone().json()).toEqual({ properties: { alpha: { state: "none" } } , mode: "active" })
  })

  it("saves a multi-select that keeps a stored deprecated option while adding a new one", async () => {
    const user = userEvent.setup()
    const typed: NodeType = {
      ...nodeType,
      properties: [
        def("tags", "Tags", "multi_select", {
          options: [
            { key: "energy", label: "Energy", order: 1, deprecated: false },
            { key: "legacy", label: "Legacy", order: 2, deprecated: true },
          ],
        }),
      ],
    }
    const fetchMock = setup(
      "editor",
      (request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith("/node-types")) return jsonResponse([typed])
        if (request.method === "PATCH") return jsonResponse(node())
      },
      node({ properties: { tags: { id: "t1", state: "value", value: ["legacy"], version: 1, conformance: "ok", deprecated_option: true } } }),
    )
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    await user.click(screen.getByRole("checkbox", { name: /^Energy/ }))
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
    const patch = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0]
    expect(await patch.clone().json()).toEqual({ properties: { tags: { state: "value", value: ["legacy", "energy"] } } , mode: "active" })
  })

  it("archived entity is read-only until restored", async () => {
    setup("editor", undefined, node({ lifecycle: "archived" }))
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    expect(await screen.findByRole("heading", { name: "Synthetic Org" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^edit$/i })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /restore/i })).toBeInTheDocument()
  })

  it("shows not found for a missing entity", async () => {
    setup("editor", (request) => {
      if (request.url.endsWith(`/nodes/${NODE_ID}`)) return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    expect(await screen.findByRole("heading", { name: /not found/i })).toBeInTheDocument()
  })
})
