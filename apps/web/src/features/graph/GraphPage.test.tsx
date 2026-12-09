import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { RelationshipType, Role } from "@/api/types"
import type { GraphCanvasHandle, GraphCanvasProps } from "@/graph/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import type { Neighbourhood, NeighbourhoodNode } from "./api"
import { GraphPage } from "./GraphPage"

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
  source_types: [PERSON_T],
  target_types: [PERSON_T],
  archived_at: null,
  version: 1,
}

function setup({ role = "editor" as Role, hood = focusHood, handler }: { role?: Role; hood?: Neighbourhood; handler?: (r: Request) => Response | undefined } = {}) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const custom = handler?.(request)
    if (custom) return custom
    const url = new URL(request.url)
    const path = url.pathname
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic", data_flag: "synthetic", role })
    if (path.endsWith("/graph/neighbourhood")) {
      const focus = url.searchParams.get("focus")
      return jsonResponse(focus === PROJECT ? projectHood : hood)
    }
    if (path.endsWith("/relationship-types")) return jsonResponse([peers])
    if (path.endsWith("/node-types")) return jsonResponse([])
    if (path.endsWith("/relationships") && request.method === "POST") {
      return jsonResponse(
        {
          id: "e9",
          type: { id: peers.id, key: "peer_of", label: "Peer of", is_symmetric: true },
          source: { id: PM, display_name: "Demo PM", type_key: "person" },
          target: { id: FDE, display_name: "Demo FDE A", type_key: "person" },
          label_from_source: "works with",
          label_from_target: "works with",
          lifecycle: "active",
          version: 1,
        },
        201,
      )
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
    expect(canvas.props!.layout).toEqual({ strategy: "organic", runToken: 1 })

    // ⌥L opens the list: focus → labels from its point of view → neighbours.
    fireEvent.keyDown(window, { key: "¬", code: "KeyL", altKey: true })
    const list = await screen.findByRole("list", { name: "Entities in view" })
    expect(within(list).getByRole("list", { name: "Demo PM leads" })).toHaveTextContent("Education Ontology")
    expect(within(list).getByRole("list", { name: "Demo PM manages" })).toHaveTextContent("Demo FDE A")

    // Same selection model: choosing in the list selects on the canvas and announces it.
    await userEvent.click(within(list).getByRole("button", { name: "Demo PM leads Education Ontology" }))
    expect(canvas.props!.selection).toEqual([PROJECT])
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Education Ontology, Project, 1 relationship, selected")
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
    expect(screen.getByTestId("graph-live")).toHaveTextContent("Demo PM, Person, 2 relationships, selected")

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
    expect(await screen.findByText(/Showing 3 of 812 — refine filters or/)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "open the table" })).toHaveAttribute("href", `/w/${WS}/entities`)
  })

  it("viewer has no connect affordance", async () => {
    setup({ role: "viewer" })
    await mount(PM)
    const widget = await canvasWidget()
    await waitFor(() => expect(screen.getByRole("button", { name: /fit/i })).toBeInTheDocument())
    expect(screen.queryByRole("button", { name: /connect/i })).not.toBeInTheDocument()
    expect(canvas.props!.interaction.connect).toBe(false)
    expect(canvas.props!.interaction.connectMode).toBe(false)
    fireEvent.keyDown(widget, { key: "c" })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByTestId("graph-live")).toHaveTextContent(/view only/i)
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
    expect(canvas.props!.layout).toEqual({ strategy: "incremental" })
    expect(canvas.props!.positions).toEqual({ [PM]: { x: 5, y: 6 } })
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
})
