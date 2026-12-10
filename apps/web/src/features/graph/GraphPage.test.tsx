import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRouterState } from "@tanstack/react-router"
import { useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { RelationshipType, Role } from "@/api/types"
import type { GraphCanvasHandle, GraphCanvasProps } from "@/graph/types"
import { seedFromString } from "@/graph/seed"
import { formatDateValue } from "@/features/entities/dates"
import { CLAIM } from "@/test/claims"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import type { GraphPaths, Neighbourhood, NeighbourhoodEdge, NeighbourhoodNode } from "./api"
import { GraphPage } from "./GraphPage"
import { pathElementIds } from "./paths"
import { parsePath } from "./viewState"

/** The library implementation can't render in jsdom: replace it and test the adapter contract + page wiring. */
const canvas = vi.hoisted(() => ({ props: null as GraphCanvasProps | null, positions: {} as Record<string, { x: number; y: number }> }))
vi.mock("@/graph/cytoscape/CytoscapeCanvas", () => ({
  CytoscapeCanvas: ({ ref, ...props }: GraphCanvasProps & { ref?: React.Ref<GraphCanvasHandle> }) => {
    canvas.props = props
    useImperativeHandle(ref, () => ({
      fit: () => {},
      center: () => {},
      screenPositionOf: () => null,
      zoomBy: () => {},
      nodePositions: () => canvas.positions,
    }))
    return <div data-testid="fake-canvas">{props.elements.nodes.length} nodes</div>
  },
}))

const WS = "33333333-3333-4333-8333-333333333333"
const PM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const FDE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const NEW_PERSON = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
const OUTSIDER = "ffffffff-ffff-4fff-8fff-ffffffffffff"
const STRANGER = "99999999-9999-4999-8999-999999999999"
const PERSON_T = { id: "66666666-6666-4666-8666-666666666661", key: "person", label: "Person", color: "#2a9d8f" }
const PROJECT_T = { id: "66666666-6666-4666-8666-666666666662", key: "project", label: "Project", color: null }

const node = (id: string, name: string, type: NeighbourhoodNode["type"] = PERSON_T, depth = 1): NeighbourhoodNode => ({ id, display_name: name, type, is_draft: false, depth, expandable: true })

const focusHood: Neighbourhood = {
  focus_id: PM,
  nodes: [node(PM, "Demo PM", PERSON_T, 0), node(PROJECT, "Education Ontology", PROJECT_T), node(FDE, "Demo FDE A")],
  edges: [
    { id: "e1", type_key: "leads", source_id: PM, target_id: PROJECT, label: "leads", inverse_label: "is led by", is_symmetric: false },
    { id: "e2", type_key: "reports_to", source_id: FDE, target_id: PM, label: "reports to", inverse_label: "manages", is_symmetric: false },
  ],
  truncated: false,
  total_nodes: 3,
}

const projectHood: Neighbourhood = {
  focus_id: PROJECT,
  nodes: [node(PROJECT, "Education Ontology", PROJECT_T, 0), node(PM, "Demo PM"), node(NEW_PERSON, "Demo Analyst")],
  edges: [
    { id: "e1", type_key: "leads", source_id: PM, target_id: PROJECT, label: "leads", inverse_label: "is led by", is_symmetric: false },
    { id: "e3", type_key: "works_on", source_id: NEW_PERSON, target_id: PROJECT, label: "works on", inverse_label: "has worker", is_symmetric: false },
  ],
  truncated: false,
  total_nodes: 3,
}

const peers: RelationshipType = {
  id: "77777777-7777-4777-8777-777777777772",
  key: "peer_of",
  label: "Peer of",
  description: null,
  color: null,
  forward_label: "works with",
  inverse_label: "works with",
  is_symmetric: true,
  allow_self_loop: false,
  context_types: null,
  max_per_source: null,
  max_per_target: null,
  cardinality_scope: "global",
  duplicate_policy: "flag_overlapping",
  distribution_default: "standard",
  source_types: [PERSON_T],
  target_types: [PERSON_T],
  archived_at: null,
  version: 1,
}

const E9 = { id: "e9", type_key: "peer_of", source_id: PM, target_id: FDE, label: "works with", inverse_label: "works with", is_symmetric: true }

function relationshipOut(target: { id: string; display_name: string }) {
  return {
    id: "e9",
    type: { id: peers.id, key: "peer_of", label: "Peer of", is_symmetric: true },
    source: { id: PM, display_name: "Demo PM", type_key: "person" },
    target: { ...target, type_key: "person" },
    label_from_source: "works with",
    label_from_target: "works with",
    lifecycle: "active",
    version: 1,
    claim: CLAIM,
  }
}

interface ServerOptions {
  role?: Role
  hood?: Neighbourhood
  handler?: (r: Request) => Response | Promise<Response> | undefined
  /** Whether neighbourhood responses include the new edge after the POST. */
  returnsEdgeAfterPost?: boolean
  /** Neighbourhood and edge-set responses after the POST wait for this. */
  gate?: Promise<void>
  /** Further relationships that exist on the server (returned by GET /graph/edges). */
  extraEdges?: NeighbourhoodEdge[]
  /** The relationship the server holds after the POST (default E9). */
  postedEdge?: NeighbourhoodEdge
  /** Relationship ids the server no longer shows (ended or deleted); mutable during a test. */
  removed?: Set<string>
}

function setup({
  role = "editor",
  hood = focusHood,
  handler,
  returnsEdgeAfterPost = true,
  gate,
  extraEdges = [],
  postedEdge = E9,
  removed = new Set<string>(),
}: ServerOptions = {}) {
  setCsrfToken("csrf-synthetic-token")
  const server = { posted: false }
  /** Server-side graph: every relationship among active nodes, as GET /graph/edges sees it. */
  const serverEdges = () => [...hood.edges, ...projectHood.edges, ...extraEdges, ...(server.posted && returnsEdgeAfterPost ? [postedEdge] : [])]
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const url = new URL(request.url)
    const path = url.pathname
    if (path.endsWith("/relationships") && request.method === "POST") server.posted = true
    const custom = handler?.(request)
    if (custom) return custom
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic", data_flag: "synthetic", role })
    if (path.endsWith("/graph/neighbourhood")) {
      const focus = url.searchParams.get("focus")
      if (server.posted && gate) await gate
      const raw = focus === PROJECT ? projectHood : hood
      const data = { ...raw, edges: raw.edges.filter((e) => !removed.has(e.id)) }
      if (!(server.posted && returnsEdgeAfterPost)) return jsonResponse(data)
      // A neighbourhood carries the new relationship only when both endpoints are among its nodes.
      const inHood = new Set(data.nodes.map((n) => n.id))
      const withPosted = inHood.has(postedEdge.source_id) && inHood.has(postedEdge.target_id)
      return jsonResponse(withPosted ? { ...data, edges: [...data.edges, postedEdge] } : data)
    }
    if (path.endsWith("/graph/edges")) {
      if (server.posted && gate) await gate
      const ids = new Set((url.searchParams.get("ids") ?? "").split(","))
      const seen = new Set<string>()
      const edges = serverEdges().filter((e) => !removed.has(e.id) && ids.has(e.source_id) && ids.has(e.target_id) && !seen.has(e.id) && seen.add(e.id))
      return jsonResponse({ edges })
    }
    if (path.endsWith("/relationship-types")) return jsonResponse([peers])
    if (path.endsWith("/node-types")) return jsonResponse([PERSON_T, PROJECT_T])
    if (path.endsWith("/relationships") && request.method === "POST") {
      server.posted = true
      return jsonResponse(relationshipOut({ id: FDE, display_name: "Demo FDE A" }), 201)
    }
    if (path.endsWith("/nodes") && request.method === "GET") return jsonResponse({ items: [], next_cursor: null })
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

async function mount(focus?: string, depth: 1 | 2 = 1) {
  return renderWithProviders(<GraphPage workspaceId={WS} focus={focus} depth={depth} />, {
    queryClient: createTestQueryClient(),
    initialPath: `/w/${WS}/graph${focus ? `?focus=${focus}` : ""}`,
  })
}

async function canvasWidget() {
  return screen.findByRole("application")
}

afterEach(() => {
  canvas.props = null
  canvas.positions = {}
  window.sessionStorage.clear()
})

describe("GraphPage", () => {
  it("opens focus picker without focus", async () => {
    const fetchMock = setup()
    const { router } = await mount()
    expect(screen.getByRole("heading", { name: /start from an entity/i })).toBeInTheDocument()
    expect(screen.queryByRole("application")).not.toBeInTheDocument()
    // Never loads the whole graph without a focus.
    expect(fetchMock.mock.calls.some(([r]) => r.url.includes("/graph/"))).toBe(false)

    fetchMock.mockImplementation(async (request) => {
      const url = new URL(request.url)
      if (url.pathname.endsWith("/nodes")) {
        return jsonResponse({
          items: [{ id: PM, display_name: "Demo PM", type: PERSON_T, is_draft: false, lifecycle: "active", version: 1, updated_at: "2026-01-01T00:00:00Z" }],
          next_cursor: null,
        })
      }
      return jsonResponse([])
    })
    await userEvent.type(screen.getByLabelText("Start from…"), "Demo")
    await userEvent.click(await screen.findByRole("button", { name: /demo pm/i }))
    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM }))
  })

  it("loads neighbourhood and lists it in the accessible list", async () => {
    const fetchMock = setup()
    await mount(PM)
    const widget = await canvasWidget()
    expect(widget).toHaveAttribute("aria-roledescription", "graph")
    const request = fetchMock.mock.calls.map(([r]) => new URL(r.url)).find((u) => u.pathname.endsWith("/graph/neighbourhood"))!
    expect(request.searchParams.get("focus")).toBe(PM)
    expect(request.searchParams.get("depth")).toBe("1")

    // Adapter contract: display-only elements, organic layout on first open, node colour from the type with null fallback.
    expect(canvas.props!.elements.nodes.map((n) => n.label)).toEqual(["Demo PM", "Education Ontology", "Demo FDE A"])
    expect(canvas.props!.elements.nodes[1].color).toBeNull()
    expect(canvas.props!.elements.edges[0]).toEqual({ id: "e1", source: PM, target: PROJECT, label: "leads", symmetric: false })
    // Seeded from the focus id so the first layout is reproducible.
    expect(canvas.props!.layout).toEqual({ strategy: "organic", runToken: 1, seed: seedFromString(PM) })

    // ⌥L opens the list: focus → labels from its point of view → neighbours.
    fireEvent.keyDown(window, { key: "¬", code: "KeyL", altKey: true })
    const list = await screen.findByRole("list", { name: "Entities in view" })
    expect(within(list).getByRole("list", { name: "Demo PM leads" })).toHaveTextContent("Education Ontology")
    expect(within(list).getByRole("list", { name: "Demo PM manages" })).toHaveTextContent("Demo FDE A")

    // Same selection model: choosing in the list selects on the canvas and announces it.
    await userEvent.click(within(list).getByRole("button", { name: "Demo PM leads Education Ontology" }))
    expect(canvas.props!.selection).toEqual([PROJECT])
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Education Ontology, Project, 1 relationship in view, selected")
  })

  it("keyboard: arrows move spatially, ] cycles relationships, Enter opens the inspector", async () => {
    setup()
    await mount(PM)
    const widget = await canvasWidget()
    canvas.positions = { [PM]: { x: 0, y: 0 }, [PROJECT]: { x: 200, y: 0 }, [FDE]: { x: -200, y: 0 } }
    widget.focus()
    fireEvent.keyDown(widget, { key: "ArrowRight" })
    expect(canvas.props!.selection).toEqual([PROJECT])
    fireEvent.keyDown(widget, { key: "ArrowLeft" })
    expect(canvas.props!.selection).toEqual([PM])
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Demo PM, Person, 2 relationships in view, selected")

    fireEvent.keyDown(widget, { key: "]" })
    expect(screen.getByTestId("graph-live")).toHaveTextContent("leads Education Ontology, 1 of 2")
    expect(canvas.props!.activeId).toBe("e1")
    fireEvent.keyDown(widget, { key: "]" })
    expect(screen.getByTestId("graph-live")).toHaveTextContent("manages Demo FDE A, 2 of 2")
    // Enter on an active relationship follows it.
    fireEvent.keyDown(widget, { key: "Enter" })
    expect(canvas.props!.selection).toEqual([FDE])
    fireEvent.keyDown(widget, { key: "Enter" })
    const inspector = await screen.findByRole("complementary", { name: "Demo FDE A" })
    expect(within(inspector).getByRole("link", { name: /open entity page/i })).toHaveAttribute("href", `/w/${WS}/entities/${FDE}`)
  })

  it("expand merges the neighbourhood without re-running layout", async () => {
    setup()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select([PROJECT]))
    await userEvent.click(screen.getByRole("button", { name: /expand/i }))
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(NEW_PERSON))
    expect(canvas.props!.elements.nodes).toHaveLength(4)
    expect(canvas.props!.elements.edges.map((e) => e.id).sort()).toEqual(["e1", "e2", "e3"])
    expect(canvas.props!.layout.runToken).toBe(1)
    expect(canvas.props!.layout.strategy).toBe("incremental")
  })

  it("shows truncated notice", async () => {
    setup({ hood: { ...focusHood, truncated: true, total_nodes: 812 } })
    await mount(PM)
    expect(await screen.findByText(/Showing 3 of 812 — narrow the depth or/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "open the entity table" })).toHaveAttribute("href", `/w/${WS}/entities`)
  })

  it("shows the server's bounded total as 2000+", async () => {
    setup({ hood: { ...focusHood, truncated: true, total_nodes: 2000 } })
    await mount(PM)
    expect(await screen.findByText(/Showing 3 of 2000\+ — narrow the depth or/)).toBeInTheDocument()
  })

  it("never shows two truncation notices at once", async () => {
    setup({
      hood: { ...focusHood, truncated: true, total_nodes: 812 },
      handler: (r) => {
        const url = new URL(r.url)
        return url.pathname.endsWith("/graph/neighbourhood") && url.searchParams.get("focus") === PROJECT
          ? jsonResponse({ ...projectHood, truncated: true, total_nodes: 950 })
          : undefined
      },
    })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.expandRequest(PROJECT))
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(NEW_PERSON))
    expect(screen.getAllByText(/— narrow the depth or/)).toHaveLength(1)
    expect(screen.getByText(/Showing 3 of 812/)).toBeInTheDocument()
  })

  it("viewer has no connect affordance", async () => {
    setup({ role: "viewer" })
    await mount(PM)
    const widget = await canvasWidget()
    // Wait for the viewer role itself (not the pending state) before asserting.
    const connect = await screen.findByRole("button", { name: /connect/i })
    expect(connect).toHaveAttribute("aria-disabled", "true")
    expect(connect).toHaveAccessibleDescription("Viewers can't add relationships")
    expect(screen.queryByRole("button", { name: /drag to connect/i })).not.toBeInTheDocument()
    expect(canvas.props!.interaction.connect).toBe(false)
    expect(canvas.props!.interaction.connectMode).toBe(false)
    await userEvent.click(connect)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    fireEvent.keyDown(widget, { key: "c" })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Viewers can't add relationships")
  })

  it("connect request opens the choice picker and posts", async () => {
    const fetchMock = setup()
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvas.props!.interaction.connect).toBe(true))
    act(() => canvas.props!.on.connectRequest(PM, FDE))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText(/connecting to/i)).toHaveTextContent("Demo FDE A")
    await userEvent.click(await within(dialog).findByRole("radio", { name: /demo pm works with demo fde a/i }))
    await userEvent.click(within(dialog).getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    const post = fetchMock.mock.calls.map(([r]) => r).find((r) => r.method === "POST")!
    expect(JSON.parse(await post.clone().text())).toEqual({ relationship_type_key: "peer_of", source_id: PM, target_id: FDE })
    // The edge is added in place, layout untouched.
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e9"))
    expect(canvas.props!.elements.edges.find((e) => e.id === "e9")!.symmetric).toBe(true)
    expect(canvas.props!.layout.runToken).toBe(1)
  })

  it("drops an optimistic edge the server no longer returns after a refetch", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    setup({ returnsEdgeAfterPost: false, gate })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvas.props!.interaction.connect).toBe(true))
    act(() => canvas.props!.on.connectRequest(PM, FDE))
    const dialog = await screen.findByRole("dialog")
    await userEvent.click(await within(dialog).findByRole("radio", { name: /works with/i }))
    await userEvent.click(within(dialog).getByRole("button", { name: "Connect" }))
    // Shown in place while the refetch is in flight…
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e9"))
    // …and gone once the refreshed server data doesn't contain it.
    release()
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).not.toContain("e9"))
  })

  it("connecting to an entity outside the view adds it next to its connected node", async () => {
    const outsiderHood: Neighbourhood = {
      focus_id: OUTSIDER,
      nodes: [node(OUTSIDER, "Demo Outsider", PERSON_T, 0), node(PM, "Demo PM"), node(STRANGER, "Demo Stranger")],
      edges: [
        { ...E9, target_id: OUTSIDER },
        { id: "e10", type_key: "peer_of", source_id: OUTSIDER, target_id: STRANGER, label: "works with", inverse_label: "works with", is_symmetric: true },
      ],
      truncated: false,
      total_nodes: 3,
    }
    const fetchMock = setup({
      postedEdge: { ...E9, target_id: OUTSIDER },
      extraEdges: [outsiderHood.edges[1]],
      handler: (r) => {
        const url = new URL(r.url)
        if (url.pathname.endsWith("/graph/neighbourhood") && url.searchParams.get("focus") === OUTSIDER) return jsonResponse(outsiderHood)
        if (url.pathname.endsWith("/nodes") && r.method === "GET") {
          return jsonResponse({
            items: [{ id: OUTSIDER, display_name: "Demo Outsider", type: PERSON_T, is_draft: false, lifecycle: "active", version: 1, updated_at: "2026-01-01T00:00:00Z" }],
            next_cursor: null,
          })
        }
        if (url.pathname.endsWith("/relationships") && r.method === "POST") return jsonResponse(relationshipOut({ id: OUTSIDER, display_name: "Demo Outsider" }), 201)
        return undefined
      },
    })
    await mount(PM)
    const widget = await canvasWidget()
    await waitFor(() => expect(canvas.props!.interaction.connect).toBe(true))
    fireEvent.keyDown(widget, { key: "c" })
    const dialog = await screen.findByRole("dialog")
    await userEvent.type(within(dialog).getByLabelText("Connect to"), "Outsider")
    await userEvent.click(await within(dialog).findByRole("button", { name: /demo outsider/i }))
    await userEvent.click(await within(dialog).findByRole("radio", { name: /demo pm works with demo outsider/i }))
    await userEvent.click(within(dialog).getByRole("button", { name: "Connect" }))

    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(OUTSIDER))
    expect(canvas.props!.elements.edges.find((e) => e.id === "e9")).toMatchObject({ source: PM, target: OUTSIDER })
    // Placed incrementally (no new layout run); its own other neighbours are not pulled in.
    expect(canvas.props!.layout).toMatchObject({ strategy: "incremental", runToken: 1 })
    expect(canvas.props!.elements.nodes.find((n) => n.id === OUTSIDER)!.color).toBe(PERSON_T.color)

    // After the server data arrives the entity stays (server-backed), still without its neighbours.
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => new URL(r.url).searchParams.get("focus") === OUTSIDER)).toBe(true))
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent(/Added Demo Outsider to the view/))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const ids = canvas.props!.elements.nodes.map((n) => n.id)
    expect(ids).toContain(OUTSIDER)
    expect(ids).not.toContain(STRANGER)
    expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e9")
  })

  it("caps the merged view with the standard notice", async () => {
    const many = Array.from({ length: 299 }, (_, i) => node(`n-${String(i).padStart(3, "0")}`, `Demo node ${i}`))
    setup({
      hood: { ...focusHood, nodes: [node(PM, "Demo PM", PERSON_T, 0), ...many], edges: [], total_nodes: 300 },
    })
    await mount(PM)
    await canvasWidget()
    // The view already holds 300; expanding another neighbourhood (2 new entities) hits the cap.
    act(() => canvas.props!.on.expandRequest(PROJECT))
    expect(await screen.findByText(/Showing 300 of 302 — narrow the depth or/)).toBeInTheDocument()
  })

  it("positions persist in session storage only and never travel in a request", async () => {
    const fetchMock = setup()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.positionsChanged({ [PM]: { x: 12, y: 34, pinned: true } }))
    await waitFor(() =>
      expect(JSON.parse(window.sessionStorage.getItem(`octopus.graph.positions:${WS}:${PM}`)!)).toEqual({ [PM]: { x: 12, y: 34, pinned: true } }),
    )
    expect(canvas.props!.positions[PM]).toEqual({ x: 12, y: 34, pinned: true })

    // Trigger a write too, then check no request carries positions anywhere (URL or body).
    act(() => canvas.props!.on.connectRequest(PM, FDE))
    const dialog = await screen.findByRole("dialog")
    await userEvent.click(await within(dialog).findByRole("radio", { name: /works with/i }))
    await userEvent.click(within(dialog).getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(true))
    for (const [request] of fetchMock.mock.calls) {
      const body = request.method === "GET" ? "" : await request.clone().text()
      expect(`${request.url} ${body}`).not.toMatch(/"x"|pinned|positions/)
    }
    expect(window.localStorage.getItem(`octopus.graph.positions:${WS}:${PM}`)).toBeNull()
  })

  it("restores session positions without re-running layout", async () => {
    window.sessionStorage.setItem(`octopus.graph.positions:${WS}:${PM}`, JSON.stringify({ [PM]: { x: 5, y: 6 } }))
    setup()
    await mount(PM)
    await canvasWidget()
    expect(canvas.props!.layout).toEqual({ strategy: "incremental", seed: seedFromString(PM) })
    expect(canvas.props!.positions).toEqual({ [PM]: { x: 5, y: 6 } })
  })

  it("shows a real relationship between nodes that came from different neighbourhoods", async () => {
    // FDE is only in the focus neighbourhood, the analyst only in the project's: neither response
    // carries their link, the view's edge set does.
    const E11: NeighbourhoodEdge = { id: "e11", type_key: "peer_of", source_id: FDE, target_id: NEW_PERSON, label: "works with", inverse_label: "works with", is_symmetric: true }
    const fetchMock = setup({ extraEdges: [E11] })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.expandRequest(PROJECT))
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e11"))
    expect(canvas.props!.elements.edges.map((e) => e.id).sort()).toEqual(["e1", "e11", "e2", "e3"])
    const edgeRequest = fetchMock.mock.calls.map(([r]) => new URL(r.url)).filter((u) => u.pathname.endsWith("/graph/edges")).at(-1)!
    expect(edgeRequest.searchParams.get("ids")!.split(",")).toEqual([FDE, PM, PROJECT, NEW_PERSON].sort())
  })

  it("a relationship created between nodes from different neighbourhoods survives the refetch", async () => {
    const created: NeighbourhoodEdge = { id: "e12", type_key: "peer_of", source_id: FDE, target_id: NEW_PERSON, label: "works with", inverse_label: "works with", is_symmetric: true }
    setup({
      postedEdge: created,
      handler: (r) =>
        new URL(r.url).pathname.endsWith("/relationships") && r.method === "POST"
          ? jsonResponse(
              {
                ...relationshipOut({ id: NEW_PERSON, display_name: "Demo Analyst" }),
                id: "e12",
                source: { id: FDE, display_name: "Demo FDE A", type_key: "person" },
              },
              201,
            )
          : undefined,
    })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvas.props!.interaction.connect).toBe(true))
    act(() => canvas.props!.on.expandRequest(PROJECT))
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(NEW_PERSON))
    act(() => canvas.props!.on.connectRequest(FDE, NEW_PERSON))
    const dialog = await screen.findByRole("dialog")
    await userEvent.click(await within(dialog).findByRole("radio", { name: /demo fde a works with demo analyst/i }))
    await userEvent.click(within(dialog).getByRole("button", { name: "Connect" }))
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e12"))
    // Neither neighbourhood response contains e12; once everything has refetched it must stay.
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent(/Relationship recorded/))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e12")
  })

  it.each([
    [404, { type: "not_found", title: "Not found", status: 404 }, /doesn't exist, or it isn't available/],
    [422, { type: "validation_failed", title: "Invalid", status: 422, code: "node_archived" }, /archived/],
    [503, { type: "traversal_timeout", title: "Traversal too expensive", status: 503 }, /too large to load in time — narrow the depth or filters/],
  ])("shows a clear message for a %i neighbourhood error", async (status, body, copy) => {
    setup({ handler: (r) => (new URL(r.url).pathname.endsWith("/graph/neighbourhood") ? jsonResponse(body, status) : undefined) })
    await mount(PM)
    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent(copy)
    if (status === 422) expect(within(alert).getByRole("link", { name: /open entity page/i })).toHaveAttribute("href", `/w/${WS}/entities/${PM}`)
  })

  it("toggle expands and collapses associations", async () => {
    const ASSIGNMENT_T = { id: "66666666-6666-4666-8666-666666666663", key: "assignment", label: "Assignment", color: null }
    const AS1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    const assignment = { ...node(AS1, "Demo FDE A – Education Ontology", ASSIGNMENT_T), collapse: { source_id: FDE, target_id: PROJECT, edge_ids: ["p1", "p2"] } }
    const participantEdges: NeighbourhoodEdge[] = [
      { id: "p1", type_key: "assigned_person", source_id: AS1, target_id: FDE, label: "assigns", inverse_label: "assigned through", is_symmetric: false },
      { id: "p2", type_key: "assigned_to", source_id: AS1, target_id: PROJECT, label: "assigned to", inverse_label: "has assignment", is_symmetric: false },
    ]
    const hood: Neighbourhood = { ...focusHood, nodes: [...focusHood.nodes, assignment], edges: [...focusHood.edges, ...participantEdges], total_nodes: 4 }
    setup({ hood })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvas.props?.elements.nodes.find((n) => n.id === AS1)?.association).toEqual({ sourceId: FDE, targetId: PROJECT }))
    expect(canvas.props?.elements.edges.some((e) => e.id === "p1")).toBe(false)

    // Product-owner ruling: fixed label, pressed = collapsed.
    const toggle = screen.getByRole("button", { name: "Collapse associations" })
    expect(toggle).toHaveAttribute("aria-pressed", "true")
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-pressed", "false")
    expect(screen.getByRole("button", { name: "Collapse associations" })).toBe(toggle)
    expect(canvas.props?.elements.nodes.find((n) => n.id === AS1)?.association).toBeUndefined()
    expect(canvas.props?.elements.edges.map((e) => e.id)).toEqual(expect.arrayContaining(["p1", "p2"]))

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-pressed", "true")
    expect(canvas.props?.elements.nodes.find((n) => n.id === AS1)?.association).toEqual({ sourceId: FDE, targetId: PROJECT })
  })

  it("never collapses the focused association and hides the toggle when nothing collapses", async () => {
    const ASSIGNMENT_T = { id: "66666666-6666-4666-8666-666666666663", key: "assignment", label: "Assignment", color: null }
    const AS1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    const assignmentHood: Neighbourhood = {
      focus_id: AS1,
      nodes: [
        { ...node(AS1, "Demo FDE A – Education Ontology", ASSIGNMENT_T, 0), collapse: { source_id: FDE, target_id: PROJECT, edge_ids: ["p1", "p2"] } },
        node(FDE, "Demo FDE A"),
        node(PROJECT, "Education Ontology", PROJECT_T),
      ],
      edges: [
        { id: "p1", type_key: "assigned_person", source_id: AS1, target_id: FDE, label: "assigns", inverse_label: "assigned through", is_symmetric: false },
        { id: "p2", type_key: "assigned_to", source_id: AS1, target_id: PROJECT, label: "assigned to", inverse_label: "has assignment", is_symmetric: false },
      ],
      truncated: false,
      total_nodes: 3,
    }
    setup({ hood: assignmentHood })
    await mount(AS1)
    await canvasWidget()
    await waitFor(() => expect(canvas.props?.elements.nodes.map((n) => n.id)).toContain(AS1))
    expect(canvas.props?.elements.nodes.find((n) => n.id === AS1)?.association).toBeUndefined()
    expect(canvas.props?.elements.edges.map((e) => e.id)).toEqual(expect.arrayContaining(["p1", "p2"]))
    expect(screen.queryByRole("button", { name: "Collapse associations" })).not.toBeInTheDocument()
  })
})


