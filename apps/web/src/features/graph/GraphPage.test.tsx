import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { RelationshipType, Role } from "@/api/types"
import type { GraphCanvasHandle, GraphCanvasProps } from "@/graph/types"
import { seedFromString } from "@/graph/seed"
import { CLAIM } from "@/test/claims"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import type { Neighbourhood, NeighbourhoodEdge, NeighbourhoodNode } from "./api"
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
const OUTSIDER = "ffffffff-ffff-4fff-8fff-ffffffffffff"
const PERSON_T = { id: "66666666-6666-4666-8666-666666666661", key: "person", label: "Person", color: "#2a9d8f", can_have_events: true }
const PROJECT_T = { id: "66666666-6666-4666-8666-666666666662", key: "project", label: "Project", color: null, can_have_events: true }
const COMPANY = {
  id: "55555555-5555-4555-8555-555555555551", built_in: null, name: "Company", node_type_ids: [PERSON_T.id], version: 1,
  values: [{ id: "partner", key: null, name: "Delivery Partner A", orientation: "horizontal", version: 1 }],
}
const TEAM = {
  id: "55555555-5555-4555-8555-555555555552", built_in: null, name: "Team", node_type_ids: [PERSON_T.id], version: 1,
  values: [{ id: "training", key: null, name: "Training", orientation: "vertical", version: 1 }],
}

const node = (id: string, name: string, type: NeighbourhoodNode["type"] = PERSON_T, depth = 1): NeighbourhoodNode => ({
  id, display_name: name, type, is_draft: false, depth, expandable: true,
  neighbour_count: 0, cross_group_neighbour_count: 0,
})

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
  allow_self_loop: false, is_acyclic: false, is_ownership: false,
  context_types: null,
  max_per_source: null,
  max_per_target: null,
  cardinality_scope: "global",
  duplicate_policy: "flag_overlapping",
  source_types: [PERSON_T],
  target_types: [PERSON_T],
  archived_at: null,
  version: 1,
}

interface ServerOptions {
  role?: Role
  hood?: Neighbourhood
  handler?: (r: Request) => Response | Promise<Response> | undefined
  /** Further relationships that exist on the server (returned by GET /graph/edges). */
  extraEdges?: NeighbourhoodEdge[]
  /** Relationship ids the server no longer shows (ended or deleted); mutable during a test. */
  removed?: Set<string>
}

