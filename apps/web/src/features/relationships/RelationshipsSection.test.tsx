import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeSummary, RelationshipType } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import type { NodeRelationship } from "./api"
import { RelationshipsSection } from "./RelationshipsSection"
import { todayIso } from "./validity"
import { CLAIM } from "@/test/claims"

const WS = "33333333-3333-4333-8333-333333333333"
const PM_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const PROJECT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const PEER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const REL_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
const PERSON = { id: "66666666-6666-4666-8666-666666666661", key: "person", label: "Person" }
const PROJECT = { id: "66666666-6666-4666-8666-666666666662", key: "project", label: "Project" }

const pm: NodeSummary = { id: PM_ID, type: PERSON, display_name: "Demo PM", is_draft: false, lifecycle: "active", version: 1 } as NodeSummary
const project: NodeSummary = { id: PROJECT_ID, type: PROJECT, display_name: "Education Ontology", is_draft: false, lifecycle: "active", version: 1 } as NodeSummary

const leads: RelationshipType = {
  id: "77777777-7777-4777-8777-777777777771",
  key: "leads",
  label: "Leads",
  description: null,
  color: null,
  forward_label: "leads",
  inverse_label: "is led by",
  is_symmetric: false,
  allow_self_loop: false, is_acyclic: false, is_ownership: false,
  context_types: null,
  max_per_source: null,
  max_per_target: null,
  cardinality_scope: "global",
  duplicate_policy: "flag_overlapping",
  source_types: [PERSON],
  target_types: [PROJECT],
  archived_at: null,
  version: 1,
}
const peers: RelationshipType = {
  ...leads,
  id: "77777777-7777-4777-8777-777777777772",
  key: "peer_of",
  label: "Peer of",
  forward_label: "works with",
  inverse_label: "works with",
  is_symmetric: true,
  source_types: [PERSON],
  target_types: [PERSON],
}

function row(overrides: Partial<NodeRelationship> = {}): NodeRelationship {
  return {
    id: REL_ID,
    relationship_type: { id: leads.id, key: "leads" },
    label: "leads",
    direction: "outgoing",
    other: { id: PROJECT_ID, display_name: "Education Ontology", type: { ...PROJECT, color: "#336699" } },
    lifecycle: "active",
    version: 3,
    validity: { from: { status: "unknown" }, to: { status: "open" } },
    ended: false,
    context: null,
    possible_duplicate_ids: [],
    claim: CLAIM,
    ...overrides,
  }
}

function setup(rows: NodeRelationship[], handler?: (request: Request) => Response | undefined) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const custom = handler?.(request)
    if (custom) return custom
    const url = new URL(request.url)
    const path = url.pathname
    if (path.endsWith("/relationship-types")) return jsonResponse([leads, peers])
    if (path.endsWith("/node-types")) return jsonResponse([])
    if (path.endsWith("/relationships") && request.method === "GET") return jsonResponse(rows)
    if (path.endsWith("/nodes") && request.method === "GET") {
      return jsonResponse({ items: [project], next_cursor: null })
    }
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

async function mount(node: NodeSummary, canEdit: boolean) {
  await renderWithProviders(<RelationshipsSection workspaceId={WS} node={node} canEdit={canEdit} />, {
    queryClient: createTestQueryClient(),
  })
}

async function bodyOf(request: Request) {
  return JSON.parse(await request.clone().text()) as Record<string, unknown>
}