describe("GraphPage path view", () => {
  const SPONSOR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
  const E20: NeighbourhoodEdge = { id: "e20", type_key: "peer_of", source_id: FDE, target_id: OUTSIDER, label: "works with", inverse_label: "works with", is_symmetric: true }
  const E21: NeighbourhoodEdge = { id: "e21", type_key: "advises", source_id: OUTSIDER, target_id: PROJECT, label: "advises", inverse_label: "is advised by", is_symmetric: false }
  const E22: NeighbourhoodEdge = { id: "e22", type_key: "reports_to", source_id: SPONSOR, target_id: PM, label: "reports to", inverse_label: "manages", is_symmetric: false }
  const E23: NeighbourhoodEdge = { id: "e23", type_key: "sponsors", source_id: SPONSOR, target_id: PROJECT, label: "sponsors", inverse_label: "is sponsored by", is_symmetric: false }
  const threePaths: GraphPaths = {
    from_id: FDE,
    to_id: PROJECT,
    max_length: 4,
    paths: [
      { node_ids: [FDE, PM, PROJECT], relationship_ids: ["e2", "e1"] },
      { node_ids: [FDE, OUTSIDER, PROJECT], relationship_ids: ["e20", "e21"] },
      { node_ids: [FDE, PM, SPONSOR, PROJECT], relationship_ids: ["e2", "e22", "e23"] },
    ],
    nodes: [
      node(FDE, "Demo FDE A", PERSON_T, 0),
      node(PM, "Demo PM"),
      node(OUTSIDER, "Demo Outsider"),
      node(PROJECT, "Education Ontology", PROJECT_T, 2),
      node(SPONSOR, "Demo Sponsor", PERSON_T, 2),
    ],
    edges: [focusHood.edges[0], focusHood.edges[1], E20, E21, E22, E23],
    truncated: false,
  }
  const sentences = [
    "Demo FDE A → reports to → Demo PM → leads → Education Ontology",
    "Demo FDE A → works with → Demo Outsider → advises → Education Ontology",
    "Demo FDE A → reports to → Demo PM → manages → Demo Sponsor → sponsors → Education Ontology",
  ]

  /** Mounted like the route: GraphPage reads `path` from the URL, so navigation is the source of truth. */
  function Routed({ focus }: { focus: string }) {
    const search = useRouterState({ select: (s) => s.location.search as { path?: string } })
    return <GraphPage workspaceId={WS} focus={focus} depth={1} path={parsePath(search.path)} />
  }

  async function mountRouted(focus = PM, path?: string) {
    return renderWithProviders(<Routed focus={focus} />, {
      queryClient: createTestQueryClient(),
      initialPath: `/w/${WS}/graph?focus=${focus}${path ? `&path=${path}` : ""}`,
    })
  }

  function setupPaths(result: GraphPaths | { status: number; body: unknown } = threePaths, options: ServerOptions = {}) {
    return setup({
      extraEdges: [E20, E21, E22, E23],
      ...options,
      handler: (r) => {
        const custom = options.handler?.(r)
        if (custom) return custom
        if (!new URL(r.url).pathname.endsWith("/graph/paths")) return undefined
        return "status" in result ? jsonResponse(result.body, result.status) : jsonResponse(result)
      },
    })
  }

  const pathRequests = (fetchMock: ReturnType<typeof setup>) =>
    fetchMock.mock.calls.map(([r]) => new URL(r.url)).filter((u) => u.pathname.endsWith("/graph/paths"))

  it("P with two selected nodes shows paths, highlights them and writes path to the URL", async () => {
    const fetchMock = setupPaths()
    const { router } = await mountRouted()
    const widget = await canvasWidget()
    act(() => canvas.props!.on.select([FDE, PROJECT]))
    fireEvent.keyDown(widget, { key: "p" })

    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM, path: `${FDE},${PROJECT}` }))
    const request = await waitFor(() => pathRequests(fetchMock).at(-1)!)
    expect(request.pathname).toBe(`/api/v1/workspaces/${WS}/graph/paths`)
    expect(request.search).toBe(`?from_id=${FDE}&to_id=${PROJECT}&max_length=4&limit=3`)

    const panel = await screen.findByRole("region", { name: "Paths" })
    expect(within(panel).getByRole("heading", { name: "Paths from Demo FDE A to Education Ontology" })).toBeInTheDocument()
    const items = await within(panel).findAllByRole("listitem")
    expect(items.map((li) => li.querySelector("[data-path-sentence]")?.textContent)).toEqual(sentences)
    await waitFor(() => expect(canvas.props!.overlays).toEqual({ paths: threePaths.paths.map(pathElementIds), dimOthers: true }))
    expect(screen.getByTestId("graph-live")).toHaveTextContent("3 paths between Demo FDE A and Education Ontology. The shortest has 2 steps.")
  })

  it("P with one node opens the path dialog", async () => {
    setupPaths(threePaths, {
      handler: (r) => {
        const url = new URL(r.url)
        if (url.pathname.endsWith("/nodes") && r.method === "GET") {
          return jsonResponse({
            items: [
              { id: PM, display_name: "Demo PM", type: PERSON_T, is_draft: false, lifecycle: "active", version: 1, updated_at: "2026-01-01T00:00:00Z" },
              { id: OUTSIDER, display_name: "Demo Outsider", type: PERSON_T, is_draft: false, lifecycle: "active", version: 1, updated_at: "2026-01-01T00:00:00Z" },
            ],
            next_cursor: null,
          })
        }
        return undefined
      },
    })
    const { router } = await mountRouted()
    const widget = await canvasWidget()
    fireEvent.keyDown(widget, { key: "p" })
    const dialog = await screen.findByRole("dialog", { name: "Find a connection from Demo PM to…" })
    await userEvent.type(within(dialog).getByRole("searchbox"), "Demo")
    // The starting entity itself is not offered.
    await within(dialog).findByRole("button", { name: /demo outsider/i })
    expect(within(dialog).queryByRole("button", { name: /^demo pm/i })).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole("button", { name: /demo outsider/i }))
    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM, path: `${PM},${OUTSIDER}` }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("Show only this path highlights one path", async () => {
    setupPaths()
    await mountRouted(PM, `${FDE},${PROJECT}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    const items = await within(panel).findAllByRole("listitem")
    await userEvent.click(within(items[1]).getByRole("button", { name: "Show only this path" }))
    expect(within(items[1]).getByRole("button", { name: "Show only this path" })).toHaveAttribute("aria-pressed", "true")
    expect(canvas.props!.overlays).toEqual({ paths: [pathElementIds(threePaths.paths[1])], dimOthers: true })
    await userEvent.click(within(items[1]).getByRole("button", { name: "Show only this path" }))
    expect(canvas.props!.overlays).toEqual({ paths: threePaths.paths.map(pathElementIds), dimOthers: true })
  })

  it.each([
    [false, "No connection found within 4 steps."],
    [true, "No connection found within the search limits. The search hit its limits, so a connection may still exist."],
  ])("PathPanel distinguishes not found from cut short (truncated %s)", async (truncated, copy) => {
    setupPaths({ ...threePaths, paths: [], nodes: [], edges: [], truncated })
    await mountRouted(PM, `${FDE},${PROJECT}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    expect(await within(panel).findByText(copy)).toBeInTheDocument()
    expect(panel).not.toHaveTextContent(/not connected/i)
    expect(canvas.props!.overlays).toEqual({ paths: [] })
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent(copy))
    // The page live region is the single announcement channel: the panel repeats no live role.
    expect(within(panel).queryByRole("status")).not.toBeInTheDocument()
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument()
  })

  it("a cut-short result with paths carries the may-exist caveat in the panel and the live region", async () => {
    setupPaths({ ...threePaths, truncated: true })
    await mountRouted(PM, `${FDE},${PROJECT}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    expect(await within(panel).findByText("The search hit its limits, so other connections may exist.")).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByTestId("graph-live")).toHaveTextContent(
        "3 paths between Demo FDE A and Education Ontology. The shortest has 2 steps. The search hit its limits, so other connections may exist.",
      ),
    )
  })

  it("the path panel names ends outside the view even when nothing is found", async () => {
    const summary = (id: string, name: string) => ({
      id,
      display_name: name,
      type: PERSON_T,
      is_draft: false,
      lifecycle: "active",
      version: 1,
      properties: [],
      updated_at: "2026-01-01T00:00:00Z",
      claim: CLAIM,
    })
    setupPaths(
      { ...threePaths, from_id: OUTSIDER, to_id: SPONSOR, paths: [], nodes: [], edges: [], truncated: false },
      {
        handler: (r) => {
          const path = new URL(r.url).pathname
          if (path.endsWith(`/nodes/${OUTSIDER}`)) return jsonResponse(summary(OUTSIDER, "Demo Outsider"))
          if (path.endsWith(`/nodes/${SPONSOR}`)) return jsonResponse(summary(SPONSOR, "Demo Sponsor"))
          return undefined
        },
      },
    )
    await mountRouted(PM, `${OUTSIDER},${SPONSOR}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    expect(await within(panel).findByRole("heading", { name: "Paths from Demo Outsider to Demo Sponsor" })).toBeInTheDocument()
    expect(await within(panel).findByText("No connection found within 4 steps.")).toBeInTheDocument()
  })

  it("Esc inside the path panel clears the path and returns focus to the canvas", async () => {
    setupPaths()
    const { router } = await mountRouted(PM, `${FDE},${PROJECT}`)
    const widget = await canvasWidget()
    const panel = await screen.findByRole("region", { name: "Paths" })
    const items = await within(panel).findAllByRole("listitem")
    within(items[0]).getByRole("button", { name: "Show only this path" }).focus()
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM }))
    expect(screen.queryByRole("region", { name: "Paths" })).not.toBeInTheDocument()
    await waitFor(() => expect(widget).toHaveFocus())
  })

  it("path nodes outside the view are added without moving existing nodes", async () => {
    setupPaths()
    const { router } = await mountRouted()
    await canvasWidget()
    act(() => canvas.props!.on.positionsChanged({ [PM]: { x: 0, y: 0 }, [PROJECT]: { x: 200, y: 0 }, [FDE]: { x: -200, y: 0, pinned: true } }))
    const before = { ...canvas.props!.positions }
    act(() => canvas.props!.on.select([FDE, PROJECT]))
    await userEvent.click(screen.getByRole("button", { name: "Path" }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ path: `${FDE},${PROJECT}` }))
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toEqual(expect.arrayContaining([OUTSIDER, SPONSOR])))
    expect(canvas.props!.elements.edges.map((e) => e.id)).toEqual(expect.arrayContaining(["e20", "e21", "e22", "e23"]))
    // Incremental placement only: no layout run, existing positions untouched.
    expect(canvas.props!.layout).toMatchObject({ strategy: "incremental", runToken: 1 })
    expect(canvas.props!.positions).toEqual(before)
    // The canvas reports positions only for the nodes it placed.
    act(() => canvas.props!.on.positionsChanged({ [OUTSIDER]: { x: -100, y: 120 }, [SPONSOR]: { x: 100, y: 120 } }))
    expect(canvas.props!.positions).toEqual({ ...before, [OUTSIDER]: { x: -100, y: 120 }, [SPONSOR]: { x: 100, y: 120 } })
  })

  it("Esc clears the path and removes nodes only the path brought", async () => {
    setupPaths()
    const { router } = await mountRouted(PM, `${FDE},${PROJECT}`)
    const widget = await canvasWidget()
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(SPONSOR))
    act(() => canvas.props!.on.positionsChanged({ [PM]: { x: 0, y: 0 }, [SPONSOR]: { x: 50, y: 50 } }))
    const before = { ...canvas.props!.positions }
    // First Esc clears the selection, the next (empty selection) clears the path.
    fireEvent.keyDown(widget, { key: "Escape" })
    expect(router.state.location.search).toMatchObject({ path: `${FDE},${PROJECT}` })
    fireEvent.keyDown(widget, { key: "Escape" })
    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM }))
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id).sort()).toEqual([PM, PROJECT, FDE].sort()))
    expect(canvas.props!.overlays).toBeUndefined()
    expect(screen.queryByRole("region", { name: "Paths" })).not.toBeInTheDocument()
    expect(canvas.props!.positions).toEqual(before)
    expect(canvas.props!.layout.runToken).toBe(1)
  })

  it("Clear path removes the path", async () => {
    setupPaths()
    const { router } = await mountRouted(PM, `${FDE},${PROJECT}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    await userEvent.click(within(panel).getByRole("button", { name: "Clear path" }))
    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM }))
  })

  it("foreign path endpoint shows Not found in the path panel", async () => {
    setupPaths({ status: 404, body: { type: "not_found", title: "Not found", status: 404 } })
    await mountRouted(PM, `${PM},${STRANGER}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    expect(await within(panel).findByText("Not found")).toBeInTheDocument()
    expect(within(panel).getByText("One of these entities doesn't exist, or it isn't available to you.")).toBeInTheDocument()
    // The graph stays usable.
    expect(canvas.props!.elements.nodes).toHaveLength(3)
    fireEvent.keyDown(window, { key: "¬", code: "KeyL", altKey: true })
    expect(await screen.findByRole("list", { name: "Entities in view" })).toBeInTheDocument()
    expect(canvas.props!.overlays).toEqual({ paths: [] })
  })

  it("viewer can use path view", async () => {
    const fetchMock = setupPaths(threePaths, { role: "viewer" })
    const { router } = await mountRouted()
    const widget = await canvasWidget()
    await screen.findByRole("button", { name: /connect/i }) // viewer role loaded
    const pathButton = screen.getByRole("button", { name: "Path" })
    expect(pathButton).toHaveAttribute("aria-keyshortcuts", "P")
    expect(pathButton).not.toHaveAttribute("aria-disabled")
    act(() => canvas.props!.on.select([FDE, PROJECT]))
    fireEvent.keyDown(widget, { key: "p" })
    await waitFor(() => expect(router.state.location.search).toMatchObject({ path: `${FDE},${PROJECT}` }))
    expect(await screen.findAllByText(sentences[0])).not.toHaveLength(0)
    expect(fetchMock.mock.calls.some(([r]) => r.method !== "GET")).toBe(false)
  })

  it("ending a relationship on the shown path refetches the path and keeps positions", async () => {
    const removed = new Set<string>()
    const afterEnd: GraphPaths = { ...threePaths, paths: [threePaths.paths[1]], nodes: threePaths.nodes.filter((n) => n.id !== SPONSOR), edges: [E20, E21] }
    const fetchMock = setup({
      extraEdges: [E20, E21, E22, E23],
      removed,
      handler: (r) => {
        const path = new URL(r.url).pathname
        if (path.endsWith("/graph/paths")) return jsonResponse(removed.has("e1") ? afterEnd : threePaths)
        if (path.endsWith("/relationships/e1") && r.method === "GET") return jsonResponse(relationshipE1())
        if (path.endsWith("/relationships/e1/end") && r.method === "POST") {
          removed.add("e1")
          return jsonResponse(relationshipE1({ ended: true, version: 4 }))
        }
        return undefined
      },
    })
    await mountRouted(PM, `${FDE},${PROJECT}`)
    await canvasWidget()
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(SPONSOR))
    act(() =>
      canvas.props!.on.positionsChanged({
        [PM]: { x: 0, y: 0 },
        [PROJECT]: { x: 200, y: 0 },
        [FDE]: { x: -200, y: 0, pinned: true },
        [OUTSIDER]: { x: 0, y: 150 },
        [SPONSOR]: { x: 100, y: -150 },
      }),
    )
    const before = { ...canvas.props!.positions }
    const pathCalls = pathRequests(fetchMock).length
    expect(canvas.props!.overlays!.paths!.flat()).toContain("e1")

    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "End relationship" }))
    const dialog = await screen.findByRole("dialog", { name: "End relationship" })
    endYesterday(dialog)
    await userEvent.click(within(dialog).getByRole("button", { name: "End relationship" }))

    await waitFor(() => expect(pathRequests(fetchMock).length).toBeGreaterThan(pathCalls))
    // The ended edge leaves the graph and loses its highlight; the remaining path stays highlighted.
    await waitFor(() => expect(canvas.props!.overlays).toEqual({ paths: [pathElementIds(threePaths.paths[1])], dimOthers: true }))
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).not.toContain("e1"))
    expect(canvas.props!.positions).toEqual(before)
    expect(canvas.props!.layout.runToken).toBe(1)
  })

  it("legend explains the path highlight while a path is shown", async () => {
    setupPaths()
    await mountRouted(PM, `${FDE},${PROJECT}`)
    const legend = await screen.findByRole("complementary", { name: "Legend" })
    expect(within(legend).getByText("Highlighted: path; others dimmed")).toBeInTheDocument()
    await userEvent.click(await screen.findByRole("button", { name: "Clear path" }))
    await waitFor(() => expect(within(legend).queryByText("Highlighted: path; others dimmed")).not.toBeInTheDocument())
  })
})