function setup({
  role = "editor",
  hood = focusHood,
  handler,
  extraEdges = [],
  removed = new Set<string>(),
}: ServerOptions = {}) {
  setCsrfToken("csrf-synthetic-token")
  /** Server-side graph: every relationship among active nodes, as GET /graph/edges sees it. */
  const serverEdges = () => [...hood.edges, ...projectHood.edges, ...extraEdges]
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const url = new URL(request.url)
    const path = url.pathname
    const custom = handler?.(request)
    if (custom) return custom
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic", role })
    if (path.endsWith("/graph/neighbourhood")) {
      const focus = url.searchParams.get("focus")
      const raw = focus === PROJECT ? projectHood : hood
      return jsonResponse({ ...raw, edges: raw.edges.filter((e) => !removed.has(e.id)) })
    }
    if (path.endsWith("/graph/edges")) {
      const ids = new Set((url.searchParams.get("ids") ?? "").split(","))
      const seen = new Set<string>()
      const edges = serverEdges().filter((e) => !removed.has(e.id) && ids.has(e.source_id) && ids.has(e.target_id) && !seen.has(e.id) && seen.add(e.id))
      return jsonResponse({ edges })
    }
    if (path.endsWith("/relationship-types")) return jsonResponse([peers])
    if (path.endsWith("/groups")) return jsonResponse([{ id: "partner", name: "Delivery Partner A", orientation: "horizontal" }])
    if (path.endsWith("/group-categories")) return jsonResponse([COMPANY, TEAM])
    if (path.endsWith("/node-types")) return jsonResponse([PERSON_T, PROJECT_T])
    if (path.endsWith("/nodes") && request.method === "GET") return jsonResponse({ items: [], next_cursor: null })
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

/** The black header's tool slot (TopBar), where the graph puts Search, Time travel and Octopilot. */
function headerSlot() {
  if (!document.getElementById("topbar-tools")) {
    const slot = document.createElement("div")
    slot.id = "topbar-tools"
    document.body.append(slot)
  }
}

async function mount(focus?: string, depth: 1 | 2 = 1) {
  headerSlot()
  return renderWithProviders(<GraphPage workspaceId={WS} focus={focus} depth={depth} />, {
    queryClient: createTestQueryClient(),
    initialPath: `/w/${WS}/graph${focus ? `?focus=${focus}` : ""}`,
  })
}

async function canvasWidget() {
  return screen.findByRole("application")
}

afterEach(() => {
  document.getElementById("topbar-tools")?.remove()
  canvas.props = null
  canvas.positions = {}
  window.sessionStorage.clear()
})


/** Display toggles live in the toolbar's Display menu, as checkable items. */
async function displayOption(name: string) {
  if (!screen.queryByRole("menu")) await userEvent.click(screen.getByRole("button", { name: "Display options" }))
  return screen.findByRole("menuitemcheckbox", { name })
}

/** The legend starts folded; open it to read its notes and key. */
async function openLegend() {
  const legend = await screen.findByRole("complementary", { name: "Legend" })
  const button = within(legend).getByRole("button", { name: "Legend" })
  if (button.getAttribute("aria-expanded") !== "true") await userEvent.click(button)
  return legend
}

/** The filters live in a panel behind the toolbar's Filters button. */
async function openFilters() {
  await userEvent.click(screen.getByRole("button", { name: /^Filters/ }))
  return screen.findByRole("complementary", { name: "Filters" })
}

describe("GraphPage", () => {
  it("searches from an empty graph without loading the whole workspace", async () => {
    const fetchMock = setup()
    const { router } = await mount()
    expect(screen.getByRole("button", { name: "Search entities" })).toHaveAttribute("aria-keyshortcuts")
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
    // ⌘K opens the header search (Spotlight style).
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await userEvent.type(await screen.findByRole("combobox", { name: "Search entities" }), "Demo")
    await userEvent.click(await within(await screen.findByRole("listbox", { name: "Search results" })).findByRole("option", { name: /demo pm/i }))
    await waitFor(() => expect(router.state.location.search).toEqual({ focus: PM }))
  })

  it("right-click offers Link to, Archive and Delete to editors only", async () => {
    for (const role of ["editor", "viewer"] as const) {
      setup({ role })
      const view = await mount(PM)
      await canvasWidget()
      act(() => canvas.props!.on.nodeMenu?.(PM, { x: 40, y: 40 }))
      await waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull())
      const menu = screen.getByRole("menu")
      const editor = role === "editor"
      expect(within(menu).queryByRole("menuitem", { name: /Link to/ }) !== null).toBe(editor)
      expect(within(menu).queryByRole("menuitem", { name: /Delete/ }) !== null).toBe(editor)
      expect(within(menu).queryByRole("menuitem", { name: /Archive/ }) !== null).toBe(editor)
      if (editor) {
        await userEvent.click(within(menu).getByRole("menuitem", { name: /Link to/ }))
        expect(await screen.findByRole("dialog")).toBeInTheDocument()
      }
      view.unmount()
    }
  })

  it("right-click on two selected nodes offers Link together, with both records preset", async () => {
    setup({ role: "editor" })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select([PM, FDE]))
    act(() => canvas.props!.on.nodeMenu?.(FDE, { x: 40, y: 40 }))
    await waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull())
    const menu = screen.getByRole("menu")
    expect(menu).toHaveAttribute("aria-label", "Actions for 2 selected nodes")
    expect(within(menu).queryByRole("menuitem", { name: "Link to…" })).not.toBeInTheDocument()
    expect(within(menu).getByRole("menuitem", { name: /Archive 2/ })).toBeInTheDocument()
    expect(within(menu).getByRole("menuitem", { name: /Delete 2/ })).toBeInTheDocument()
    await userEvent.click(within(menu).getByRole("menuitem", { name: /Link together/ }))
    const dialog = await screen.findByRole("dialog")
    expect(dialog).toHaveTextContent("Demo PM")
    expect(dialog).toHaveTextContent("Demo FDE A")
  })

  it("right-click on two selected nodes offers Add event, linked to both records", async () => {
    setup({ role: "editor" })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select([PM, FDE]))
    act(() => canvas.props!.on.nodeMenu?.(FDE, { x: 40, y: 40 }))
    await waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull())
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Add event with 2…" }))
    const dialog = await screen.findByRole("dialog", { name: "Add event" })
    expect(dialog).toHaveTextContent("Linked to Demo PM, Demo FDE A")
    expect(within(dialog).getByLabelText("Subject")).toBeInTheDocument()
  })

  it("loads the neighbourhood without the list control", async () => {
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
    expect(canvas.props!.elements.edges[0]).toMatchObject({ id: "e1", source: PM, target: PROJECT, label: "leads", symmetric: false })
    const legendEntry = within(await openFilters()).getByText("leads")
    expect(legendEntry.previousElementSibling).toHaveStyle({ color: canvas.props!.elements.edges[0].color })
    // Seeded from the focus id so the first layout is reproducible.
    expect(canvas.props!.layout).toEqual({ strategy: "organic", runToken: 1, seed: seedFromString(PM), fitRevision: "" })

    expect(screen.queryByRole("button", { name: /^List$/ })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: "¬", code: "KeyL", altKey: true })
    expect(screen.queryByRole("list", { name: "Entities in view" })).not.toBeInTheDocument()
    const controls = within(screen.getByRole("group", { name: "Graph layout and opportunity view" }))
    expect(controls.getByRole("button", { name: "Graph layout: Free layout" })).toBeInTheDocument()
    expect(controls.getByRole("button", { name: "Opportunity view" })).toBeInTheDocument()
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
    expect(within(inspector).getByRole("link", { name: /open in entity editor/i })).toHaveAttribute("href", `/w/${WS}/entities/${FDE}`)
  })

  it("stacks entities by group or type and opens details from the grouped graph", async () => {
    setup({ hood: { ...focusHood, nodes: focusHood.nodes.map((node) => {
      if (node.id === FDE) return { ...node, groups: ["Delivery Partner A", "Training"], neighbour_count: 1 }
      if (node.id === PM) return { ...node, groups: ["Delivery Partner A"], neighbour_count: 2, cross_group_neighbour_count: 1 }
      return node
    }) } })
    await mount(PM)
    await canvasWidget()
    const chooseLayout = async (label: string) => {
      await userEvent.click(screen.getByRole("button", { name: /^Graph layout:/ }))
      await userEvent.click(await screen.findByRole("menuitemradio", { name: label }))
    }
    await chooseLayout("By Company")
    expect(screen.getByRole("button", { name: "Graph layout: By Company" })).toBeInTheDocument()
    const grouped = await screen.findByRole("region", { name: "Graph grouped by membership" })
    expect(within(grouped).getByText("Delivery Partner A")).toBeInTheDocument()
    expect(within(grouped).getByText("Ungrouped")).toBeInTheDocument()
    expect(within(grouped).queryByText("Training")).not.toBeInTheDocument()
    const pm = within(grouped).getByRole("button", { name: /demo pm/i })
    const fde = within(grouped).getByRole("button", { name: /demo fde a/i })
    expect(pm.compareDocumentPosition(fde) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pm).toHaveAccessibleDescription(/influence score 3/i)
    await userEvent.click(within(grouped).getByRole("button", { name: /demo fde a/i }))
    expect(screen.getByRole("complementary", { name: "Demo FDE A" })).toBeInTheDocument()

    // Another category: columns follow that category's values only.
    await chooseLayout("By Team")
    const byTeam = await screen.findByRole("region", { name: "Graph grouped by membership" })
    expect(within(byTeam).getByText("Training")).toBeInTheDocument()
    expect(within(byTeam).queryByText("Delivery Partner A")).not.toBeInTheDocument()

    await chooseLayout("By node type")
    expect(screen.getByRole("region", { name: "Graph grouped by node type" })).toBeInTheDocument()
    await chooseLayout("Free layout")
    expect(await canvasWidget()).toBeInTheDocument()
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
      expect(JSON.parse(window.sessionStorage.getItem(`octopus.graph.positions.v2:${WS}:${PM}`)!)).toEqual({ [PM]: { x: 12, y: 34, pinned: true } }),
    )
    expect(canvas.props!.positions[PM]).toEqual({ x: 12, y: 34, pinned: true })

    fireEvent.keyDown(await canvasWidget(), { key: "c" })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    for (const [request] of fetchMock.mock.calls) {
      expect(request.method).toBe("GET")
      expect(request.url).not.toMatch(/"x"|pinned|positions/)
    }
    expect(window.localStorage.getItem(`octopus.graph.positions.v2:${WS}:${PM}`)).toBeNull()
  })

  it("undoes the last view actions without intercepting undo in search", async () => {
    const user = userEvent.setup()
    setup()
    await mount(PM)
    const graph = await canvasWidget()
    const undo = screen.getByRole("button", { name: /^Undo$/ })
    const visible = () => canvas.props!.elements.nodes.map(({ id }) => id)
    expect(undo).toBeDisabled()
    await user.click(screen.getByRole("button", { name: /^Isolate$/ }))
    expect(visible()).toEqual([PM])

    await user.click(screen.getByRole("button", { name: "Search entities" }))
    const search = await screen.findByRole("combobox", { name: "Search entities" })
    expect(fireEvent.keyDown(search, { key: "z", metaKey: true })).toBe(true)
    expect(visible()).toEqual([PM])
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Search entities" })).toBeNull())

    await user.click(screen.getByRole("button", { name: "Show all nodes" }))
    expect(visible()).toEqual([PM, PROJECT, FDE])
    expect(fireEvent.keyDown(graph, { key: "z", metaKey: true })).toBe(false)
    expect(visible()).toEqual([PM])
    await user.click(undo)
    expect(visible()).toEqual([PM, PROJECT, FDE])
    expect(undo).toBeDisabled()
  })

  it("records manual moves and leaves automatic placement out of undo", async () => {
    setup()
    await mount(PM)
    const graph = await canvasWidget()
    const undo = screen.getByRole("button", { name: /^Undo$/ })
    act(() => canvas.props!.on.positionsChanged({ [PM]: { x: 5, y: 6 } }))
    expect(undo).toBeDisabled()
    act(() => canvas.props!.on.nodesMoved?.({ [PM]: { x: 50, y: 60, pinned: true } }))
    expect(canvas.props!.positions[PM]).toEqual({ x: 50, y: 60, pinned: true })
    expect(fireEvent.keyDown(graph, { key: "z", ctrlKey: true })).toBe(false)
    expect(canvas.props!.positions[PM]).toEqual({ x: 5, y: 6 })
    expect(undo).toBeDisabled()
  })

  it("restores session positions without re-running layout", async () => {
    window.sessionStorage.setItem(`octopus.graph.positions.v2:${WS}:${PM}`, JSON.stringify({ [PM]: { x: 5, y: 6 } }))
    setup()
    await mount(PM)
    await canvasWidget()
    expect(canvas.props!.layout).toEqual({ strategy: "incremental", seed: seedFromString(PM), fitRevision: "" })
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
    const toggle = await displayOption("Collapse associations")
    expect(toggle).toHaveAttribute("aria-checked", "true")
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-checked", "false")
    expect(canvas.props?.elements.nodes.find((n) => n.id === AS1)?.association).toBeUndefined()
    expect(canvas.props?.elements.edges.map((e) => e.id)).toEqual(expect.arrayContaining(["p1", "p2"]))

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-checked", "true")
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
    await userEvent.click(screen.getByRole("button", { name: "Display options" }))
    expect(screen.queryByRole("menuitemcheckbox", { name: "Collapse associations" })).not.toBeInTheDocument()
    await userEvent.keyboard("{Escape}")
  })
})