describe("RelationshipsSection", () => {
  it("groups rows by label with entity link and graph link; empty state never says none", async () => {
    setup([row()])
    await mount(pm, true)
    const group = await screen.findByRole("group", { name: "leads" })
    expect(within(group).getByRole("link", { name: "Education Ontology" })).toHaveAttribute("href", `/w/${WS}/entities/${PROJECT_ID}`)
    expect(within(group).getByRole("link", { name: /open education ontology in graph/i })).toHaveAttribute(
      "href",
      `/w/${WS}/graph?focus=${PROJECT_ID}`,
    )
  })

  it("shows the empty state", async () => {
    setup([])
    await mount(pm, true)
    expect(await screen.findByText(/No relationships recorded yet/)).toBeInTheDocument()
    expect(screen.queryByText(/none/i)).not.toBeInTheDocument()
  })

  it.each([
    ["from the first end", PM_ID, PEER_ID, "Peer"],
    ["from the other end", PEER_ID, PM_ID, "Demo PM"],
  ])("symmetric relationship shows one label %s", async (_name, nodeId, otherId, otherName) => {
    setup([row({ label: "works with", direction: "symmetric", other: { id: otherId, display_name: otherName, type: PERSON } })])
    await mount({ ...pm, id: nodeId }, false)
    const groups = await screen.findAllByRole("group", { name: "works with" })
    expect(groups).toHaveLength(1)
    expect(within(groups[0]).getAllByRole("listitem")).toHaveLength(1)
    expect(screen.queryByText("is led by")).not.toBeInTheDocument()
  })

  it("viewer sees no connect or archive controls", async () => {
    setup([row()])
    await mount(pm, false)
    await screen.findByRole("group", { name: "leads" })
    expect(screen.queryByRole("button", { name: /connect/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
  })

  it("archived entity explains its relationships are hidden and is read-only", async () => {
    // Like the real API: an archived node's relationships are not listed.
    const fetchMock = setup([])
    await mount({ ...pm, lifecycle: "archived" }, true)
    expect(
      await screen.findByText(/Relationships are hidden while this entity is archived — restore the entity to see them/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No relationships recorded yet/)).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /connect/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox", { name: /show archived/i })).not.toBeInTheDocument()
    const list = fetchMock.mock.calls.map(([r]) => new URL(r.url)).find((u) => u.pathname.endsWith(`/nodes/${PM_ID}/relationships`))!
    expect(list.searchParams.get("include_archived")).toBe("false")
  })

  describe("show archived", () => {
    const archivedRow = row({ id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", lifecycle: "archived", version: 4 })
    const byArchived = (request: Request) => {
      const url = new URL(request.url)
      if (url.pathname.endsWith("/relationships") && request.method === "GET") {
        return jsonResponse(url.searchParams.get("include_archived") === "true" ? [row(), archivedRow] : [row()])
      }
    }

    it("lists archived relationships, marked, with Restore sending If-Match", async () => {
      const restores: Request[] = []
      setup([], (request) => {
        if (request.method === "POST" && request.url.endsWith(`/relationships/${archivedRow.id}/restore`)) {
          restores.push(request)
          return jsonResponse({}, 200)
        }
        return byArchived(request)
      })
      const user = userEvent.setup()
      await mount(pm, true)
      const group = await screen.findByRole("group", { name: "leads" })
      expect(within(group).getAllByRole("listitem")).toHaveLength(1)
      expect(screen.queryByText("Archived")).not.toBeInTheDocument()
      await user.click(screen.getByRole("checkbox", { name: /show archived/i }))
      await waitFor(() => expect(within(screen.getByRole("group", { name: "leads" })).getAllByRole("listitem")).toHaveLength(2))
      const items = within(screen.getByRole("group", { name: "leads" })).getAllByRole("listitem")
      const archivedItem = items.find((li) => li.id === `relationship-${archivedRow.id}`)!
      expect(within(archivedItem).getByText("Archived")).toBeInTheDocument()
      // Active rows keep Archive; archived rows offer Restore instead.
      expect(within(archivedItem).queryByRole("button", { name: /archive relationship/i })).not.toBeInTheDocument()
      await user.click(within(archivedItem).getByRole("button", { name: /restore relationship with education ontology/i }))
      await waitFor(() => expect(restores).toHaveLength(1))
      expect(restores[0].headers.get("If-Match")).toBe('"4"')
    })

    it.each([
      ["relationship_type_archived", /This relationship type has been archived/],
      ["node_archived", /One of these entities is archived/],
      ["duplicate_relationship", /already connected this way/],
    ])("restore 422 %s shows the server's reason", async (code, copy) => {
      setup([], (request) => {
        if (request.method === "POST" && request.url.endsWith(`/relationships/${archivedRow.id}/restore`)) {
          return jsonResponse({ type: "validation_failed", title: "Validation failed", status: 422, code }, 422)
        }
        return byArchived(request)
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await user.click(await screen.findByRole("checkbox", { name: /show archived/i }))
      await user.click(await screen.findByRole("button", { name: /restore relationship with education ontology/i }))
      const alert = await screen.findByRole("alert")
      expect(alert).toHaveTextContent(copy)
      expect(alert).toHaveTextContent(/Couldn't restore the relationship with Education Ontology/)
    })

    it("viewers see archived rows without Restore", async () => {
      setup([], byArchived)
      const user = userEvent.setup()
      await mount(pm, false)
      await user.click(await screen.findByRole("checkbox", { name: /show archived/i }))
      expect(await screen.findByText("Archived")).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /restore/i })).not.toBeInTheDocument()
    })
  })

  it("archive asks for confirmation and sends If-Match", async () => {
    const calls: Request[] = []
    setup([row()], (request) => {
      if (request.method === "POST" && request.url.endsWith(`/relationships/${REL_ID}/archive`)) {
        calls.push(request)
        return jsonResponse({}, 200)
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /archive relationship with education ontology/i }))
    expect(calls).toHaveLength(0)
    const dialog = await screen.findByRole("alertdialog")
    expect(dialog).toHaveTextContent("Demo PM leads Education Ontology")
    await user.click(within(dialog).getByRole("button", { name: "Archive" }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].headers.get("If-Match")).toBe('"3"')
  })

  it("connect flow posts the chosen direction", async () => {
    const posts: Request[] = []
    setup([], (request) => {
      if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
        posts.push(request)
        return jsonResponse({ id: REL_ID }, 201)
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "Edu")
    await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
    const radio = await screen.findByRole("radio", { name: /Demo PM leads Education Ontology/ })
    await user.click(radio)
    await user.click(screen.getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(await bodyOf(posts[0])).toEqual({ relationship_type_key: "leads", source_id: PM_ID, target_id: PROJECT_ID })
  })

  it("an administrator creates a missing relationship type from the link dialog, then links with it", async () => {
    const typePosts: Request[] = []
    const linkPosts: Request[] = []
    const created: RelationshipType = { ...leads, id: "77777777-7777-4777-8777-777777777779", key: "sponsors", label: "Sponsors",
      forward_label: "sponsors", inverse_label: "is sponsored by" }
    let types = [peers]
    setup([], (request) => {
      const path = new URL(request.url).pathname
      if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Engagement", role: "admin", version: 1 })
      if (path.endsWith("/relationship-types") && request.method === "GET") return jsonResponse(types)
      if (path.endsWith("/relationship-types") && request.method === "POST") {
        typePosts.push(request)
        types = [peers, created]
        return jsonResponse(created, 201)
      }
      if (path.endsWith("/relationships") && request.method === "POST") {
        linkPosts.push(request)
        return jsonResponse({ id: REL_ID }, 201)
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "Edu")
    await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
    await user.click(await screen.findByRole("button", { name: "New relationship type" }))
    await user.type(screen.getByLabelText(/^Demo PM … Education Ontology/), "sponsors")
    await user.type(screen.getByLabelText(/^Education Ontology … Demo PM/), "is sponsored by")
    await user.click(screen.getByRole("button", { name: "Create type" }))
    await waitFor(() => expect(typePosts).toHaveLength(1))
    expect(await bodyOf(typePosts[0])).toMatchObject({
      label: "Sponsors", forward_label: "sponsors", inverse_label: "is sponsored by", is_symmetric: false,
      source_type_ids: [PERSON.id], target_type_ids: [PROJECT.id],
    })
    expect(await screen.findByRole("radio", { name: /Demo PM sponsors Education Ontology/ })).toBeChecked()
    await user.click(screen.getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(linkPosts).toHaveLength(1))
    expect(await bodyOf(linkPosts[0])).toEqual({ relationship_type_key: "sponsors", source_id: PM_ID, target_id: PROJECT_ID })
  })

  it("editors are told to ask an administrator when no type fits", async () => {
    setup([], (request) => {
      const path = new URL(request.url).pathname
      if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Engagement", role: "editor", version: 1 })
      if (path.endsWith("/relationship-types")) return jsonResponse([peers])
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "Edu")
    await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
    expect(await screen.findByText(/An administrator can add one under Relationship types/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "New relationship type" })).not.toBeInTheDocument()
  })

  it("a link to a past event starts on the event's date", async () => {
    const posts: Request[] = []
    const meeting = { ...project, starts_on: "2026-01-04" }
    setup([], (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith("/node-types")) return jsonResponse([{ id: PROJECT.id, key: PROJECT.key, label: PROJECT.label, is_event: true, color: null }])
      if (path.endsWith("/nodes") && request.method === "GET") return jsonResponse({ items: [meeting], next_cursor: null })
      if (request.method === "POST" && path.endsWith("/relationships")) {
        posts.push(request)
        return jsonResponse({ id: REL_ID }, 201)
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "Edu")
    await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
    await user.click(await screen.findByRole("radio", { name: /Demo PM leads Education Ontology/ }))
    await user.click(screen.getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect((await bodyOf(posts[0])).validity).toEqual({ from: { date: "2026-01-04", precision: "day" }, to: { status: "open" } })
  })

  it("connect flow from the other end posts the inverse direction", async () => {
    const posts: Request[] = []
    setup([], (request) => {
      if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
        posts.push(request)
        return jsonResponse({ id: REL_ID }, 201)
      }
      if (new URL(request.url).pathname.endsWith("/nodes") && request.method === "GET") return jsonResponse({ items: [pm], next_cursor: null })
    })
    const user = userEvent.setup()
    await mount(project, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "Demo")
    await user.click(await screen.findByRole("button", { name: /Demo PM/ }))
    await user.click(await screen.findByRole("radio", { name: /Education Ontology is led by Demo PM/ }))
    await user.click(screen.getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(await bodyOf(posts[0])).toEqual({ relationship_type_key: "leads", source_id: PM_ID, target_id: PROJECT_ID })
  })

  it("duplicate error links the existing relationship", async () => {
    const EXISTING = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
    setup([], (request) => {
      if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
        return jsonResponse(
          { type: "validation_failed", title: "Validation failed", status: 422, code: "duplicate_relationship", conflicting_ids: [EXISTING] },
          422,
        )
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "Edu")
    await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
    await user.click(await screen.findByRole("radio", { name: /leads/ }))
    await user.click(screen.getByRole("button", { name: "Connect" }))
    expect(await screen.findByText(/already connected this way/i)).toBeInTheDocument()
    const link = screen.getByRole("link", { name: /view the existing relationship/i })
    expect(link.getAttribute("href")).toContain(`relationship-${EXISTING}`)
  })

  it("archive conflict keeps the row and shows the error", async () => {
    setup([row()], (request) => {
      if (request.method === "POST" && request.url.endsWith(`/relationships/${REL_ID}/archive`)) {
        return jsonResponse({ type: "version_conflict", title: "Conflict", status: 409 }, 409)
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /archive relationship with education ontology/i }))
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }))
    expect(await screen.findByText(/changed while you were working/i)).toBeInTheDocument()
    expect(screen.getByRole("group", { name: "leads", hidden: true })).toBeInTheDocument()
  })

  it("reload after a conflict clears the stale error", async () => {
    setup([row()], (request) => {
      if (request.method === "POST" && request.url.endsWith(`/relationships/${REL_ID}/archive`)) {
        return jsonResponse({ type: "version_conflict", title: "Conflict", status: 409 }, 409)
      }
    })
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /archive relationship with education ontology/i }))
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }))
    await user.click(await screen.findByRole("button", { name: "Reload latest" }))
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument())
    await user.click(await screen.findByRole("button", { name: /archive relationship with education ontology/i }))
    const dialog = await screen.findByRole("alertdialog")
    expect(within(dialog).queryByText(/changed while you were working/i)).not.toBeInTheDocument()
  })

  it("shows an error with retry when relationship types fail to load", async () => {
    setup([], (request) =>
      new URL(request.url).pathname.endsWith("/relationship-types")
        ? jsonResponse({ type: "unknown", title: "Boom", status: 500 }, 500)
        : undefined,
    )
    const user = userEvent.setup()
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    const dialog = await screen.findByRole("dialog")
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/something went wrong/i)
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeInTheDocument()
  })

  it("excludes the from-node from target results unless a self-loop type fits", async () => {
    const search = (request: Request) =>
      new URL(request.url).pathname.endsWith("/nodes") && request.method === "GET"
        ? jsonResponse({ items: [pm, project], next_cursor: null })
        : undefined
    const user = userEvent.setup()
    setup([], search)
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "e")
    const list = await screen.findByRole("list", { name: "Search results" })
    expect(within(list).getAllByRole("button")).toHaveLength(1)
    expect(within(list).queryByText("Demo PM")).not.toBeInTheDocument()
  })

  it("keeps the from-node in target results when a self-loop type fits", async () => {
    const loop = { ...peers, allow_self_loop: true }
    const user = userEvent.setup()
    setup([], (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith("/relationship-types")) return jsonResponse([loop])
      if (path.endsWith("/nodes") && request.method === "GET") return jsonResponse({ items: [pm, project], next_cursor: null })
    })
    await mount(pm, true)
    await user.click(await screen.findByRole("button", { name: /connect/i }))
    await user.type(await screen.findByRole("searchbox"), "e")
    const list = await screen.findByRole("list", { name: "Search results" })
    expect(within(list).getAllByRole("button")).toHaveLength(2)
  })
  describe("business validity (G07)", () => {
    const FDE_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff"
    const pastRow = row({
      id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd3",
      validity: { from: { date: "2026-03-01", precision: "month" }, to: { date: "2026-06-01", precision: "month" } },
      ended: true,
    })

    it("rows show validity and an Ended tag", async () => {
      setup([row(), pastRow])
      await mount(pm, true)
      const group = await screen.findByRole("group", { name: "leads" })
      const items = within(group).getAllByRole("listitem")
      const current = items.find((li) => li.id === `relationship-${REL_ID}`)!
      const past = items.find((li) => li.id === `relationship-${pastRow.id}`)!
      expect(current).toHaveTextContent("Unknown → open")
      expect(within(current).queryByText("Ended")).not.toBeInTheDocument()
      expect(past).toHaveTextContent("Mar 2026 → Jun 2026")
      expect(within(past).getByText("Ended")).toBeInTheDocument()
      // An ended (or already dated) relationship offers no second End.
      expect(within(past).queryByRole("button", { name: /end relationship/i })).not.toBeInTheDocument()
    })

    it("connect form sends validity", async () => {
      const posts: Request[] = []
      setup([], (request) => {
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
          posts.push(request)
          return jsonResponse({ id: REL_ID }, 201)
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await user.click(await screen.findByRole("button", { name: /connect/i }))
      await user.type(await screen.findByRole("searchbox"), "Edu")
      await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
      await user.click(await screen.findByRole("radio", { name: /Demo PM leads Education Ontology/ }))
      const start = screen.getByRole("combobox", { name: "Start of Validity" })
      const end = screen.getByRole("combobox", { name: "End of Validity" })
      expect(start).toHaveValue("unknown")
      expect(end).toHaveValue("open")
      expect(within(start).getAllByRole("option").map((o) => o.textContent)).toEqual(["Date", "Unknown"])
      expect(within(end).getAllByRole("option").map((o) => o.textContent)).toEqual(["Date", "Open-ended", "Unknown"])
      expect(start).toHaveAccessibleDescription("Time travel uses the creation time when the start date is unknown or open.")
      await user.selectOptions(start, "date")
      fireEvent.change(screen.getByLabelText("Start date of Validity"), { target: { value: "2026-03-17" } })
      await user.selectOptions(screen.getByRole("combobox", { name: "Start precision of Validity" }), "month")
      await user.selectOptions(end, "unknown")
      await user.click(screen.getByRole("button", { name: "Connect" }))
      await waitFor(() => expect(posts).toHaveLength(1))
      expect(await bodyOf(posts[0])).toEqual({
        relationship_type_key: "leads",
        source_id: PM_ID,
        target_id: PROJECT_ID,
        validity: { from: { date: "2026-03-01", precision: "month" }, to: { status: "unknown" } },
      })
    })

    it("connect form blocks a dated bound without a date", async () => {
      const posts: Request[] = []
      setup([], (request) => {
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
          posts.push(request)
          return jsonResponse({ id: REL_ID }, 201)
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await user.click(await screen.findByRole("button", { name: /connect/i }))
      await user.type(await screen.findByRole("searchbox"), "Edu")
      await user.click(await screen.findByRole("button", { name: /Education Ontology/ }))
      await user.click(await screen.findByRole("radio", { name: /Demo PM leads Education Ontology/ }))
      await user.selectOptions(screen.getByRole("combobox", { name: "End of Validity" }), "date")
      await user.click(screen.getByRole("button", { name: "Connect" }))
      expect(await screen.findByText(/Enter a date, or choose Unknown/)).toBeInTheDocument()
      expect(posts).toHaveLength(0)
    })

    it("end relationship sends valid_to with If-Match and is separate from delete", async () => {
      const ends: Request[] = []
      setup([row()], (request) => {
        if (request.method === "POST" && request.url.endsWith(`/relationships/${REL_ID}/end`)) {
          ends.push(request)
          return jsonResponse({}, 200)
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await user.click(await screen.findByRole("button", { name: /end relationship with education ontology/i }))
      const dialog = await screen.findByRole("dialog", { name: "End relationship" })
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument() // not the archive confirmation
      expect(dialog).toHaveTextContent("It stopped being true. It stays in history and in as-of views.")
      expect(dialog).toHaveTextContent("Demo PM leads Education Ontology")
      const endDate = within(dialog).getByLabelText("End date")
      expect(endDate).toHaveValue(new Date().toISOString().slice(0, 10)) // the UTC date, like the server
      expect(endDate).toHaveAccessibleDescription(/counts as ended from the next day/)
      expect(within(dialog).getByRole("combobox", { name: "End precision" })).toHaveAccessibleDescription(/last day it was true/)
      await user.clear(endDate)
      expect(endDate).toHaveAccessibleDescription(/Enter the date it ended/)
      expect(within(dialog).getByRole("button", { name: "End relationship" })).toBeDisabled()
      fireEvent.change(endDate, { target: { value: todayIso() } })
      expect(within(dialog).getByRole("combobox", { name: "End precision" })).toHaveValue("day")
      await user.click(within(dialog).getByRole("button", { name: "End relationship" }))
      await waitFor(() => expect(ends).toHaveLength(1))
      expect(ends[0].headers.get("If-Match")).toBe('"3"')
      expect(await bodyOf(ends[0])).toEqual({ valid_to: { date: todayIso(), precision: "day" } })
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    })

    it("end relationship shows the server's reason", async () => {
      setup([row()], (request) => {
        if (request.method === "POST" && request.url.endsWith(`/relationships/${REL_ID}/end`)) {
          return jsonResponse(
            { type: "validation_failed", title: "Validation failed", status: 422, code: "range_order", errors: [{ loc: ["body", "valid_to"], code: "range_order", msg: "x" }] },
            422,
          )
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await user.click(await screen.findByRole("button", { name: /end relationship with education ontology/i }))
      const dialog = await screen.findByRole("dialog", { name: "End relationship" })
      await user.click(within(dialog).getByRole("button", { name: "End relationship" }))
      expect(await within(dialog).findByText(/can't end before it started/i)).toBeInTheDocument()
    })

    it("as-of shows a banner and marks uncertain rows", async () => {
      const definite = row({
        id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd4",
        other: { id: FDE_ID, display_name: "Demo FDE A", type: { ...PERSON, color: null } },
        validity: { from: { date: "2026-03-01", precision: "day" }, to: { status: "open" } },
        as_of_certainty: "definite",
      })
      const possible = row({ as_of_certainty: "possible" })
      const fetchMock = setup([], (request) => {
        const url = new URL(request.url)
        if (url.pathname.endsWith("/relationships") && request.method === "GET") {
          return jsonResponse(url.searchParams.get("as_of") ? [definite, possible] : [row()])
        }
      })
      const user = userEvent.setup()
      await mount(pm, false)
      await screen.findByRole("group", { name: "leads" })
      expect(screen.queryByText(/Viewing as of/)).not.toBeInTheDocument()
      fireEvent.change(screen.getByLabelText("As of"), { target: { value: "2026-03-15" } })
      expect(await screen.findByText("Viewing as of 15 Mar 2026")).toBeInTheDocument()
      const asOfCall = fetchMock.mock.calls.map(([r]) => new URL(r.url)).find((u) => u.searchParams.get("as_of") === "2026-03-15")
      expect(asOfCall?.searchParams.get("include_archived")).toBe("false")
      await waitFor(() => expect(within(screen.getByRole("group", { name: "leads" })).getAllByRole("listitem")).toHaveLength(2))
      const items = within(screen.getByRole("group", { name: "leads" })).getAllByRole("listitem")
      const possibleItem = items.find((li) => li.id === `relationship-${REL_ID}`)!
      const definiteItem = items.find((li) => li.id === `relationship-${definite.id}`)!
      expect(within(possibleItem).getByText("Uncertain on this day")).toBeInTheDocument()
      // The explanation is text (not a title), so keyboard and screen-reader users get it too.
      expect(within(possibleItem).getByText(/dates are unknown or too coarse/)).toBeInTheDocument()
      expect(within(definiteItem).queryByText("Uncertain on this day")).not.toBeInTheDocument()
      // Archived rows cannot be combined with an as-of view.
      expect(screen.queryByRole("checkbox", { name: /show archived/i })).not.toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Clear" }))
      await waitFor(() => expect(screen.queryByText(/Viewing as of/)).not.toBeInTheDocument())
      await waitFor(() => expect(within(screen.getByRole("group", { name: "leads" })).getAllByRole("listitem")).toHaveLength(1))
      expect(screen.getByLabelText("As of")).toHaveValue("")
    })

    it("viewer sees no End action", async () => {
      setup([row()])
      await mount(pm, false)
      await screen.findByRole("group", { name: "leads" })
      expect(screen.queryByRole("button", { name: /end relationship/i })).not.toBeInTheDocument()
    })
  })

  describe("context, edit and delete (G02, S08)", () => {
    const PEER: NodeSummary = { id: PEER_ID, type: PERSON, display_name: "Demo Director", is_draft: false, lifecycle: "active", version: 1 } as NodeSummary
    const reportsTo: RelationshipType = {
      ...leads,
      id: "77777777-7777-4777-8777-777777777773",
      key: "reports_to",
      label: "Reports To",
      forward_label: "reports to",
      inverse_label: "manages",
      source_types: [PERSON],
      target_types: [PERSON],
      context_types: [PROJECT],
      max_per_source: 1,
      cardinality_scope: "per_context_node",
    }
    const nodeTypes = [
      { ...PERSON, color: null, archived_at: null },
      { ...PROJECT, color: "#336699", archived_at: null },
    ]
    const ctxRef = { id: PROJECT_ID, display_name: "Education Ontology", type: { ...PROJECT, color: "#336699" } }
    const reportRow = (overrides: Partial<NodeRelationship> = {}) =>
      row({
        relationship_type: { id: reportsTo.id, key: "reports_to" },
        label: "reports to",
        other: { id: PEER_ID, display_name: "Demo Director", type: { ...PERSON, color: null } },
        context: ctxRef,
        ...overrides,
      })

    function contextSetup(rows: NodeRelationship[], extra?: (request: Request) => Response | undefined) {
      return setup(rows, (request) => {
        const custom = extra?.(request)
        if (custom) return custom
        const url = new URL(request.url)
        if (url.pathname.endsWith("/relationship-types")) return jsonResponse([leads, peers, reportsTo])
        if (url.pathname.endsWith("/node-types")) return jsonResponse(nodeTypes)
        if (url.pathname.endsWith("/nodes") && request.method === "GET") {
          if (url.searchParams.get("type") === "project") return jsonResponse({ items: [project], next_cursor: null })
          return jsonResponse({ items: [PEER, project], next_cursor: null })
        }
      })
    }

    async function connectToDirector(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole("button", { name: /connect/i }))
      await user.type(await screen.findByRole("searchbox"), "Demo")
      await user.click(await screen.findByRole("button", { name: /Demo Director/ }))
    }

    it("connect form offers a context node only for types with context types", async () => {
      const posts: Request[] = []
      const fetchMock = contextSetup([], (request) => {
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
          posts.push(request)
          return jsonResponse({ id: REL_ID }, 201)
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await connectToDirector(user)
      await user.click(await screen.findByRole("radio", { name: /Demo PM works with Demo Director/ }))
      expect(screen.queryByText("Context (optional)")).not.toBeInTheDocument()
      await user.click(screen.getByRole("radio", { name: /Demo PM reports to Demo Director/ }))
      const picker = await screen.findByRole("group", { name: "Context (optional)" })
      await user.type(within(picker).getByRole("searchbox"), "Edu")
      await user.click(await within(picker).findByRole("button", { name: /Education Ontology/ }))
      const searched = fetchMock.mock.calls.map(([r]) => new URL(r.url)).filter((u) => u.pathname.endsWith("/nodes") && u.searchParams.get("q") === "Edu")
      expect(searched.length).toBeGreaterThan(0)
      expect(searched.every((u) => u.searchParams.get("type") === "project")).toBe(true)
      expect(within(picker).getByText("Education Ontology")).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Connect" }))
      await waitFor(() => expect(posts).toHaveLength(1))
      expect(await bodyOf(posts[0])).toEqual({
        relationship_type_key: "reports_to",
        source_id: PM_ID,
        target_id: PEER_ID,
        context_node_id: PROJECT_ID,
      })
    })

    it('row shows "in <context>"', async () => {
      contextSetup([
        reportRow(),
        reportRow({ id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", context: { ...ctxRef, display_name: "Other Project", archived: true } }),
      ])
      await mount(pm, false)
      const group = await screen.findByRole("group", { name: "reports to" })
      expect(within(group).getAllByText("in")).toHaveLength(2)
      expect(within(group).getByRole("link", { name: "Education Ontology" })).toHaveAttribute("href", `/w/${WS}/entities/${PROJECT_ID}`)
      expect(within(group).getByText(/Other Project/).textContent).toContain("Other Project (archived)")
    })

    it("cardinality_violation shows the server message and links the conflicting relationship", async () => {
      const CONFLICT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
      const detail = "At most 1 active relationship(s) of this type per source (per context node)"
      contextSetup([], (request) => {
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/relationships")) {
          return jsonResponse(
            {
              type: "validation_failed",
              title: "Validation failed",
              status: 422,
              detail,
              code: "cardinality_violation",
              conflicting_ids: [CONFLICT],
              scope: "per_context_node",
              side: "source",
              max: 1,
            },
            422,
          )
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await connectToDirector(user)
      await user.click(await screen.findByRole("radio", { name: /Demo PM reports to Demo Director/ }))
      await user.click(screen.getByRole("button", { name: "Connect" }))
      const alert = await screen.findByRole("alert")
      expect(alert).toHaveTextContent(detail)
      const link = within(alert).getByRole("link", { name: /view the conflicting relationship/i })
      expect(link.getAttribute("href")).toBe(`/w/${WS}/entities/${PM_ID}#relationship-${CONFLICT}`)
    })

    it("possible duplicate tag links the other relationship", async () => {
      const OTHER = "dddddddd-dddd-4ddd-8ddd-ddddddddddd2"
      contextSetup([reportRow({ possible_duplicate_ids: [OTHER] }), reportRow({ id: OTHER, possible_duplicate_ids: [REL_ID] })])
      await mount(pm, false)
      const item = (await screen.findAllByRole("listitem")).find((li) => li.id === `relationship-${REL_ID}`)!
      const tag = within(item).getByRole("link", { name: /possible duplicate/i })
      expect(tag.getAttribute("href")).toBe(`/w/${WS}/entities/${PM_ID}#relationship-${OTHER}`)
    })

    it("edit dialog sends only changed fields with If-Match", async () => {
      const patches: Request[] = []
      contextSetup([reportRow()], (request) => {
        if (request.method === "PATCH" && request.url.endsWith(`/relationships/${REL_ID}`)) {
          patches.push(request)
          return jsonResponse({}, 200)
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      await user.click(await screen.findByRole("button", { name: /edit relationship with demo director/i }))
      const dialog = await screen.findByRole("dialog", { name: "Edit relationship" })
      expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled() // nothing changed yet
      const picker = within(dialog).getByRole("group", { name: "Context (optional)" })
      await user.click(within(picker).getByRole("button", { name: /clear context/i }))
      await user.click(within(dialog).getByRole("button", { name: "Save" }))
      await waitFor(() => expect(patches).toHaveLength(1))
      expect(patches[0].headers.get("If-Match")).toBe('"3"')
      expect(await bodyOf(patches[0])).toEqual({ context_node_id: null })
    })

    it("delete is visually separate from end and needs confirmation", async () => {
      const deletes: Request[] = []
      contextSetup([reportRow()], (request) => {
        if (request.method === "POST" && request.url.endsWith(`/relationships/${REL_ID}/delete`)) {
          deletes.push(request)
          return jsonResponse({ id: REL_ID }, 200)
        }
      })
      const user = userEvent.setup()
      await mount(pm, true)
      const remove = await screen.findByRole("button", { name: /delete relationship with demo director/i })
      const end = screen.getByRole("button", { name: /end relationship with demo director/i })
      expect(remove.parentElement).not.toBe(end.parentElement)
      await user.click(remove)
      expect(deletes).toHaveLength(0)
      const dialog = await screen.findByRole("alertdialog", { name: "Delete relationship (entered in error)" })
      expect(dialog).toHaveTextContent("Use this only if it was never true. It is removed permanently.")
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus()
      await user.click(within(dialog).getByRole("button", { name: "Delete" }))
      await waitFor(() => expect(deletes).toHaveLength(1))
      expect(deletes[0].headers.get("If-Match")).toBe('"3"')
      expect(await bodyOf(deletes[0])).toEqual({ confirm: true })
    })

    it("viewer sees no Edit or Delete", async () => {
      contextSetup([reportRow()])
      await mount(pm, false)
      await screen.findByRole("group", { name: "reports to" })
      expect(screen.queryByRole("button", { name: /edit relationship/i })).not.toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /delete relationship/i })).not.toBeInTheDocument()
    })
  })
})