/** GET …/relationships/e1 (RelationshipOut): Demo PM leads Education Ontology, from March 2026, open-ended. */
function relationshipE1(overrides: Record<string, unknown> = {}) {
  return {
    id: "e1",
    type: { id: "77777777-7777-4777-8777-777777777773", key: "leads", label: "Leads", is_symmetric: false },
    source: { id: PM, display_name: "Demo PM", type_key: "person" },
    target: { id: PROJECT, display_name: "Education Ontology", type_key: "project" },
    label_from_source: "leads",
    label_from_target: "is led by",
    lifecycle: "active",
    version: 3,
    ended: false,
    possible_duplicate_ids: [] as string[],
    validity: { from: { date: "2026-03-01", precision: "month" }, to: { status: "open" } },
    context: { id: PROJECT, display_name: "Education Ontology", type: PROJECT_T },
    created_at: "2026-03-01T00:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
    claim: CLAIM,
    ...overrides,
  }
}

const leadsType: RelationshipType = {
  ...peers,
  id: "77777777-7777-4777-8777-777777777773",
  key: "leads",
  label: "Leads",
  forward_label: "leads",
  inverse_label: "is led by",
  is_symmetric: false,
  source_types: [PERSON_T],
  target_types: [PROJECT_T],
}

/** Server for relationship-inspector tests: GET e1, and End/Delete remove it from every graph read. */
const TODAY = new Date().toISOString().slice(0, 10)
const YESTERDAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)

