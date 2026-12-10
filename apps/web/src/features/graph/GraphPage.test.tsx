import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRouterState } from "@tanstack/react-router"
import { useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { RelationshipType, Role } from "@/api/types"
import type { GraphCanvasHandle, GraphCanvasProps } from "@/graph/types"
import { seedFromString } from "@/graph/seed"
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
  }
}

interface ServerOptions {
  role?: Role
  hood?: Neighbourhood
  handler?: (r: Request) => Response | undefined
  /** Whether neighbourhood responses include the new edge after the POST. */
  returnsEdgeAfterPost?: boolean
  /** Neighbourhood and edge-set responses after the POST wait for this. */
  gate?: Promise<void>
  /** Further relationships that exist on the server (returned by GET /graph/edges). */
  extraEdges?: NeighbourhoodEdge[]
  /** The relationship the server holds after the POST (default E9). */
  postedEdge?: NeighbourhoodEdge
}

function setup({ role = "editor", hood = focusHood, handler, returnsEdgeAfterPost = true, gate, extraEdges = [], postedEdge = E9 }: ServerOptions = {}) {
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
      const data = focus === PROJECT ? projectHood : hood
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
      const edges = serverEdges().filter((e) => ids.has(e.source_id) && ids.has(e.target_id) && !seen.has(e.id) && seen.add(e.id))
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
    [true, "No connection found within the search limits. Some well-connected entities were not searched through, so a connection may still exist."],
  ])("PathPanel distinguishes not found from cut short (truncated %s)", async (truncated, copy) => {
    setupPaths({ ...threePaths, paths: [], nodes: [], edges: [], truncated })
    await mountRouted(PM, `${FDE},${PROJECT}`)
    const panel = await screen.findByRole("region", { name: "Paths" })
    expect(await within(panel).findByText(copy)).toBeInTheDocument()
    expect(panel).not.toHaveTextContent(/not connected/i)
    expect(canvas.props!.overlays).toEqual({ paths: [] })
    await waitFor(() => expect(screen.getByTestId("graph-live")).toHaveTextContent(copy))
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
})