describe("Find Path removed", () => {
  it("offers no Path button and P does nothing", async () => {
    setup()
    await mount(PM)
    await canvasWidget()
    expect(screen.queryByRole("button", { name: "Path" })).not.toBeInTheDocument()
    expect(screen.queryByRole("dialog", { name: /path/i })).not.toBeInTheDocument()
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

function setupRelationship(options: ServerOptions & { relationship?: Record<string, unknown> } = {}) {
  return setup({
    ...options,
    handler: (request) => {
      const custom = options.handler?.(request)
      if (custom) return custom
      const path = new URL(request.url).pathname
      if (path.endsWith("/relationships/e1")) return jsonResponse(relationshipE1(options.relationship))
      return undefined
    },
  })
}

const positionsOf = () => ({ ...canvas.props!.positions })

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

  it("Shift+Enter opens the active relationship's details", async () => {
    setupRelationship()
    await mount(PM)
    const widget = await canvasWidget()
    fireEvent.keyDown(widget, { key: "]" })
    fireEvent.keyDown(widget, { key: "Enter", shiftKey: true })
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
    // No possible duplicates → no tag.
    expect(within(panel).queryByText("Possible duplicate")).not.toBeInTheDocument()
  })

  it("an editor inspects relationships on the graph, can delete one there, and edits them on the entity page", async () => {
    setupRelationship({ role: "editor" })
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
    expect(within(panel).queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
    expect(within(panel).queryByRole("button", { name: /end relationship/i })).not.toBeInTheDocument()
    // Delete (asks first) is here too; editing and ending stay on the entity page.
    await userEvent.click(within(panel).getByRole("button", { name: "Delete" }))
    expect(await screen.findByRole("alertdialog", { name: "Delete this relationship?" })).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(within(panel).getByRole("link", { name: "Open on entity page" })).toHaveAttribute("href", `/w/${WS}/entities/${PM}#relationship-e1`)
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

  it("relationship inspector shows the validity period", async () => {
    setupRelationship()
    await mount(PM)
    await canvasWidget()
    act(() => canvas.props!.on.select(["e1"]))
    const panel = await screen.findByRole("complementary", { name: "Demo PM leads Education Ontology" })
    expect(await within(panel).findByText("Mar 2026 → open")).toBeInTheDocument()
  })

  it("node inspector shows properties and completeness", async () => {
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
      has_power_interest: false, is_event: false, is_milestone: false, is_person: false, has_notes: false,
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
            version: 2,
            claim: CLAIM,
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
    act(() => {
      canvas.props!.on.select([AS1])
      canvas.props!.on.activate(AS1)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo Assignment" })
    const props = await within(panel).findByRole("region", { name: "Properties" })
    expect(within(props).getByRole("group", { name: "Role" })).toHaveTextContent("Synthetic lead role")
    // Unknown (nothing recorded), Empty and Not applicable stay distinct.
    expect(within(props).getByRole("group", { name: "Rate" })).toHaveTextContent("Unknown")
    expect(within(props).getByRole("group", { name: "Notes" })).toHaveTextContent("Empty")
    expect(within(props).getByRole("group", { name: "Scope" })).toHaveTextContent("Not applicable")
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

  it("legend lists relationship types in view and the association entry", async () => {
    const collab: NeighbourhoodEdge = { id: "e40", type_key: "collaborates_with", source_id: PM, target_id: FDE, label: "collaborates with", inverse_label: "collaborates with", is_symmetric: true }
    setup({ hood: { ...focusHood, edges: [...focusHood.edges, collab] } })
    await mount(PM)
    await canvasWidget()
    const filtersPanel = await openFilters()
    expect(within(filtersPanel).getByText("leads")).toBeInTheDocument()
    expect(within(filtersPanel).getByRole("button", { name: "reports to" })).toBeInTheDocument()
    expect(within(filtersPanel).getByRole("button", { name: "collaborates with" })).toBeInTheDocument()
    await userEvent.keyboard("{Escape}")
    const legend = await openLegend()
    // Nothing collapsed and no path: neither entry.
    expect(within(legend).queryByText("⬡ association drawn as an edge")).not.toBeInTheDocument()
    expect(within(legend).queryByText("Highlighted: path; others dimmed")).not.toBeInTheDocument()
    await userEvent.click(within(legend).getByRole("button", { name: "Keyboard shortcuts" }))
    const shortcuts = await screen.findByRole("dialog", { name: "Keyboard shortcuts" })
    expect(shortcuts).not.toHaveTextContent("Find a path")
    expect(shortcuts).toHaveTextContent("Collapse: hide the neighbours again")
  })

  it("filters nodes and edges independently from the legend and restores them", async () => {
    setup()
    await mount(PM)
    await canvasWidget()
    const legend = await openFilters()
    const project = within(legend).getByRole("button", { name: "Project" })
    const leads = within(legend).getByRole("button", { name: "leads" })
    await userEvent.click(project)
    expect(project).toHaveAttribute("aria-pressed", "false")
    expect(canvas.props!.elements.nodes.map((node) => node.id)).not.toContain(PROJECT)
    expect(canvas.props!.elements.edges.map((edge) => edge.id)).toEqual(["e2"])
    await userEvent.click(leads)
    await userEvent.click(project)
    // By default a record whose only link is hidden leaves the graph with it.
    expect(canvas.props!.elements.nodes.map((node) => node.id)).not.toContain(PROJECT)
    const unlinked = within(legend).getByRole("button", { name: "Records with no links" })
    expect(unlinked).toHaveAttribute("aria-pressed", "false")
    await userEvent.click(unlinked)
    expect(canvas.props!.elements.nodes.map((node) => node.id)).toContain(PROJECT)
    expect(leads).toHaveAttribute("aria-pressed", "false")
    expect(canvas.props!.elements.edges.map((edge) => edge.id)).toEqual(["e2"])
    await userEvent.click(within(legend).getByRole("button", { name: "Clear filters" }))
    expect(leads).toHaveAttribute("aria-pressed", "true")
    expect(unlinked).toHaveAttribute("aria-pressed", "false") // Clear filters restores the default
    expect(canvas.props!.elements.edges.map((edge) => edge.id)).toEqual(["e1", "e2"])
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
    const legend = await openLegend()
    expect(await within(legend).findByText("⬡ association drawn as an edge")).toBeInTheDocument()
    const assigns = within(await openFilters()).getByRole("button", { name: "assigns" })
    await userEvent.click(assigns)
    expect(within(legend).queryByText("⬡ association drawn as an edge")).not.toBeInTheDocument()
    expect(canvas.props!.elements.nodes.find((node) => node.id === AS1)?.association).toBeUndefined()
    expect(canvas.props!.elements.edges.some((edge) => edge.id === "p1")).toBe(false)
    await userEvent.click(assigns)
    expect(within(legend).getByText("⬡ association drawn as an edge")).toBeInTheDocument()
  })
})

describe("GraphPage inspector fix round 1", () => {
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

describe("GraphPage power / interest", () => {
  const PI_PERSON_T = {
    ...PERSON_T,
    description: null,
    icon: null,
    icon_unrecognised: false,
    is_association: false,
    is_context_capable: false,
    has_power_interest: true, is_event: false, is_milestone: false, is_person: false, has_notes: false,
    archived_at: null,
    version: 1,
    properties: [],
    participants: [],
  }
  const piHood: Neighbourhood = {
    ...focusHood,
    nodes: [{ ...node(PM, "Demo PM", PERSON_T, 0), power_interest: "manage_closely" }, ...focusHood.nodes.slice(1)],
  }
  const pmRecord = (powerInterest: string | null, version = 2) => ({
    id: PM,
    type: { id: PERSON_T.id, key: "person", label: "Person" },
    display_name: "Demo PM",
    groups: [],
    power_interest: powerInterest,
    is_draft: false,
    lifecycle: "active",
    version,
    claim: CLAIM,
    properties: {},
    missing_required: [],
    saved_as_draft: false,
    aliases: [],
    participants: [],
    missing_participants: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  })
  const withTypes = (extra?: (request: Request) => Response | Promise<Response> | undefined) => (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith("/node-types")) return jsonResponse([PI_PERSON_T, PROJECT_T])
    return extra?.(request)
  }
  const badge = (id: string) => canvas.props?.elements.nodes.find((n) => n.id === id)?.cornerBadgeUrl

  afterEach(() => window.localStorage.clear())

  it("draws badges by default; the toggle hides and restores them without writing anything", async () => {
    const fetchMock = setup({ hood: piHood, handler: withTypes() })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(badge(PM)).toMatch(/graph-badges\/manage_closely\.svg$/))
    expect(badge(FDE)).toBeUndefined() // not set stays empty, never "Monitor"
    await openLegend()
    expect(screen.getByRole("group", { name: "Power / interest badges" })).toHaveTextContent("Manage closely")
    const runToken = canvas.props!.layout.runToken

    const toggle = await displayOption("Power / interest")
    expect(toggle).toHaveAttribute("aria-checked", "true")
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-checked", "false")
    expect(badge(PM)).toBeUndefined()
    expect(screen.queryByRole("group", { name: "Power / interest badges" })).toBeNull()
    expect(window.localStorage.getItem(`octopus.graph.powerInterest:${WS}`)).toBe("hidden")

    toggle.focus()
    await userEvent.keyboard("{Enter}")
    expect(toggle).toHaveAttribute("aria-checked", "true")
    expect(badge(PM)).toMatch(/manage_closely\.svg$/)
    // A view preference: no layout run, no API write.
    expect(canvas.props!.layout.runToken).toBe(runToken)
    expect(fetchMock.mock.calls.filter(([request]) => request.method !== "GET")).toEqual([])
  })

  it("groups the graph by power / interest, with unset values in their own lane", async () => {
    const fetchMock = setup({ hood: piHood, handler: withTypes() })
    await mount(PM)
    await canvasWidget()
    await userEvent.click(screen.getByRole("button", { name: /^Graph layout:/ }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "By power / interest" }))
    const grouped = await screen.findByRole("region", { name: "Graph grouped by power / interest" })
    const manage = within(grouped).getByText("Manage closely")
    const notSet = within(grouped).getByText("Not set")
    expect(manage.compareDocumentPosition(notSet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Editors see every value as a column to drag cards into; unset stays "Not set", never Monitor.
    expect(within(grouped).getByText("Monitor")).toBeInTheDocument()
    const pm = within(grouped).getByRole("button", { name: /demo pm/i })
    const fde = within(grouped).getByRole("button", { name: /demo fde a/i })
    expect(pm.compareDocumentPosition(fde) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(fetchMock.mock.calls.filter(([request]) => request.method !== "GET")).toEqual([])
  })

  it("shows the whole graph by default, up to a chosen number of nodes, and remembers the choice", async () => {
    const fetchMock = setup({ hood: piHood, handler: withTypes() })
    await mount(PM)
    await canvasWidget()
    const asked = () => fetchMock.mock.calls
      .map(([request]) => new URL(request.url))
      .filter((url) => url.pathname.endsWith("/graph/neighbourhood"))
    // No stored choice: on, with the default limit.
    expect(await screen.findByRole("button", { name: "Whole graph", pressed: true })).toBeInTheDocument()
    await waitFor(() => expect(asked().some((url) => url.searchParams.get("show_all") === "true" && url.searchParams.get("limit") === "100")).toBe(true))
    await userEvent.click(screen.getByRole("button", { name: "Whole graph", pressed: true }))
    expect(await screen.findByRole("button", { name: "Whole graph", pressed: false })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Most nodes to show/ })).toBeNull()
    expect(window.localStorage.getItem(`octopus.graph.showAll:${WS}`)).toBe("off:100")
    await waitFor(() => expect(asked().at(-1)?.searchParams.has("show_all")).toBe(false))
    await userEvent.click(screen.getByRole("button", { name: "Whole graph", pressed: false }))
    await userEvent.click(await screen.findByRole("button", { name: "Most nodes to show: 100" }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Max 200" }))
    await waitFor(() => expect(asked().some((url) => url.searchParams.get("show_all") === "true" && url.searchParams.get("limit") === "200")).toBe(true))
    expect(window.localStorage.getItem(`octopus.graph.showAll:${WS}`)).toBe("200")
    // A view preference: nothing is written.
    expect(fetchMock.mock.calls.filter(([request]) => request.method !== "GET")).toEqual([])
  })

  it("keeps the whole graph off when the user turned it off before", async () => {
    window.localStorage.setItem(`octopus.graph.showAll:${WS}`, "off:100")
    const fetchMock = setup({ hood: piHood, handler: withTypes() })
    await mount(PM)
    await canvasWidget()
    expect(screen.getByRole("button", { name: "Whole graph" })).toHaveAttribute("aria-pressed", "false")
    const asked = fetchMock.mock.calls
      .map(([request]) => new URL(request.url))
      .filter((url) => url.pathname.endsWith("/graph/neighbourhood"))
    expect(asked.every((url) => !url.searchParams.has("show_all"))).toBe(true)
  })

  it("remembers a hidden preference and shows no toggle when no type has power / interest", async () => {
    window.localStorage.setItem(`octopus.graph.powerInterest:${WS}`, "hidden")
    setup({ hood: piHood, handler: withTypes() })
    const first = await mount(PM)
    await canvasWidget()
    expect(await displayOption("Power / interest")).toHaveAttribute("aria-checked", "false")
    await userEvent.keyboard("{Escape}")
    expect(badge(PM)).toBeUndefined()
    first.unmount()

    setup({ hood: piHood })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvas.props?.elements.nodes.length).toBe(3))
    await userEvent.click(screen.getByRole("button", { name: "Display options" }))
    expect(screen.queryByRole("menuitemcheckbox", { name: "Power / interest" })).toBeNull()
    await userEvent.keyboard("{Escape}")
    await userEvent.click(screen.getByRole("button", { name: /^Graph layout:/ }))
    expect(await screen.findByRole("menuitemradio", { name: "By node type" })).toBeInTheDocument()
    expect(screen.queryByRole("menuitemradio", { name: "By power / interest" })).toBeNull()
  })

  it("an editor drags a card to another column to change its power / interest", async () => {
    const patches: unknown[] = []
    setup({
      hood: piHood,
      handler: withTypes((request) => {
        const path = new URL(request.url).pathname
        if (!path.endsWith(`/nodes/${PM}`)) return undefined
        if (request.method === "PATCH") {
          return request.json().then((body: unknown) => {
            patches.push({ body, ifMatch: request.headers.get("If-Match") })
            return jsonResponse(pmRecord("monitor", 3))
          })
        }
        return jsonResponse(pmRecord("manage_closely"))
      }),
    })
    await mount(PM)
    await canvasWidget()
    await userEvent.click(screen.getByRole("button", { name: /^Graph layout:/ }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "By power / interest" }))
    const grouped = await screen.findByRole("region", { name: "Graph grouped by power / interest" })
    const card = within(grouped).getByRole("button", { name: /demo pm/i })
    expect(card).toHaveAttribute("draggable", "true")
    const monitor = grouped.querySelector('[data-lane="monitor"]')!
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" }
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(monitor, { dataTransfer })
    fireEvent.drop(monitor, { dataTransfer })
    await waitFor(() => expect(patches).toEqual([{ body: { power_interest: "monitor", mode: "active" }, ifMatch: '"2"' }]))
  })

  it("a viewer can't drag cards between columns", async () => {
    setup({ role: "viewer", hood: piHood, handler: withTypes() })
    await mount(PM)
    await canvasWidget()
    await userEvent.click(screen.getByRole("button", { name: /^Graph layout:/ }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "By power / interest" }))
    const grouped = await screen.findByRole("region", { name: "Graph grouped by power / interest" })
    expect(within(grouped).getByRole("button", { name: /demo pm/i })).toHaveAttribute("draggable", "false")
    expect(within(grouped).queryByText("Monitor")).toBeNull() // no empty drop columns
  })

  it("an editor sets the value from the inspector through the node update", async () => {
    const patches: unknown[] = []
    setup({
      hood: piHood,
      handler: withTypes((request) => {
        const path = new URL(request.url).pathname
        if (!path.endsWith(`/nodes/${PM}`)) return undefined
        if (request.method === "PATCH") {
          return request.json().then((body: unknown) => {
            patches.push({ body, ifMatch: request.headers.get("If-Match") })
            return jsonResponse(pmRecord("keep_informed", 3))
          })
        }
        return jsonResponse(pmRecord("manage_closely"))
      }),
    })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    const field = await within(panel).findByRole("group", { name: "Power / interest" })
    expect(field).toHaveTextContent("Manage closely")
    await userEvent.click(within(field).getByRole("button", { name: "Change power / interest" }))
    expect(await screen.findByRole("menuitemradio", { name: /Manage closely/ })).toHaveAttribute("aria-checked", "true")
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Keep informed/ }))
    await waitFor(() => expect(patches).toEqual([{ body: { power_interest: "keep_informed", mode: "active" }, ifMatch: '"2"' }]))
  })

  it("a viewer reads the value without an editor", async () => {
    setup({
      role: "viewer",
      hood: piHood,
      handler: withTypes((request) => (new URL(request.url).pathname.endsWith(`/nodes/${PM}`) ? jsonResponse(pmRecord("monitor")) : undefined)),
    })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    const field = await within(panel).findByRole("group", { name: "Power / interest" })
    expect(field).toHaveTextContent("Monitor")
    expect(within(panel).queryByRole("button", { name: "Change power / interest" })).toBeNull()
  })

  it.each([
    ["in the team group", { groups: ["unit8"] }, []],
    ["a member's own node", { groups: [] }, [{ user_id: "u1", email: "pm@synthetic.test", display_name: "PM", role: "editor", added_at: "2026-01-01T00:00:00Z", node_id: PM }]],
  ])("hides power / interest for the team's own people (%s), keeping the stored value", async (_, extra, members) => {
    const hood: Neighbourhood = { ...piHood, nodes: [{ ...piHood.nodes[0]!, ...extra }, ...piHood.nodes.slice(1)] }
    const fetchMock = setup({
      hood,
      handler: withTypes((request) => {
        const path = new URL(request.url).pathname
        if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic", role: "editor", team_group: "Unit8", version: 1, can_delete: false })
        if (path.endsWith("/members")) return jsonResponse(members)
        if (path.endsWith(`/nodes/${PM}`)) return jsonResponse({ ...pmRecord("manage_closely"), ...extra })
        return undefined
      }),
    })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => new URL(r.url).pathname.endsWith("/members"))).toBe(true))
    // The team look: the node is the Unit8 mark (black, the dots as its icon), with no stakeholder badge.
    await waitFor(() => expect(canvas.props!.elements.nodes.find((n) => n.id === PM)).toMatchObject({ team: true, color: "#000000" }))
    expect(badge(PM)).toBeUndefined()
    expect(within(panel).queryByRole("group", { name: "Power / interest" })).toBeNull()
    // The grouped layout draws the same Unit8 mark, not the type's icon.
    await userEvent.click(screen.getByRole("button", { name: /^Graph layout:/ }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "By power / interest" }))
    const grouped = await screen.findByRole("region", { name: "Graph grouped by power / interest" })
    const pmCard = within(grouped).getByRole("button", { name: /demo pm/i })
    expect(within(pmCard).getByTestId("team-mark")).toHaveAttribute("src", expect.stringContaining("graph-badges/team.svg"))
    expect(fetchMock.mock.calls.filter(([request]) => request.method !== "GET")).toEqual([])
  })

  it("lists a record's properties in the type's saved order", async () => {
    const prop = (key: string, label: string, order: number) => ({
      id: `7777777${order}-7777-4777-8777-777777777777`, key, label, description: null, datatype: "short_text",
      required_for_complete: false, is_personal_data: false, default_value: null, is_temporal: false,
      options: [], constraints: {}, display_order: order, version: 1,
    })
    const typed = { ...PI_PERSON_T, properties: [prop("beta", "Beta field", 2), prop("alpha", "Alpha field", 1)] }
    setup({
      hood: piHood,
      handler: (request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith("/node-types")) return jsonResponse([typed, PROJECT_T])
        if (path.endsWith(`/nodes/${PM}`)) return jsonResponse(pmRecord(null))
        return undefined
      },
    })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    const alpha = await within(panel).findByText("Alpha field")
    const beta = within(panel).getByText("Beta field")
    expect(alpha.compareDocumentPosition(beta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe("GraphPage events", () => {
  const EVENT = "12121212-1212-4121-8121-121212121212"
  const EVENT_T = {
    id: "66666666-6666-4666-8666-666666666663", key: "event", label: "Event", color: null,
    description: null, icon: null, icon_unrecognised: false, is_association: false, is_context_capable: false,
    has_power_interest: false, is_event: true, is_milestone: false, is_person: false, has_notes: false, archived_at: null, version: 1, properties: [], participants: [],
  }
  const eventHood: Neighbourhood = {
    ...focusHood,
    nodes: [...focusHood.nodes, { ...node(EVENT, "Visit DGE", EVENT_T), event_status: "planned", starts_on: "2027-01-04" }],
    edges: [...focusHood.edges, { id: "e9", type_key: "involves", source_id: EVENT, target_id: PM, label: "involves", inverse_label: "involved in", is_symmetric: false }],
    total_nodes: 4,
  }
  const linked = {
    items: [
      { id: EVENT, display_name: "Visit DGE", starts_on: "2027-01-04", event_status: "planned", upcoming: true },
      { id: "13131313-1313-4131-8131-131313131313", display_name: "Kick-off", starts_on: "2026-11-02", event_status: "confirmed", upcoming: false },
    ],
    total: 7,
  }
  const pmRecord = {
    id: PM, type: { id: PERSON_T.id, key: "person", label: "Person" }, display_name: "Demo PM", groups: [],
    is_draft: false, lifecycle: "active", version: 2, claim: CLAIM, properties: {}, missing_required: [],
    saved_as_draft: false, aliases: [], participants: [], missing_participants: [],
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
  }
  const withEvents = (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith("/node-types")) return jsonResponse([PERSON_T, PROJECT_T, EVENT_T])
    if (path.endsWith(`/nodes/${PM}/events`)) return jsonResponse(linked)
    if (path.endsWith(`/nodes/${PM}`)) return jsonResponse(pmRecord)
    return undefined
  }
  const canvasNode = (id: string) => canvas.props?.elements.nodes.find((n) => n.id === id)
  const canvasEdge = (id: string) => canvas.props?.elements.edges.find((e) => e.id === id)

  it("hides events by default; showing the type draws a planned event's links dotted, without writing", async () => {
    const fetchMock = setup({ hood: eventHood, handler: withEvents })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvasNode(FDE)).toBeDefined())
    await waitFor(() => expect(canvasNode(EVENT)).toBeUndefined())
    expect(canvasEdge("e9")).toBeUndefined()

    const legend = await openFilters()
    await userEvent.click(within(legend).getByRole("button", { name: "Events: with a channel" }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "All events" }))
    await waitFor(() => expect(canvasNode(EVENT)).toBeDefined())
    expect(canvasEdge("e9")?.planned).toBe(true)
    expect(canvasEdge("e1")?.planned).toBeUndefined()
    expect(fetchMock.mock.calls.filter(([request]) => request.method !== "GET")).toEqual([])
  })

  it("shows an event with a channel by default, drawn like an association between its two participants", async () => {
    const CALL_EVENT = "14141414-1414-4141-8141-141414141414"
    const CALL = "73737373-7373-4373-8373-737373737373"
    const hood: Neighbourhood = {
      ...eventHood,
      nodes: [...eventHood.nodes, { ...node(CALL_EVENT, "Weekly sync", EVENT_T), event_status: "confirmed", starts_on: "2026-11-02", event_channel_id: CALL }],
      edges: [...eventHood.edges,
        { id: "c1", type_key: "involves", source_id: CALL_EVENT, target_id: FDE, label: "involves", inverse_label: "involved in", is_symmetric: false },
        { id: "c2", type_key: "involves", source_id: CALL_EVENT, target_id: PROJECT, label: "involves", inverse_label: "involved in", is_symmetric: false }],
    }
    setup({ hood, handler: (request) => new URL(request.url).pathname.endsWith("/event-channels")
      ? jsonResponse([{ id: CALL, name: "Call", icon_key: "phone", position: 0, archived: false, version: 1 }])
      : withEvents(request) })
    await mount(PM)
    await canvasWidget()
    await waitFor(() => expect(canvasNode(CALL_EVENT)).toMatchObject({
      iconKey: "phone", association: { sourceId: FDE, targetId: PROJECT, title: "Call · Weekly sync · 2 Nov 2026" },
    }))
    expect(canvasEdge("c1")).toBeUndefined()
    // The event without a channel stays hidden by default.
    expect(canvasNode(EVENT)).toBeUndefined()
  })

  it("an editor clears a linked event's channel", async () => {
    const CALL = "73737373-7373-4373-8373-737373737373"
    const eventRecord = {
      ...pmRecord, id: EVENT, type: { id: EVENT_T.id, key: "event", label: "Event" }, display_name: "Visit DGE",
      version: 4, event_status: "planned", starts_on: "2027-01-04", is_important: false, event_channel_id: CALL,
    }
    const fetchMock = setup({ role: "editor", hood: eventHood, handler: (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith("/event-channels")) return jsonResponse([{ id: CALL, name: "Call", icon_key: "phone", position: 0, archived: true, version: 2 }])
      if (path.endsWith(`/nodes/${EVENT}`)) return jsonResponse(request.method === "PATCH" ? { ...eventRecord, version: 5 } : eventRecord)
      return withEvents(request)
    } })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    const section = await within(panel).findByRole("region", { name: /^Events/ })
    await userEvent.click(await within(section).findByRole("button", { name: 'Edit the event "Visit DGE"' }))
    const channel = await within(section).findByLabelText("Channel")
    // The archived channel it holds stays shown, marked archived.
    await waitFor(() => expect(channel).toHaveDisplayValue("Call (archived)"))
    await userEvent.selectOptions(channel, "")
    await userEvent.click(within(section).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
    const [request] = fetchMock.mock.calls.filter(([r]) => r.method === "PATCH").map(([r]) => r)
    expect(await request!.json()).toEqual({ mode: "active", event_channel_id: "clear" })
  })

  it("the inspector lists a node's latest events, upcoming plans first", async () => {
    setup({ role: "viewer", hood: eventHood, handler: withEvents })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    const section = await within(panel).findByRole("region", { name: /^Events/ })
    const items = within(section).getAllByRole("listitem")
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent(/Visit DGE.*Planned.*4 Jan 2027/)
    expect(items[1]).toHaveTextContent(/Kick-off.*Confirmed.*2 Nov 2026/)
    // Total 7, two shown: the rest open in the Events panel, in place of Octopilot.
    await userEvent.click(within(section).getByRole("button", { name: "Show all 7 events" }))
    expect(await screen.findByRole("complementary", { name: "Events" })).toBeInTheDocument()
    // Viewers read: no add-event button and no property edit buttons.
    expect(within(section).queryByRole("button", { name: "Event" })).not.toBeInTheDocument()
    expect(within(panel).queryByRole("button", { name: /^Edit / })).not.toBeInTheDocument()
  })

  it("an editor edits a linked event in place from the record's panel", async () => {
    const eventRecord = {
      ...pmRecord, id: EVENT, type: { id: EVENT_T.id, key: "event", label: "Event" }, display_name: "Visit DGE",
      version: 4, event_status: "planned", starts_on: "2027-01-04", is_important: false,
    }
    const fetchMock = setup({ role: "editor", hood: eventHood, handler: (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith(`/nodes/${EVENT}`)) return jsonResponse(request.method === "PATCH" ? { ...eventRecord, version: 5 } : eventRecord)
      return withEvents(request)
    } })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    const section = await within(panel).findByRole("region", { name: /^Events/ })
    await userEvent.click(await within(section).findByRole("button", { name: 'Edit the event "Visit DGE"' }))
    const title = await within(section).findByRole("textbox", { name: "Subject" })
    await userEvent.clear(title)
    await userEvent.type(title, "Visit DGE HQ")
    await userEvent.selectOptions(within(section).getByLabelText("Status"), "confirmed")
    await userEvent.click(within(section).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
    const [request] = fetchMock.mock.calls.filter(([r]) => r.method === "PATCH").map(([r]) => r)
    expect(new URL(request!.url).pathname).toMatch(new RegExp(`/nodes/${EVENT}$`))
    expect(request!.headers.get("If-Match")).toBe('"4"')
    expect(await request!.json()).toEqual({ mode: "active", display_name: "Visit DGE HQ", event_status: "confirmed" })
  })

  it("an editor can add an event only when the record's type can have events", async () => {
    const render = async (canHaveEvents: boolean) => {
      setup({ role: "editor", hood: eventHood, handler: (request) => {
        const path = new URL(request.url).pathname
        if (path.endsWith("/node-types")) return jsonResponse([{ ...PERSON_T, can_have_events: canHaveEvents }, PROJECT_T, EVENT_T])
        return withEvents(request)
      } })
      await mount(PM)
      await canvasWidget()
      act(() => {
        canvas.props!.on.select([PM])
        canvas.props!.on.activate(PM)
      })
      return screen.findByRole("complementary", { name: "Demo PM" })
    }
    const allowed = await render(true)
    expect(await within(allowed).findByRole("button", { name: "Event" })).toBeInTheDocument()
    cleanup()
    const refused = await render(false)
    await within(refused).findByRole("heading", { name: "Connected to" })
    expect(within(refused).queryByRole("region", { name: /^Events/ })).not.toBeInTheDocument()
    expect(within(refused).queryByRole("button", { name: "Event" })).not.toBeInTheDocument()
  })

  it("an editor adds an event with its subject and description from the record's panel", async () => {
    const DESCRIPTION = {
      id: "77777771-7777-4777-8777-777777777771", key: "description", label: "Description", description: null, datatype: "long_text",
      required_for_complete: false, is_personal_data: false, default_value: null, is_temporal: false,
      options: [], constraints: {}, display_order: 0, version: 1,
    }
    const eventType = { ...EVENT_T, properties: [DESCRIPTION] }
    const fetchMock = setup({ role: "editor", hood: eventHood, handler: (request) => {
      const path = new URL(request.url).pathname
      if (path.endsWith("/node-types")) return jsonResponse([PERSON_T, PROJECT_T, eventType])
      if (path.endsWith("/relationship-types")) return jsonResponse([{
        ...peers, id: "88888881-8888-4888-8888-888888888881", key: "involves", label: "Involves", forward_label: "involves",
        inverse_label: "involved in", is_symmetric: false, source_types: null, target_types: null,
      }])
      if (request.method === "POST" && path.endsWith("/nodes")) return jsonResponse({ ...pmRecord, id: EVENT, display_name: "Visit DGE" }, 201)
      return withEvents(request)
    } })
    await mount(PM)
    await canvasWidget()
    act(() => {
      canvas.props!.on.select([PM])
      canvas.props!.on.activate(PM)
    })
    const panel = await screen.findByRole("complementary", { name: "Demo PM" })
    await userEvent.click(await within(panel).findByRole("button", { name: "Event" }))
    const section = await within(panel).findByRole("region", { name: /^Events/ })
    await userEvent.type(within(section).getByRole("textbox", { name: "Subject" }), "Visit DGE")
    await userEvent.type(await within(section).findByRole("textbox", { name: "Description" }), "Walk through the ontology with the sponsor.")
    await userEvent.click(within(section).getByRole("button", { name: "Add event" }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([r]) => r.method === "POST" && new URL(r.url).pathname.endsWith("/nodes"))).toBe(true))
    const [create] = fetchMock.mock.calls.find(([r]) => r.method === "POST" && new URL(r.url).pathname.endsWith("/nodes"))!
    expect(await create.clone().json()).toMatchObject({
      node_type_key: "event", display_name: "Visit DGE",
      properties: { description: { state: "value", value: "Walk through the ontology with the sponsor." } },
    })
  })
})
