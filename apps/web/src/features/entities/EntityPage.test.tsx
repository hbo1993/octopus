import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Node, NodeType, Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { EntityPage } from "./EntityPage"
import { CLAIM, claim } from "@/test/claims"
import { EVIDENCE_GUIDANCE } from "@/features/claims/labels"

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast: toastMock }))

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
    is_temporal: false,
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
  is_association: false,
  is_context_capable: false,
  distribution_default: "standard",
  color: null,
  archived_at: null,
  version: 1,
  participants: [],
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
    distribution: "standard",
    version: 4,
    properties: {
      beta: { id: "a1", state: "empty", version: 1, conformance: "ok", claim: CLAIM },
      gamma: { id: "a2", state: "none", version: 1, conformance: "ok", claim: CLAIM },
      delta: { id: "a3", state: "value", value: "12.5", version: 1, conformance: "ok", claim: CLAIM },
      sector: { id: "a4", state: "value", value: "legacy", version: 1, conformance: "ok", claim: CLAIM, deprecated_option: true },
    },
    missing_required: [],
    saved_as_draft: false,
    aliases: [],
    participants: [],
    missing_participants: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
    // Like the server: an Internal Only record is effectively Internal Only.
    claim: overrides.claim ?? claim({ distribution: overrides.distribution ?? "standard" }),
  }
}

const LEAD_ID = "12121212-1212-4121-8121-121212121212"
const GONE_ID = "13131313-1313-4131-8131-131313131313"
const MEMBERS = [
  { user_id: LEAD_ID, display_name: "Synthetic Lead", email: "lead@synthetic.test", role: "editor", added_at: "2026-01-01T00:00:00Z" },
]

function workspace(role: Workspace["role"]): Workspace {
  return { id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role, version: 1 }
}