/** In the open End dialog: a past end date, so the relationship has ended and leaves the graph. */
function endYesterday(dialog: HTMLElement) {
  fireEvent.change(within(dialog).getByLabelText("End date"), { target: { value: YESTERDAY } })
}

/**
 * GET e1; End and Delete remove it from every graph read. A same-day End (valid_to today or later) keeps it on the
 * graph, like the server's "ended = known end before today". PATCH applies the patch to later GETs.
 */
function setupRelationship(options: ServerOptions & { relationship?: Record<string, unknown>; writeStatus?: number } = {}) {
  const removed = new Set<string>()
  let current: Record<string, unknown> = { ...options.relationship }
  const fetchMock = setup({
    ...options,
    removed,
    handler: (r) => {
      const custom = options.handler?.(r)
      if (custom) return custom
      const path = new URL(r.url).pathname
      if (path.endsWith("/relationships/e1") && r.method === "GET") {
        return removed.has("e1") ? jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404) : jsonResponse(relationshipE1(current))
      }
      const write = (path.endsWith("/relationships/e1/end") || path.endsWith("/relationships/e1/delete")) && r.method === "POST"
      if (write || (path.endsWith("/relationships/e1") && r.method === "PATCH")) {
        if (options.writeStatus === 403) return jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403, detail: "Your role does not allow this action." }, 403)
        if (options.writeStatus === 409) return jsonResponse({ type: "version_conflict", title: "Conflict", status: 409 }, 409)
        return r
          .clone()
          .text()
          .then((text) => {
            const body = text ? (JSON.parse(text) as Record<string, unknown>) : {}
            if (r.method === "PATCH") {
              current = { ...current, ...("context_node_id" in body && body.context_node_id === null ? { context: null } : {}), version: 4 }
            } else if (path.endsWith("/end")) {
              const validTo = body.valid_to as { date: string; precision: string }
              current = { ...current, validity: { from: { date: "2026-03-01", precision: "month" }, to: validTo }, version: 4 }
              if (validTo.date < TODAY) removed.add("e1")
            } else {
              removed.add("e1")
            }
            return jsonResponse(relationshipE1(current))
          })
      }
      return undefined
    },
  })
  return fetchMock
}