function setup(role: Workspace["role"], handler?: (request: Request) => Response | undefined, current: Node = node()) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const custom = handler?.(request)
    if (custom) return custom
    const path = new URL(request.url).pathname
    if (path.endsWith("/evidence") && request.method === "GET") return jsonResponse({ items: [], truncated: false })
    if (path.endsWith("/groups")) return jsonResponse([])
    if (path.endsWith("/node-types")) return jsonResponse([nodeType])
    if (path.endsWith("/relationships")) return jsonResponse([])
    if (path.endsWith("/members")) return jsonResponse(MEMBERS)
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

  it("opens claim details per property value and changes them with the node's version", async () => {
    const fetchMock = setup("editor", (request) =>
      request.method === "PATCH" && new URL(request.url).pathname.includes("/claims/")
        ? jsonResponse({ claim: { ...CLAIM, verification: "verified" }, owner_version: 5 })
        : undefined,
    )
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("heading", { name: "Synthetic Org" })
    // Unknown has no stored value, so no claim and no [i].
    expect(within(screen.getByRole("group", { name: "Alpha" })).queryByRole("button", { name: /Claim details/ })).not.toBeInTheDocument()
    const toggle = within(screen.getByRole("group", { name: "Delta" })).getByRole("button", { name: "Claim details for Delta" })
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    const region = screen.getByRole("region", { name: "Claim details for Delta" })
    expect(toggle).toHaveAttribute("aria-controls", region.id)
    await userEvent.click(within(region).getByRole("button", { name: "Verify" }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
    const [request] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
    expect(new URL(request.url).pathname).toBe(`/api/v1/workspaces/${WS}/claims/property_value/a3`)
    expect(request.headers.get("If-Match")).toBe('"4"')
    // The entity's own claim has its own [i] in the header.
    await userEvent.click(screen.getByRole("button", { name: "Claim details for Synthetic Org" }))
    expect(screen.getByRole("region", { name: "Claim details for Synthetic Org" })).toHaveTextContent("Last confirmed: Never")
  })

  it("attach evidence from a property's claim detail", async () => {
    const user = userEvent.setup()
    let attached = false
    const item = {
      id: "e1111111-1111-4111-8111-111111111111",
      link_id: "l1111111-1111-4111-8111-111111111111",
      target: { kind: "property_value", id: "a3", property_key: "delta", lifecycle: "active" },
      source_type: "meeting_record",
      title: "Steering committee 3",
      body: null,
      reference: null,
      observed_on: "2026-11-20",
      distribution: "internal_only",
      author: { id: "11111111-1111-4111-8111-111111111111", display_name: "Synthetic Editor" },
      created_at: "2026-12-01T09:00:00Z",
      version: 1,
    }
    const internal = claim({ distribution: "internal_only" })
    const current = () =>
      node({
        properties: {
          ...node().properties,
          delta: { id: "a3", state: "value", value: "12.5", version: 1, conformance: "ok", claim: { ...internal, evidence_count: attached ? 1 : 0 } },
        },
      })
    const fetchMock = setup("editor", (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith(`/nodes/${NODE_ID}/evidence`)) return jsonResponse({ items: attached ? [item] : [], truncated: false })
      if (path.endsWith(`/nodes/${NODE_ID}`) && request.method === "GET") return jsonResponse(current())
      if (path.endsWith("/evidence") && request.method === "POST") {
        attached = true
        return jsonResponse(item, 201)
      }
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("heading", { name: "Synthetic Org" })
    expect(await screen.findByRole("heading", { name: "Evidence (0)" })).toBeInTheDocument()
    await user.click(within(screen.getByRole("group", { name: "Delta" })).getByRole("button", { name: "Claim details for Delta" }))
    const region = screen.getByRole("region", { name: "Claim details for Delta" })
    expect(await within(region).findByText("Evidence (0)")).toBeInTheDocument()
    await user.click(within(region).getByRole("button", { name: "Attach evidence…" }))

    const dialog = await screen.findByRole("dialog", { name: "Attach evidence to Delta" })
    expect(within(dialog).getByText(EVIDENCE_GUIDANCE)).toBeInTheDocument()
    const source = within(dialog).getByRole("combobox", { name: "Source" })
    const title = within(dialog).getByRole("textbox", { name: "Title" })
    const text = within(dialog).getByRole("textbox", { name: "Text" })
    expect(text.tagName).toBe("TEXTAREA")
    const reference = within(dialog).getByRole("textbox", { name: "Reference" })
    const observed = within(dialog).getByLabelText("Observed on")
    expect(within(dialog).getByRole("checkbox", { name: "Internal only" })).toBeChecked()
    const save = within(dialog).getByRole("button", { name: "Save" })
    expect(save).toBeDisabled()
    await user.type(reference, "  ")
    await user.type(text, " ")
    expect(save).toBeDisabled()
    await user.clear(reference)
    await user.clear(text)
    await user.selectOptions(source, "Meeting record")
    await user.type(title, "Steering committee 3")
    await user.type(observed, "2026-11-20")
    expect(save).toBeEnabled()
    await user.click(save)

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(new URL(post.url).pathname).toBe(`/api/v1/workspaces/${WS}/evidence`)
    expect(await post.clone().json()).toEqual({
      target: { kind: "property_value", id: "a3" },
      source_type: "meeting_record",
      title: "Steering committee 3",
      observed_on: "2026-11-20",
    })
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Attach evidence to Delta" })).not.toBeInTheDocument())
    expect(await within(region).findByText("Evidence (1)")).toBeInTheDocument()
    expect(within(region).getByText("Steering committee 3")).toBeInTheDocument()
    const section = screen.getByRole("region", { name: "Evidence (1)" })
    expect(within(section).getByText("Steering committee 3")).toBeInTheDocument()
    expect(within(section).getByText("on Delta")).toBeInTheDocument()
  })

  it("viewers see claim details without actions", async () => {
    setup("viewer")
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("heading", { name: "Synthetic Org" })
    await userEvent.click(within(screen.getByRole("group", { name: "Delta" })).getByRole("button", { name: "Claim details for Delta" }))
    const region = screen.getByRole("region", { name: "Claim details for Delta" })
    expect(region).toHaveTextContent("Unverified")
    expect(within(region).queryAllByRole("button")).toEqual([])
  })

  it("incomplete banner lists only Unknown required fields, not Empty ones", async () => {
    const typed: NodeType = {
      ...nodeType,
      properties: [def("alpha", "Alpha", "short_text", { required_for_complete: true }), def("beta", "Beta", "short_text", { required_for_complete: true })],
    }
    setup(
      "editor",
      (request) => (new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([typed]) : undefined),
      node({ is_draft: true, missing_required: ["alpha"], properties: { beta: { id: "b1", state: "empty", version: 1, conformance: "ok", claim: CLAIM } } }),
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
          site: { id: "u1", state: "value", value: "https://example.test/a", version: 1, conformance: "ok", claim: CLAIM },
          other: { id: "u2", state: "value", value: "javascript:alert(1)", version: 1, conformance: "ok", claim: CLAIM },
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

  it("shows aliases as also known as", async () => {
    setup("viewer", undefined, node({ aliases: ["S. Org", "Synth Org"] }))
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("heading", { name: "Synthetic Org" })
    expect(screen.getByText("Also known as")).toBeInTheDocument()
    expect(screen.getByText("S. Org, Synth Org")).toBeInTheDocument()
  })

  it("entity page shows the Internal only tag and can mark a record Internal only", async () => {
    const user = userEvent.setup()
    const KEEP = "Only an administrator can change this back to Standard."
    let current = node()
    const fetchMock = setup("editor", (request) => {
      const path = new URL(request.url).pathname
      if (request.method === "PATCH") {
        current = node({ distribution: "internal_only", version: 5 })
        return jsonResponse(current)
      }
      if (path.endsWith(`/nodes/${NODE_ID}`) && request.method === "GET") return jsonResponse(current)
    })
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("heading", { name: "Synthetic Org" })
    expect(screen.queryByText("Internal only")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /^edit$/i }))
    const box = screen.getByRole("checkbox", { name: /internal only/i })
    expect(box).not.toBeChecked()
    expect(box).toBeEnabled()
    await user.click(box)
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
    const patch = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0]
    expect(await patch.clone().json()).toEqual({ mode: "active", distribution: "internal_only" })
    expect(patch.headers.get("If-Match")).toBe('"4"')

    const tag = await screen.findByText("Internal only")
    expect(tag.closest("[data-slot=internal-only-tag]")).not.toBeNull()
    expect(document.body.textContent).not.toMatch(/private|restricted|secure/i)

    await user.click(screen.getByRole("button", { name: /^edit$/i }))
    const locked = screen.getByRole("checkbox", { name: /internal only/i })
    expect(locked).toBeChecked()
    expect(locked).toBeDisabled()
    expect(locked).toHaveAccessibleDescription(expect.stringContaining(KEEP))
  })

  it("viewer sees the Internal only tag", async () => {
    setup("viewer", undefined, node({ distribution: "internal_only" }))
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    await screen.findByRole("heading", { name: "Synthetic Org" })
    expect(screen.getByText("Internal only")).toBeInTheDocument()
  })

  it("edits aliases and maps duplicate_alias to the alias field", async () => {
    const user = userEvent.setup()
    const DUP = "This alias repeats the name or another alias."
    const fetchMock = setup(
      "editor",
      (request) => {
        if (request.method === "PATCH")
          return jsonResponse(
            { type: "validation_failed", title: "Validation failed", status: 422, errors: [{ loc: ["aliases", 1], code: "duplicate_alias", msg: DUP }] },
            422,
          )
      },
      node({ aliases: ["S. Org"] }),
    )
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

    await user.click(await screen.findByRole("button", { name: /^edit$/i }))
    expect(screen.getByRole("button", { name: "Remove alias S. Org" })).toBeInTheDocument()
    await user.type(screen.getByRole("textbox", { name: /add alias/i }), "synthetic   org{Enter}")
    await user.click(screen.getByRole("button", { name: /^save$/i }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
    const patch = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0]
    expect(await patch.clone().json()).toEqual({ mode: "active", aliases: ["S. Org", "synthetic   org"] })
    const item = await screen.findByRole("listitem", { name: "synthetic org" }) // accessible names collapse spaces
    await waitFor(() => expect(item).toHaveAccessibleDescription(DUP))
    // Removing the offending alias clears the stale server error.
    await user.click(screen.getByRole("button", { name: "Remove alias synthetic org" }))
    expect(screen.queryByText(DUP)).not.toBeInTheDocument()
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
      node({ properties: { tags: { id: "t1", state: "value", value: ["legacy"], version: 1, conformance: "ok", claim: CLAIM, deprecated_option: true } } }),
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
  describe("M1.3 archive cascade and delete with preview", () => {
    const FP1 = "a".repeat(64)
    const FP2 = "b".repeat(64)

    function rel(id: string, label: string, other: string, lifecycle = "active") {
      return {
        id,
        relationship_type: { id: "rt-1", key: "works_with" },
        label,
        direction: "outgoing" as const,
        other: { id: `o-${id}`, display_name: other, type: { id: TYPE_ID, key: "organisation", label: "Organisation", color: null } },
        lifecycle,
        version: 1,
      }
    }

    function impact(overrides: Record<string, unknown> = {}) {
      return {
        node_id: NODE_ID,
        version: 4,
        relationship_count: 3,
        active_relationship_count: 2,
        context_relationship_count: 0,
        evidence_count: 0,
        evidence: [],
        fingerprint: FP1,
        relationships: [
          rel("r1", "works with", "Synthetic Alpha"),
          rel("r2", "reports to", "Synthetic Beta"),
          rel("r3", "advises", "Synthetic Gamma", "archived"),
        ],
        ...overrides,
      }
    }

    const impactPath = `/nodes/${NODE_ID}/impact`

    it("archive dialog states the cascade count", async () => {
      setup(
        "editor",
        (request) => (new URL(request.url).pathname.endsWith(impactPath) ? jsonResponse(impact()) : undefined),
        node({ display_name: "Demo PM" }),
      )
      const user = userEvent.setup()
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^archive$/i }))
      const dialog = await screen.findByRole("alertdialog")
      expect(await within(dialog).findByRole("heading", { name: "Archive Demo PM and its 2 relationships?" })).toBeInTheDocument()
    })

    it("delete dialog lists incident relationships and sends the fingerprint", async () => {
      const fetchMock = setup("editor", (request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith(impactPath)) return jsonResponse(impact())
        if (path.endsWith(`/nodes/${NODE_ID}/delete`))
          return jsonResponse({ id: NODE_ID, deleted_relationship_ids: ["r1", "r2", "r3"] })
      })
      const user = userEvent.setup()
      const { router } = await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, {
        queryClient: createTestQueryClient(),
      })
      await user.click(await screen.findByRole("button", { name: /^delete$/i }))
      const dialog = await screen.findByRole("alertdialog")
      expect(await within(dialog).findByText("works with Synthetic Alpha")).toBeInTheDocument()
      expect(within(dialog).getByText("reports to Synthetic Beta")).toBeInTheDocument()
      expect(within(dialog).getByText("advises Synthetic Gamma")).toBeInTheDocument()
      expect(within(dialog).getByText("Evidence: none recorded")).toBeInTheDocument()
      const confirm = within(dialog).getByRole("button", { name: "Delete entity and 3 relationships" })
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus()

      await user.click(confirm)
      await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${WS}/entities`))
      const post = fetchMock.mock.calls.find(([r]) => r.method === "POST" && r.url.endsWith("/delete"))![0]
      expect(await post.clone().json()).toEqual({ confirm_fingerprint: FP1 })
      expect(post.headers.get("if-match")).toBe('"4"')
      expect(toastMock.success).toHaveBeenCalledWith("Synthetic Org deleted")
    })

    it("refreshes the preview on preview_stale", async () => {
      let impactCalls = 0
      const fetchMock = setup("editor", (request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith(impactPath)) {
          impactCalls += 1
          return jsonResponse(
            impactCalls === 1
              ? impact()
              : impact({ fingerprint: FP2, relationship_count: 4, relationships: [...impact().relationships, rel("r4", "funds", "Synthetic Delta")] }),
          )
        }
        if (path.endsWith(`/nodes/${NODE_ID}/delete`))
          return jsonResponse({ type: "confirmation_required", title: "Confirmation required", status: 409, code: "preview_stale" }, 409)
      })
      const user = userEvent.setup()
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^delete$/i }))
      const dialog = await screen.findByRole("alertdialog")
      await user.click(await within(dialog).findByRole("button", { name: "Delete entity and 3 relationships" }))

      const notice = await within(dialog).findByText("This entity changed since the preview. Review the updated list.")
      // A polite status, not an alert: nothing failed, the list was refreshed for review.
      expect(notice.closest('[role="status"]')).not.toBeNull()
      expect(notice.closest('[role="alert"]')).toBeNull()
      expect(await within(dialog).findByText("funds Synthetic Delta")).toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: "Delete entity and 4 relationships" })).toBeInTheDocument()
      expect(impactCalls).toBe(2)
      expect(fetchMock.mock.calls.filter(([r]) => r.url.endsWith("/delete"))).toHaveLength(1)
    })

    it("delete dialog shows an empty list and an error state", async () => {
      let fail = true
      setup("editor", (request) => {
        if (new URL(request.url).pathname.endsWith(impactPath)) {
          if (fail) return jsonResponse({ type: "about:blank", title: "Boom", status: 500 }, 500)
          return jsonResponse(impact({ relationship_count: 0, active_relationship_count: 0, relationships: [] }))
        }
      })
      const user = userEvent.setup()
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^delete$/i }))
      const dialog = await screen.findByRole("alertdialog")
      expect(await within(dialog).findByRole("alert")).toBeInTheDocument()
      expect(within(dialog).queryByRole("button", { name: /^delete entity/i })).not.toBeInTheDocument()
      fail = false
      await user.click(within(dialog).getByRole("button", { name: /try again/i }))
      expect(await within(dialog).findByText("No relationships.")).toBeInTheDocument()
      expect(within(dialog).getByRole("button", { name: "Delete entity" })).toBeInTheDocument()
    })

    it("delete dialog lists evidence", async () => {
      const summary = (id: string, title: string | null, source_type = "note") => ({
        id,
        source_type,
        title,
        target: { kind: "node", id: NODE_ID, property_key: null, lifecycle: "active" },
      })
      setup("editor", (request) =>
        new URL(request.url).pathname.endsWith(impactPath)
          ? jsonResponse(impact({ evidence_count: 2, evidence: [summary("e1", "Synthetic minutes"), summary("e2", null, "link")] }))
          : undefined,
      )
      const user = userEvent.setup()
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^delete$/i }))
      const dialog = await screen.findByRole("alertdialog")
      expect(await within(dialog).findByText("Evidence: 2 items, deleted with it")).toBeInTheDocument()
      const list = within(dialog).getByRole("list", { name: "Evidence to delete" })
      expect(within(list).getByText("Synthetic minutes")).toBeInTheDocument()
      expect(within(list).getByText("Link (untitled)")).toBeInTheDocument()
    })

    it("delete entity explains context use", async () => {
      const fetchMock = setup("editor", (request) =>
        new URL(request.url).pathname.endsWith(impactPath) ? jsonResponse(impact({ context_relationship_count: 2 })) : undefined,
      )
      const user = userEvent.setup()
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^delete$/i }))
      const dialog = await screen.findByRole("alertdialog")
      expect(
        await within(dialog).findByText("This entity is the context of 2 relationships. Change or delete them first."),
      ).toBeInTheDocument()
      const confirm = within(dialog).getByRole("button", { name: "Delete entity and 3 relationships" })
      expect(confirm).toBeDisabled()
      await user.click(confirm)
      expect(fetchMock.mock.calls.filter(([r]) => r.url.endsWith("/delete"))).toHaveLength(0)
    })

    it("viewer sees no delete or archive action", async () => {
      setup("viewer")
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByRole("heading", { name: "Synthetic Org" })).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /archive|restore/i })).not.toBeInTheDocument()
    })
  })
  describe("M1.2 datatypes and save modes", () => {
    const budgetType: NodeType = {
      ...nodeType,
      properties: [
        def("budget", "Budget", "money", { required_for_complete: true, constraints: { currencies: ["CHF", "EUR"] } }),
        def("alpha", "Alpha", "short_text", { display_order: 2 }),
      ],
    }
    const withType = (typed: NodeType) => (request: Request) =>
      new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([typed]) : undefined
    const MISSING = "Budget is required for an active record. Fill it in or save as draft."

    it("shows missing required on save and offers save as draft", async () => {
      const user = userEvent.setup()
      const bodies: unknown[] = []
      const fetchMock = setup(
        "editor",
        (request) => {
          if (request.method === "PATCH") {
            const first = bodies.length === 0
            bodies.push(null)
            if (first)
              return jsonResponse(
                { type: "validation_failed", title: "Validation failed", status: 422, errors: [{ loc: ["properties", "budget"], code: "missing_required", msg: MISSING }] },
                422,
              )
            return jsonResponse(node({ is_draft: true, saved_as_draft: true, missing_required: ["budget"], version: 5 }))
          }
          return withType(budgetType)(request)
        },
        node({ is_draft: true, saved_as_draft: true, missing_required: ["budget"], properties: {} }),
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })

      await user.click(await screen.findByRole("button", { name: /^edit$/i }))
      await user.type(screen.getByRole("textbox", { name: "Alpha" }), "Kept note")
      await user.click(screen.getByRole("button", { name: /^save$/i }))

      const amount = screen.getByRole("textbox", { name: "Budget" })
      await waitFor(() => expect(amount).toHaveAccessibleDescription(MISSING))
      expect(amount).toBeInvalid()
      expect(screen.getByRole("textbox", { name: "Alpha" })).toHaveValue("Kept note")
      const patches = () => fetchMock.mock.calls.filter(([r]) => r.method === "PATCH").map(([r]) => r)
      expect(await patches()[0].clone().json()).toEqual({ mode: "active", properties: { alpha: { state: "value", value: "Kept note" } } })

      const asDraft = screen.getByRole("button", { name: /save as draft/i })
      expect(asDraft).toBeEnabled()
      await user.click(asDraft)
      await waitFor(() => expect(patches()).toHaveLength(2))
      expect(await patches()[1].clone().json()).toEqual({ mode: "draft", properties: { alpha: { state: "value", value: "Kept note" } } })
      expect(await screen.findByRole("button", { name: /^edit$/i })).toBeInTheDocument()
    })

    it("promotes a complete draft with Save even when nothing else changed", async () => {
      const user = userEvent.setup()
      const fetchMock = setup(
        "editor",
        (request) => (request.method === "PATCH" ? jsonResponse(node({ version: 5 })) : undefined),
        node({ is_draft: true, saved_as_draft: true }),
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^edit$/i }))
      await user.click(screen.getByRole("button", { name: /^save$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({ mode: "active" })
    })

    it("labels saved drafts and incomplete records differently", async () => {
      setup("viewer", withType(budgetType), node({ is_draft: true, saved_as_draft: false, missing_required: ["budget"] }))
      const first = await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByText("Incomplete (missing: Budget)")).toBeInTheDocument()
      expect(screen.queryByText("Draft")).not.toBeInTheDocument()
      first.unmount()

      setup("viewer", withType(budgetType), node({ is_draft: true, saved_as_draft: true, missing_required: [] }))
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      expect(await screen.findByText("Draft")).toBeInTheDocument()
      expect(screen.queryByText(/Incomplete/)).not.toBeInTheDocument()
    })

    it("money shows amount with currency code", async () => {
      setup(
        "viewer",
        withType(budgetType),
        node({ properties: { budget: { id: "m1", state: "value", value: { amount: "1250000", currency: "CHF" }, version: 1, conformance: "ok", claim: CLAIM } } }),
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      const budget = within(await screen.findByRole("group", { name: /^Budget/ }))
      expect(budget.getByText(/CHF$/).textContent!.replace(/[\s\u00a0\u202f',.]/g, "")).toBe("125000000CHF")
    })

    it("edits money with an amount and a currency limited to the allowlist", async () => {
      const user = userEvent.setup()
      const fetchMock = setup("editor", (request) => (request.method === "PATCH" ? jsonResponse(node()) : withType(budgetType)(request)))
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^edit$/i }))
      const currency = screen.getByRole("combobox", { name: /currency of budget/i })
      expect(Array.from(currency.querySelectorAll("option")).map((o) => o.value).filter(Boolean)).toEqual(["CHF", "EUR"])
      await user.type(screen.getByRole("textbox", { name: "Budget" }), "1250000.5")
      await user.selectOptions(currency, "EUR")
      await user.click(screen.getByRole("button", { name: /^save$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({
        mode: "active",
        properties: { budget: { state: "value", value: { amount: "1250000.5", currency: "EUR" } } },
      })
    })

    it("date range shows unknown and open distinctly", async () => {
      const typed: NodeType = { ...nodeType, properties: [def("period", "Period", "date_range"), def("window", "Window", "date_range", { display_order: 2 })] }
      setup(
        "viewer",
        withType(typed),
        node({
          properties: {
            period: { id: "d1", state: "value", value: { from: { date: "2026-03-01", precision: "month" }, to: { status: "open" } }, version: 1, conformance: "ok", claim: CLAIM },
            window: { id: "d2", state: "value", value: { from: { status: "unknown" }, to: { status: "unknown" } }, version: 1, conformance: "ok", claim: CLAIM },
          },
        }),
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      const period = await screen.findByRole("group", { name: "Period" })
      expect(period).toHaveTextContent("Mar 2026 – Open-ended")
      const windowGroup = screen.getByRole("group", { name: "Window" })
      expect(windowGroup).toHaveTextContent("Unknown start – Unknown end")
      expect(windowGroup).not.toHaveTextContent(/open/i)
    })

    it("edits a date range with an open end", async () => {
      const user = userEvent.setup()
      const typed: NodeType = { ...nodeType, properties: [def("period", "Period", "date_range")] }
      const fetchMock = setup("editor", (request) => (request.method === "PATCH" ? jsonResponse(node()) : withType(typed)(request)))
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^edit$/i }))
      const group = within(screen.getByRole("group", { name: "Period" }))
      await user.type(group.getByLabelText("Start date of Period"), "2026-03-15")
      await user.selectOptions(group.getByRole("combobox", { name: "Start precision of Period" }), "month")
      await user.selectOptions(group.getByRole("combobox", { name: "End of Period" }), "open")
      expect(group.queryByLabelText("End date of Period")).not.toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: /^save$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({
        mode: "active",
        properties: { period: { state: "value", value: { from: { date: "2026-03-01", precision: "month" }, to: { status: "open" } } } },
      })
    })

    it("temporal property shows and edits its validity", async () => {
      const typed: NodeType = {
        ...nodeType,
        properties: [def("title", "Title", "short_text", { is_temporal: true }), def("motto", "Motto", "short_text", { display_order: 2 })],
      }
      const stored = node({
        properties: {
          title: {
            id: "t1",
            state: "value",
            value: "Programme lead",
            version: 1,
            conformance: "ok", claim: CLAIM,
            validity: { from: { date: "2026-03-01", precision: "month" }, to: { status: "open" } },
          },
          motto: { id: "t2", state: "value", value: "Synthetic", version: 1, conformance: "ok", claim: CLAIM },
        },
      })
      const user = userEvent.setup()
      const fetchMock = setup("editor", (request) => (request.method === "PATCH" ? jsonResponse(stored) : withType(typed)(request)), stored)
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      const title = await screen.findByRole("group", { name: "Title" })
      expect(title).toHaveTextContent("Programme lead")
      expect(title).toHaveTextContent("Mar 2026 → open")
      expect(screen.getByRole("group", { name: "Motto" })).not.toHaveTextContent("→")

      await user.click(screen.getByRole("button", { name: /^edit$/i }))
      const dates = within(screen.getByRole("group", { name: "Title validity" }))
      expect(dates.getByRole("combobox", { name: "Start of Title validity" })).toHaveValue("date")
      expect(dates.getByRole("combobox", { name: "Start precision of Title validity" })).toHaveValue("month")
      expect(dates.getByRole("combobox", { name: "End of Title validity" })).toHaveValue("open")
      expect(screen.queryByRole("group", { name: "Motto validity" })).not.toBeInTheDocument()
      await user.selectOptions(dates.getByRole("combobox", { name: "End of Title validity" }), "date")
      await user.type(dates.getByLabelText("End date of Title validity"), "2026-06-30")
      await user.click(screen.getByRole("button", { name: /^save$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({
        mode: "active",
        property_validity: {
          title: { from: { date: "2026-03-01", precision: "month" }, to: { date: "2026-06-30", precision: "day" } },
        },
      })
    })

    it("renders former member flag", async () => {
      const typed: NodeType = { ...nodeType, properties: [def("owner", "Owner", "user_ref"), def("lead", "Lead", "user_ref", { display_order: 2 })] }
      setup(
        "viewer",
        withType(typed),
        node({
          properties: {
            owner: { id: "r1", state: "value", value: GONE_ID, version: 1, conformance: "ok", claim: CLAIM, former_member: true },
            lead: { id: "r2", state: "value", value: LEAD_ID, version: 1, conformance: "ok", claim: CLAIM },
          },
        }),
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      const owner = await screen.findByRole("group", { name: "Owner" })
      expect(within(owner).getByText("Former member")).toBeInTheDocument()
      expect(owner).not.toHaveTextContent(GONE_ID)
      expect(await within(screen.getByRole("group", { name: "Lead" })).findByText("Synthetic Lead")).toBeInTheDocument()
    })

    it("user reference picker offers members and keeps a former member read-only", async () => {
      const user = userEvent.setup()
      const typed: NodeType = { ...nodeType, properties: [def("owner", "Owner", "user_ref")] }
      const fetchMock = setup(
        "editor",
        (request) => (request.method === "PATCH" ? jsonResponse(node()) : withType(typed)(request)),
        node({ properties: { owner: { id: "r1", state: "value", value: GONE_ID, version: 1, conformance: "ok", claim: CLAIM, former_member: true } } }),
      )
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await user.click(await screen.findByRole("button", { name: /^edit$/i }))
      const picker = await screen.findByRole("combobox", { name: "Owner" })
      await waitFor(() => expect(within(picker).getByRole("option", { name: "Synthetic Lead" })).toBeInTheDocument())
      expect(picker).toHaveValue(GONE_ID)
      expect(within(picker).getByRole("option", { name: /former member/i })).toBeInTheDocument()
      await user.selectOptions(picker, LEAD_ID)
      await user.click(screen.getByRole("button", { name: /^save$/i }))
      await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "PATCH")).toBe(true))
      expect(await fetchMock.mock.calls.find(([r]) => r.method === "PATCH")![0].clone().json()).toEqual({
        mode: "active",
        properties: { owner: { state: "value", value: LEAD_ID } },
      })
    })

    it("shows the type icon in the header", async () => {
      setup("viewer", withType({ ...nodeType, icon: "briefcase" }))
      await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
      await screen.findByRole("heading", { name: "Synthetic Org" })
      expect(document.querySelector('header [data-icon="briefcase"]')).not.toBeNull()
    })
  })

  it("association shows participants and an Incomplete banner", async () => {
    const PROJECT_ID = "14141414-1414-4141-8141-141414141414"
    const assignmentType: NodeType = {
      ...nodeType,
      key: "assignment",
      label: "Assignment",
      is_association: true,
      properties: [],
      participants: [
        {
          id: "15151515-1515-4151-8151-151515151511",
          role_key: "assignee",
          label: "Assignee",
          relationship_type: { id: "16161616-1616-4161-8161-161616161611", key: "assigned_person", label: "Assigned Person" },
          required: true,
          display_slot: 1,
          version: 1,
        },
        {
          id: "15151515-1515-4151-8151-151515151512",
          role_key: "project",
          label: "Project",
          relationship_type: { id: "16161616-1616-4161-8161-161616161612", key: "assigned_to", label: "Assigned To" },
          required: true,
          display_slot: 2,
          version: 1,
        },
      ],
    }
    const current = node({
      type: { id: TYPE_ID, key: "assignment", label: "Assignment" },
      display_name: "Demo FDE A – Education Ontology",
      properties: {},
      participants: [
        {
          role_key: "project",
          label: "Project",
          relationship_id: "17171717-1717-4171-8171-171717171717",
          node: { id: PROJECT_ID, display_name: "Education Ontology", type: { id: "18181818-1818-4181-8181-181818181818", key: "project", label: "Project", color: null } },
        },
      ],
      missing_participants: ["assignee"],
    })
    setup(
      "viewer",
      (request) => (new URL(request.url).pathname.endsWith("/node-types") ? jsonResponse([assignmentType]) : undefined),
      current,
    )
    await renderWithProviders(<EntityPage workspaceId={WS} nodeId={NODE_ID} />, { queryClient: createTestQueryClient() })
    expect(await screen.findByText("Incomplete — missing: Assignee")).toBeInTheDocument()
    const section = screen.getByRole("region", { name: "Participants" })
    const link = within(section).getByRole("link", { name: "Education Ontology" })
    expect(link).toHaveAttribute("href", `/w/${WS}/entities/${PROJECT_ID}`)
    expect(within(section).getByText("Project")).toBeInTheDocument()
    expect(within(section).getByText("Assignee")).toBeInTheDocument()
    expect(within(section).getByText("Missing")).toBeInTheDocument()
  })
})