const positionsOf = () => ({ ...canvas.props!.positions })
const graphReads = (fetchMock: ReturnType<typeof setup>) =>
  fetchMock.mock.calls.filter(([r]) => /\/graph\/(neighbourhood|edges)$/.test(new URL(r.url).pathname)).length

describe("GraphPage inspector, legend and keyboard", () => {
  it("clicking an edge opens the relationship inspector", async () => {
    setupRelationship({ relationship: { possible_duplicate_ids: ["e7"] } })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
    expect(within(panel).getByText("in Education Ontology")).toBeInTheDocument()
    expect(within(panel).getByText("Possible duplicate")).toBeInTheDocument()
    // Focus moves to the panel heading on open.
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveFocus()
    // The layout did not change for opening a panel.
    expect(canvas.props!.layout.runToken).toBe(1)
  })

  it("accessible list offers relationship details", async () => {
    setupRelationship()
    await mount(PM)
    await canvasWidget()
    fireEvent.keyDown(window, { key: "¬", code: "KeyL", altKey: true })
    const list = await screen.findByRole("list", { name: "Entities in view" })
    await userEvent.click(within(list).getByRole("button", { name: "Relationship details: Demo PM leads Education Ontology" }))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
    // No possible duplicates → no tag.
    expect(within(panel).queryByText("Possible duplicate")).not.toBeInTheDocument()
  })

  it("editor ends a relationship from the inspector", async () => {
    const fetchMock = setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.positionsChanged({ [PM]: { x: 0, y: 0 }, [PROJECT]: { x: 200, y: 0, pinned: true }, [FDE]: { x: -200, y: 0 } }))
    const before = positionsOf()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "End relationship" }))
    const dialog = await screen.findByRole("dialog", { name: "End relationship" })
    const readsBefore = graphReads(fetchMock)
    endYesterday(dialog)
    await userEvent.click(within(dialog).getByRole("button", { name: "End relationship" }))

    const end = await waitFor(() => fetchMock.mock.calls.map(([r]) => r).find((r) => r.method === "POST")!)
    expect(new URL(end.url).pathname).toBe(`/api/v1/workspaces/${WS}/relationships/e1/end`)
    expect(end.headers.get("If-Match")).toBe('"3"')

    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).not.toContain("e1"))
    expect(graphReads(fetchMock)).toBeGreaterThan(readsBefore)
    expect(screen.queryByRole("complementary", { name: "Demo PM leads Education Ontology" })).not.toBeInTheDocument()
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Relationship ended. The graph shows current relationships only.")
    // Layout is not a fact: no node moved and no layout ran.
    expect(canvas.props!.positions).toEqual(before)
    expect(canvas.props!.layout.runToken).toBe(1)
    expect(canvas.props!.elements.nodes.map((n) => n.id).sort()).toEqual([PM, PROJECT, FDE].sort())
  })

  it("delete from the inspector needs confirmation", async () => {
    const fetchMock = setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "Delete" }))
    const dialog = await screen.findByRole("alertdialog", { name: "Delete relationship (entered in error)" })
    // Nothing is sent before the confirmation.
    expect(fetchMock.mock.calls.some(([r]) => r.method === "POST")).toBe(false)
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    const del = await waitFor(() => fetchMock.mock.calls.map(([r]) => r).find((r) => r.method === "POST")!)
    expect(new URL(del.url).pathname).toBe(`/api/v1/workspaces/${WS}/relationships/e1/delete`)
    expect(JSON.parse(await del.clone().text())).toEqual({ confirm: true })
    await waitFor(() => expect(canvas.props!.elements.edges.map((e) => e.id)).not.toContain("e1"))
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Relationship deleted.")
  })

  it("a forced end the server refuses shows the 403", async () => {
    setupRelationship({ writeStatus: 403 })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "End relationship" }))
    const dialog = await screen.findByRole("dialog", { name: "End relationship" })
    await userEvent.click(within(dialog).getByRole("button", { name: "End relationship" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/your role doesn't allow this action/i)
    expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e1")
  })

  it("viewer sees a read-only relationship inspector", async () => {
    setupRelationship({ role: "viewer" })
    await mount(PM)
    await canvasWidget()
    await screen.findByRole("button", { name: /connect/i }) // viewer role loaded
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
    expect(within(panel).queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
    expect(within(panel).queryByRole("button", { name: /end relationship/i })).not.toBeInTheDocument()
    expect(within(panel).queryByRole("button", { name: /delete/i })).not.toBeInTheDocument()
  })

  it("a relationship that no longer exists says so", async () => {
    setupRelationship({
      handler: (r) =>
        new URL(r.url).pathname.endsWith("/relationships/e1") ? jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404) : undefined,
    })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    expect(await screen.findByText("This relationship no longer exists.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(screen.queryByText("This relationship no longer exists.")).not.toBeInTheDocument()
    expect(screen.getByRole("application")).toHaveFocus()
  })

  it("relationship inspector shows the Internal only tag", async () => {
    setupRelationship({ relationship: { claim: { ...CLAIM, effective_distribution: "internal_only", effective_reasons: ["endpoint"] } } })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    const label = await within(panel).findByText("Internal only (from a connected entity)")
    const tag = label.closest<HTMLElement>("[data-slot='internal-only-tag']")!
    expect(tag).toHaveTextContent(/^⊘\s*Internal only \(from a connected entity\)$/)
    expect(tag).toHaveAccessibleDescription("Visible to all workspace members. Excluded from exports, client handovers and templates.")
    expect(within(panel).getAllByText(/Internal only/)).toHaveLength(1)
  })

  it("relationship inspector shows no Internal only tag for a standard relationship", async () => {
    setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
    expect(within(panel).queryByText(/Internal only/)).not.toBeInTheDocument()
  })

  it("node inspector shows properties, Internal only and Incomplete", async () => {
    const AS1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    const ASSIGNMENT_T = { id: "66666666-6666-4666-8666-666666666663", key: "assignment", label: "Assignment", color: null }
    const propDef = (key: string, label: string, order: number) => ({
      id: `77777777-7777-4777-8777-77777777770${order}`,
      key,
      label,
      description: null,
      datatype: "short_text",
      required_for_complete: false,
      is_personal_data: false,
      distribution_default: "standard",
      default_value: null,
      is_temporal: false,
      options: [],
      constraints: {},
      display_order: order,
      version: 1,
    })
    const assignmentType = {
      ...ASSIGNMENT_T,
      description: null,
      icon: null,
      icon_unrecognised: false,
      is_association: true,
      is_context_capable: false,
      distribution_default: "standard",
      archived_at: null,
      version: 1,
      properties: [propDef("role", "Role", 1), propDef("rate", "Rate", 2), propDef("notes", "Notes", 3), propDef("scope", "Scope", 4)],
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
      ],
    }
    const hood: Neighbourhood = {
      ...focusHood,
      nodes: [...focusHood.nodes, node(AS1, "Demo Assignment", ASSIGNMENT_T)],
      edges: [...focusHood.edges, { id: "p2", type_key: "assigned_to", source_id: AS1, target_id: PM, label: "assigned to", inverse_label: "has assignment", is_symmetric: false }],
      total_nodes: 4,
    }
    setup({
      hood,
      handler: (r) => {
        const path = new URL(r.url).pathname
        if (path.endsWith("/node-types")) return jsonResponse([PERSON_T, PROJECT_T, assignmentType])
        if (path.endsWith(`/nodes/${AS1}`)) {
          return jsonResponse({
            id: AS1,
            type: { id: ASSIGNMENT_T.id, key: "assignment", label: "Assignment" },
            display_name: "Demo Assignment",
            is_draft: false,
            lifecycle: "active",
            distribution: "internal_only",
            version: 2,
            claim: { ...CLAIM, distribution: "internal_only", effective_distribution: "internal_only", effective_reasons: ["record"] },
            properties: {
              role: { id: "v1", state: "value", value: "Synthetic lead role", version: 1, conformance: "ok", claim: CLAIM },
              notes: { id: "v2", state: "empty", version: 1, conformance: "ok", claim: CLAIM },
              scope: { id: "v3", state: "none", version: 1, conformance: "ok", claim: CLAIM },
            },
            missing_required: [],
            saved_as_draft: false,
            aliases: [],
            participants: [],
            missing_participants: ["assignee"],
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-02T00:00:00Z",
          })
        }
        return undefined
      },
    })
    await mount(PM)
    await canvasWidget()
    fireEvent.keyDown(window, { key: "¬", code: "KeyL", altKey: true })
    await userEvent.click(await screen.findByRole("button", { name: "Details for Demo Assignment" }))
    const panel = await screen.findByRole("complementary", { name: "Demo Assignment" })
    const props = await within(panel).findByRole("region", { name: "Properties" })
    expect(within(props).getByRole("group", { name: "Role" })).toHaveTextContent("Synthetic lead role")
    // Unknown (nothing recorded), Empty and Not applicable stay distinct.
    expect(within(props).getByRole("group", { name: "Rate" })).toHaveTextContent("Unknown")
    expect(within(props).getByRole("group", { name: "Notes" })).toHaveTextContent("Empty")
    expect(within(props).getByRole("group", { name: "Scope" })).toHaveTextContent("Not applicable")
    expect(within(panel).getByText("Internal only")).toBeInTheDocument()
    expect(within(panel).getByText("⊘")).toBeInTheDocument()
    expect(within(panel).getByText("Incomplete — missing: Assignee")).toBeInTheDocument()
  })

  it("⇧E collapses an expansion", async () => {
    const E30: NeighbourhoodEdge = { id: "e30", type_key: "advises", source_id: OUTSIDER, target_id: PROJECT, label: "advises", inverse_label: "is advised by", is_symmetric: false }
    const project4: Neighbourhood = { ...projectHood, nodes: [...projectHood.nodes, node(OUTSIDER, "Demo Outsider")], edges: [...projectHood.edges, E30], total_nodes: 4 }
    setup({
      extraEdges: [E30],
      handler: (r) => {
        const url = new URL(r.url)
        return url.pathname.endsWith("/graph/neighbourhood") && url.searchParams.get("focus") === PROJECT ? jsonResponse(project4) : undefined
      },
    })
    await mount(PROJECT)
    const widget = await canvasWidget()
    await waitFor(() => expect(canvas.props!.elements.nodes).toHaveLength(4))
    act(() => canvas.props!.on.select([PM]))
    fireEvent.keyDown(widget, { key: "e" })
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).toContain(FDE))
    act(() =>
      canvas.props!.on.positionsChanged({
        [PROJECT]: { x: 0, y: 0 },
        [PM]: { x: 100, y: 0, pinned: true },
        [NEW_PERSON]: { x: -100, y: 0 },
        [OUTSIDER]: { x: 0, y: 100 },
        [FDE]: { x: 200, y: 0 },
      }),
    )
    const before = positionsOf()

    fireEvent.keyDown(widget, { key: "E", shiftKey: true })
    await waitFor(() => expect(canvas.props!.elements.nodes.map((n) => n.id)).not.toContain(FDE))
    expect(canvas.props!.elements.nodes.map((n) => n.id).sort()).toEqual([PROJECT, PM, NEW_PERSON, OUTSIDER].sort())
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Collapsed Demo PM. 4 entities in view.")
    for (const id of [PROJECT, PM, NEW_PERSON, OUTSIDER]) expect(canvas.props!.positions[id]).toEqual(before[id])
    expect(canvas.props!.layout).toMatchObject({ strategy: "incremental", runToken: 1 })

    fireEvent.keyDown(widget, { key: "E", shiftKey: true })
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Demo PM has no expansion to collapse")
  })

  it("Tab into the canvas announces the active entity", async () => {
    setup()
    await mount(PM)
    const widget = await canvasWidget()
    act(() => canvas.props!.on.select([PROJECT]))
    act(() => canvas.props!.on.select([]))
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Selection cleared")
    fireEvent.focus(widget)
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent("Education Ontology, Project, 1 relationship in view"))
    // One live region on the page: the announcement is not repeated elsewhere.
    expect(document.querySelectorAll("[aria-live]")).toHaveLength(1)

    // Tab out and back in: the text is cleared first, so the same sentence is announced again.
    fireEvent.blur(widget)
    fireEvent.focus(widget)
    expect(screen.getByTestId("graph-live").textContent).toBe("")
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent("Education Ontology, Project, 1 relationship in view"))
  })

  it("Tab into the canvas announces the active relationship when one is active", async () => {
    setup()
    await mount(PM)
    const widget = await canvasWidget()
    fireEvent.keyDown(widget, { key: "]" })
    expect(canvas.props!.activeId).toBe("e1")
    fireEvent.blur(widget)
    fireEvent.focus(widget)
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent("Demo PM leads Education Ontology"))
  })

  it("drag-to-connect and C send the same create request", async () => {
    const fetchMock = setup({ handler: (r) => (new URL(r.url).pathname.endsWith("/relationship-types") ? jsonResponse([peers, leadsType]) : undefined) })
    await mount(PM)
    const widget = await canvasWidget()
    await waitFor(() => expect(canvas.props!.interaction.connect).toBe(true))
    const connectOnce = async () => {
      const dialog = await screen.findByRole("dialog")
      await userEvent.click(await within(dialog).findByRole("radio", { name: /demo pm leads education ontology/i }))
      await userEvent.click(within(dialog).getByRole("button", { name: "Connect" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    }
    // Drag: the canvas reports a completed drag as connectRequest(source, target).
    act(() => canvas.props!.on.connectRequest(PM, PROJECT))
    await connectOnce()
    // Keyboard: the same two entities selected, then C.
    act(() => canvas.props!.on.select([PM, PROJECT]))
    widget.focus()
    fireEvent.keyDown(widget, { key: "c" })
    await connectOnce()

    const posts = fetchMock.mock.calls.map(([r]) => r).filter((r) => r.method === "POST")
    expect(posts).toHaveLength(2)
    const bodies = await Promise.all(posts.map((r) => r.clone().text()))
    expect(posts[0].url).toBe(posts[1].url)
    expect(new URL(posts[0].url).pathname).toBe(`/api/v1/workspaces/${WS}/relationships`)
    expect(bodies[0]).toBe(bodies[1])
    expect(JSON.parse(bodies[0])).toEqual({ relationship_type_key: "leads", source_id: PM, target_id: PROJECT })
  })

  it("legend lists relationship types in view and the association entry", async () => {
    const collab: NeighbourhoodEdge = { id: "e40", type_key: "collaborates_with", source_id: PM, target_id: FDE, label: "collaborates with", inverse_label: "collaborates with", is_symmetric: true }
    setup({ hood: { ...focusHood, edges: [...focusHood.edges, collab] } })
    await mount(PM)
    await canvasWidget()
    const legend = screen.getByRole("complementary", { name: "Legend" })
    expect(within(legend).getByText("leads → directed")).toBeInTheDocument()
    expect(within(legend).getByText("reports to → directed")).toBeInTheDocument()
    expect(within(legend).getByText("collaborates with ↔ symmetric")).toBeInTheDocument()
    // Nothing collapsed and no path: neither entry.
    expect(within(legend).queryByText("⬡ association drawn as an edge")).not.toBeInTheDocument()
    expect(within(legend).queryByText("Highlighted: path; others dimmed")).not.toBeInTheDocument()
    const keys = within(legend).getByText(/^Keys:/)
    expect(keys).toHaveTextContent("P path")
    expect(keys).toHaveTextContent("⇧E collapse")
  })

  it("legend shows the association entry only while something is collapsed", async () => {
    const ASSIGNMENT_T = { id: "66666666-6666-4666-8666-666666666663", key: "assignment", label: "Assignment", color: null }
    const AS1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    const assignment = { ...node(AS1, "Demo FDE A – Education Ontology", ASSIGNMENT_T), collapse: { source_id: FDE, target_id: PROJECT, edge_ids: ["p1", "p2"] } }
    const participantEdges: NeighbourhoodEdge[] = [
      { id: "p1", type_key: "assigned_person", source_id: AS1, target_id: FDE, label: "assigns", inverse_label: "assigned through", is_symmetric: false },
      { id: "p2", type_key: "assigned_to", source_id: AS1, target_id: PROJECT, label: "assigned to", inverse_label: "has assignment", is_symmetric: false },
    ]
    setup({ hood: { ...focusHood, nodes: [...focusHood.nodes, assignment], edges: [...focusHood.edges, ...participantEdges], total_nodes: 4 } })
    await mount(PM)
    await canvasWidget()
    const legend = screen.getByRole("complementary", { name: "Legend" })
    expect(await within(legend).findByText("⬡ association drawn as an edge")).toBeInTheDocument()
    // Participant edges drawn as the association are not listed as types in view.
    expect(within(legend).queryByText("assigns → directed")).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Collapse associations" }))
    expect(within(legend).queryByText("⬡ association drawn as an edge")).not.toBeInTheDocument()
    expect(within(legend).getByText("assigns → directed")).toBeInTheDocument()
  })
})

describe("GraphPage inspector fix round 1", () => {
  it("a same-day end keeps the relationship on the graph and says when it ends", async () => {
    const fetchMock = setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "End relationship" }))
    const dialog = await screen.findByRole("dialog", { name: "End relationship" })
    // The default end date is today (UTC).
    expect(within(dialog).getByLabelText("End date")).toHaveValue(TODAY)
    await userEvent.click(within(dialog).getByRole("button", { name: "End relationship" }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.url.endsWith("/relationships/e1/end"))).toBe(true))

    await waitFor(() =>
      expect(screen.getByTestId("graph-live")).toHaveTextContent(
        `Relationship ends on ${formatDateValue(TODAY, "day")}. It stays on the graph until that day has passed.`,
      ),
    )
    expect(screen.getByTestId("graph-live")).not.toHaveTextContent(/current relationships only/)
    // The panel stays open, refreshed with the end; End is no longer offered; focus stays in the panel.
    expect(screen.getByRole("complementary", { name: "Demo PM leads Education Ontology" })).toBeInTheDocument()
    await waitFor(() => expect(within(panel).getByText(`Mar 2026 → ${formatDateValue(TODAY, "day")}`)).toBeInTheDocument())
    expect(within(panel).queryByRole("button", { name: "End relationship" })).not.toBeInTheDocument()
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true))
    // The server still shows it today, so the edge stays.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e1")
  })

  it("editor edits a relationship from the inspector", async () => {
    const fetchMock = setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.positionsChanged({ [PM]: { x: 0, y: 0 }, [PROJECT]: { x: 200, y: 0 } }))
    const before = positionsOf()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("in Education Ontology")).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole("button", { name: "Edit" }))
    const dialog = await screen.findByRole("dialog", { name: "Edit relationship" })
    const picker = within(dialog).getByRole("group", { name: "Context (optional)" })
    await userEvent.click(within(picker).getByRole("button", { name: /clear context/i }))
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))

    const patch = await waitFor(() => fetchMock.mock.calls.map(([r]) => r).find((r) => r.method === "PATCH")!)
    expect(new URL(patch.url).pathname).toBe(`/api/v1/workspaces/${WS}/relationships/e1`)
    expect(patch.headers.get("If-Match")).toBe('"3"')
    expect(JSON.parse(await patch.clone().text())).toEqual({ context_node_id: null })
    // The panel refreshes in place; no layout change.
    await waitFor(() => expect(within(panel).queryByText("in Education Ontology")).not.toBeInTheDocument())
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(canvas.props!.positions).toEqual(before)
    expect(canvas.props!.layout.runToken).toBe(1)
  })

  it("a stale version on End offers Reload latest and refreshes the panel", async () => {
    const fetchMock = setupRelationship({ writeStatus: 409 })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "End relationship" }))
    const dialog = await screen.findByRole("dialog", { name: "End relationship" })
    await userEvent.click(within(dialog).getByRole("button", { name: "End relationship" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This changed while you were working. Reload to see the latest version.")
    const gets = () => fetchMock.mock.calls.filter(([r]) => r.method === "GET" && r.url.endsWith("/relationships/e1")).length
    const getsBefore = gets()
    await userEvent.click(within(dialog).getByRole("button", { name: "Reload latest" }))
    await waitFor(() => expect(gets()).toBeGreaterThan(getsBefore))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByRole("complementary", { name: "Demo PM leads Education Ontology" })).toBeInTheDocument()
    expect(canvas.props!.elements.edges.map((e) => e.id)).toContain("e1")
  })

  it("Esc inside a panel closes it and returns focus to the canvas", async () => {
    setupRelationship()
    await mount(PM)
    const widget = await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await within(panel).findByText("Mar 2026 → open")
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveFocus()
    await userEvent.keyboard("{Escape}")
    expect(screen.queryByRole("complementary", { name: "Demo PM leads Education Ontology" })).not.toBeInTheDocument()
    await waitFor(() => expect(widget).toHaveFocus())

    // The node panel too (Enter on an active edge follows it, so make a node active first).
    act(() => canvas.props!.on.select([PM]))
    fireEvent.keyDown(widget, { key: "Enter" })
    const nodePanel = await screen.findByRole("complementary", { name: "Demo PM" })
    await waitFor(() => expect(within(nodePanel).getByRole("heading", { level: 2 })).toHaveFocus())
    await userEvent.keyboard("{Escape}")
    expect(screen.queryByRole("complementary", { name: "Demo PM" })).not.toBeInTheDocument()
    await waitFor(() => expect(widget).toHaveFocus())
  })

  it("Esc in a dialog closes only the dialog, not the panel", async () => {
    setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    await userEvent.click(await within(panel).findByRole("button", { name: "End relationship" }))
    await screen.findByRole("dialog", { name: "End relationship" })
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    expect(screen.getByRole("complementary", { name: "Demo PM leads Education Ontology" })).toBeInTheDocument()
  })

  it("moving between nodes keeps an open relationship panel and never steals focus from the canvas", async () => {
    setupRelationship()
    await mount(PM)
    const widget = await canvasWidget()
    canvas.positions = { [PM]: { x: 0, y: 0 }, [PROJECT]: { x: 200, y: 0 }, [FDE]: { x: -200, y: 0 } }
    act(() => canvas.props!.on.select(["e1"]))
    await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    widget.focus()
    // From an active edge the first arrow lands on a node, the next moves spatially.
    fireEvent.keyDown(widget, { key: "ArrowRight" })
    fireEvent.keyDown(widget, { key: "ArrowRight" })
    expect(canvas.props!.selection).toEqual([PROJECT])
    expect(screen.getByRole("complementary", { name: "Demo PM leads Education Ontology" })).toBeInTheDocument()
    expect(widget).toHaveFocus()

    // An explicitly opened node panel follows the selection, but focus stays on the canvas while moving.
    fireEvent.keyDown(widget, { key: "Enter" })
    const nodePanel = await screen.findByRole("complementary", { name: "Education Ontology" })
    await waitFor(() => expect(within(nodePanel).getByRole("heading", { level: 2 })).toHaveFocus())
    widget.focus()
    fireEvent.keyDown(widget, { key: "ArrowLeft" })
    expect(await screen.findByRole("complementary", { name: "Demo PM" })).toBeInTheDocument()
    expect(widget).toHaveFocus()
  })
})
