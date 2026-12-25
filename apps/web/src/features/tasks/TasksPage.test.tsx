import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Node, NodeType, Workspace } from "@/api/types"
import { claim } from "@/test/claims"
import { jsonResponse, renderWithProviders } from "@/test/utils"

import type { Task } from "./api"
import { localTodayIso } from "@/features/relationships/validity"

import { TasksPage } from "./TasksPage"

const WS = "33333333-3333-4333-8333-333333333333"
const TYPE_ID = "66666666-6666-4666-8666-666666666666"
const IMPORTED = "11111111-1111-4111-8111-111111111111"
const EXISTING = "22222222-2222-4222-8222-222222222222"
const EVENT = "44444444-4444-4444-8444-444444444444"

function task(id: string, overrides: Partial<Task>): Task {
  return {
    id: `${id}0000000-0000-4000-8000-000000000000`, kind: "general", title: `Task ${id}`, status: "open", version: 3,
    assignee_id: null, assignee_name: null, due_on: null, event_id: null, missing_keys: [],
    related_node_id: null, related_node_name: null, other_node_id: null, other_node_name: null, ...overrides,
  }
}

const GENERAL = task("a", { title: "Call the sponsor" })
const CONFIRM = task("b", { kind: "confirm_event", title: "Confirm Kickoff", event_id: EVENT, related_node_id: EVENT, related_node_name: "Kickoff" })
const SAME = task("c", {
  kind: "same_records", title: "Same organisation?", related_node_id: IMPORTED, related_node_name: "Acme Ltd",
  other_node_id: EXISTING, other_node_name: "Acme",
})
const LEGACY = task("d", { kind: "same_records", title: "Old duplicate", related_node_id: IMPORTED, related_node_name: "Acme Ltd" })
const DATED = task("f", {
  kind: "add_dated", title: "Add the event Security clearance approved with its date (not in who.pdf)",
  draft: {
    name: "Security clearance approved", node_type_id: TYPE_ID, record_kind: "event",
    links: [
      { node_id: IMPORTED, display_name: "Hani", relationship_type_key: "concerns", direction: "out" },
      { node_id: EXISTING, display_name: "Jakub", relationship_type_key: "concerns", direction: "out" },
    ],
  },
})
const MISSING = task("e", { kind: "missing_fields", title: "Fill in Acme Ltd", related_node_id: IMPORTED, related_node_name: "Acme Ltd", missing_keys: ["sector", "city"] })

function def(key: string, label: string) {
  return {
    id: `7777777${key.length}-7777-4777-8777-777777777777`, key, label, description: null, datatype: "short_text",
    required_for_complete: false, is_personal_data: false, default_value: null, is_temporal: false, options: [],
    constraints: {}, display_order: key.length, version: 1,
  }
}

const nodeType = {
  id: TYPE_ID, key: "organisation", label: "Organisation", description: null, icon: null, icon_unrecognised: false,
  is_association: false, is_context_capable: false, has_power_interest: false, is_event: false, is_milestone: false, is_person: false,
  has_notes: false, can_have_events: true, can_have_milestones: true, color: null, archived_at: null, version: 1,
  participants: [], properties: [def("sector", "Sector"), def("city", "City"), def("website", "Website")],
} as unknown as NodeType

function node(id: string, name: string, version = 5): Node {
  return {
    id, type: { id: TYPE_ID, key: "organisation", label: "Organisation" }, display_name: name, is_draft: false,
    lifecycle: "active", version, properties: {}, missing_required: [], saved_as_draft: false, aliases: [], is_important: false,
    participants: [], missing_participants: [], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    claim: claim(),
  } as Node
}

function workspace(role: Workspace["role"]): Workspace {
  return { id: WS, name: "Synthetic Gamma", role, version: 1, team_group: "Unit8", can_delete: false }
}

function setup(role: Workspace["role"], tasks: Task[], handler?: (request: Request) => Response | undefined) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const custom = handler?.(request)
    if (custom) return custom
    const path = new URL(request.url).pathname
    if (path.endsWith("/tasks") && request.method === "GET") return jsonResponse(tasks)
    if (path.endsWith("/resolve")) return jsonResponse({ ...tasks[0], status: "done" })
    if (path.endsWith("/node-types")) return jsonResponse([nodeType])
    if (path.endsWith(`/nodes/${IMPORTED}`) && request.method === "GET") return jsonResponse(node(IMPORTED, "Acme Ltd", 5))
    if (path.endsWith(`/nodes/${IMPORTED}`) && request.method === "PATCH") return jsonResponse(node(IMPORTED, "Acme Ltd", 6))
    if (path.endsWith(`/nodes/${EXISTING}`)) return jsonResponse(node(EXISTING, "Acme Corp", 9))
    if (path.endsWith(`/nodes/${EVENT}`) && request.method === "GET") return jsonResponse(node(EVENT, "Kickoff", 2))
    if (path.endsWith(`/nodes/${EVENT}`) && request.method === "PATCH") return jsonResponse(node(EVENT, "Kickoff", 3))
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse(workspace(role))
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const calls = (fetchMock: ReturnType<typeof setup>, method: string, suffix: string) =>
  fetchMock.mock.calls.map(([r]) => r).filter((r) => r.method === method && new URL(r.url).pathname.endsWith(suffix))

async function bodyOf(request: Request) {
  return JSON.parse(await request.clone().text()) as Record<string, unknown>
}

afterEach(() => vi.unstubAllGlobals())

describe("TasksPage actions", () => {
  it("shows the action that completes each kind of task", async () => {
    setup("editor", [GENERAL, CONFIRM, SAME, LEGACY, MISSING])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await screen.findByText("Call the sponsor")
    expect(screen.getByRole("button", { name: 'Mark "Call the sponsor" done' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: 'Edit "Call the sponsor"' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: 'Confirm the event of "Confirm Kickoff"' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: 'Mark "Confirm Kickoff" done' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: 'Delete the event "Kickoff"' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: '"Acme Ltd" and "Acme" are the same' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: '"Acme Ltd" and "Acme" are different' })).toBeInTheDocument()
    expect(screen.getAllByRole("link", { name: "Acme" })[0]).toHaveAttribute("href", `/w/${WS}/entities/${EXISTING}`)
    // A legacy duplicate task without its match: Done plus a hint.
    expect(screen.getByRole("button", { name: 'Mark "Old duplicate" done' })).toBeInTheDocument()
    expect(screen.getByText("Open both records to compare.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: 'Fill in the missing fields of "Acme Ltd"' })).toBeInTheDocument()
  })

  it("a closed confirmation task can still delete its event", async () => {
    setup("editor", [{ ...CONFIRM, status: "done" }])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.setup().click(await screen.findByRole("button", { name: /Done \(1\)/ }))
    expect(screen.getByRole("button", { name: 'Delete the event "Kickoff"' })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: 'Confirm the event of "Confirm Kickoff"' })).not.toBeInTheDocument()
  })

  it("lets viewers see status only", async () => {
    setup("viewer", [GENERAL, SAME, DATED])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await screen.findByText("Call the sponsor")
    expect(screen.queryAllByRole("button")).toHaveLength(0)
    expect(screen.getAllByText("Open")).toHaveLength(3)
  })

  it("a viewer can open their own \"pick your record\" task; it offers no edit or done", async () => {
    const pick = task("99999999-9999-4999-8999-999999999999", { title: "Pick the person record that is you", kind: "pick_self_node", assignee_name: "Demo Me" })
    setup("viewer", [pick, GENERAL])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await screen.findByText("Pick the person record that is you")
    expect(screen.getAllByRole("button")).toHaveLength(1)
    await userEvent.setup().click(screen.getByRole("button", { name: "Pick" }))
    expect(await screen.findByRole("dialog", { name: "Who are you in this workspace?" })).toBeInTheDocument()
    expect(screen.getByLabelText("Find yourself")).toBeInTheDocument()
  })

  it("Add event asks for the date, then adds it with the draft's links", async () => {
    const fetchMock = setup("editor", [DATED])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    expect(await screen.findByRole("button", { name: `Mark "${DATED.title}" done` })).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: 'Add the event "Security clearance approved"' }))
    const dialog = await screen.findByRole("dialog", { name: "Add the event" })
    expect(dialog).toHaveTextContent("Linked to: Hani, Jakub")
    const name = within(dialog).getByRole("textbox", { name: "Name" })
    expect(name).toHaveValue("Security clearance approved")
    // The date starts on today and is required: nothing is sent once it is cleared.
    const date = within(dialog).getByLabelText("Date")
    expect(date).toHaveValue(localTodayIso())
    await userEvent.clear(date)
    await userEvent.click(within(dialog).getByRole("button", { name: "Add event" }))
    expect(dialog).toHaveTextContent("Give the date.")
    expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(0)
    await userEvent.clear(name)
    await userEvent.type(name, "Clearance granted")
    await userEvent.type(date, "2026-11-02")
    await userEvent.click(within(dialog).getByRole("button", { name: "Add event" }))
    await waitFor(() => expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(1))
    const [request] = calls(fetchMock, "POST", "/resolve")
    expect(request!.headers.get("If-Match")).toBe('"3"')
    expect(await bodyOf(request!)).toEqual({ answer: "add", starts_on: "2026-11-02", title: "Clearance granted" })
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
  })

  it("explains when a record with the name already exists", async () => {
    setup("editor", [DATED], (request) =>
      new URL(request.url).pathname.endsWith("/resolve")
        ? jsonResponse({ type: "confirmation_required", title: "Confirm", status: 409, code: "possible_duplicate" }, 409)
        : undefined)
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: 'Add the event "Security clearance approved"' }))
    const dialog = await screen.findByRole("dialog", { name: "Add the event" })
    await userEvent.click(within(dialog).getByRole("button", { name: "Add event" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("A record with this name already exists.")
  })

  it("Done resolves the task with its version", async () => {
    const fetchMock = setup("editor", [GENERAL])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: 'Mark "Call the sponsor" done' }))
    await waitFor(() => expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(1))
    const [request] = calls(fetchMock, "POST", "/resolve")
    expect(new URL(request!.url).pathname).toBe(`/api/v1/workspaces/${WS}/tasks/${GENERAL.id}/resolve`)
    expect(request!.headers.get("If-Match")).toBe('"3"')
    expect(request!.headers.get("X-Octopus-CSRF")).toBe("csrf-synthetic-token")
    expect(await bodyOf(request!)).toEqual({ answer: "done" })
  })

  it("Different answers different", async () => {
    const fetchMock = setup("editor", [SAME])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: '"Acme Ltd" and "Acme" are different' }))
    await waitFor(() => expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(1))
    expect(await bodyOf(calls(fetchMock, "POST", "/resolve")[0]!)).toEqual({ answer: "different" })
  })

  it("Same asks for confirmation, then merges with the reviewed versions", async () => {
    const fetchMock = setup("editor", [SAME])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: '"Acme Ltd" and "Acme" are the same' }))
    const dialog = await screen.findByRole("dialog", { name: "Merge the two records?" })
    const merge = within(dialog).getByRole("button", { name: "Merge" })
    await waitFor(() => expect(merge).toBeEnabled())
    // The current names of both records, as loaded.
    expect(dialog).toHaveTextContent("Acme Ltd will be merged into Acme Corp: Acme Corp keeps its name and gets Acme Ltd as another name")
    expect(dialog).toHaveTextContent("Acme Ltd is archived (you can restore it from its page).")
    expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(0)
    await userEvent.click(merge)
    await waitFor(() => expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(1))
    expect(await bodyOf(calls(fetchMock, "POST", "/resolve")[0]!)).toEqual({ answer: "same", related_version: 5, other_version: 9 })
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
  })

  it("asks to review again when a record changed before the merge", async () => {
    const fetchMock = setup("editor", [SAME], (request) =>
      new URL(request.url).pathname.endsWith("/resolve")
        ? jsonResponse({ type: "version_conflict", title: "Conflict", status: 409 }, 409)
        : undefined)
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: '"Acme Ltd" and "Acme" are the same' }))
    const dialog = await screen.findByRole("dialog", { name: "Merge the two records?" })
    const merge = within(dialog).getByRole("button", { name: "Merge" })
    await waitFor(() => expect(merge).toBeEnabled())
    const reads = calls(fetchMock, "GET", `/nodes/${EXISTING}`).length
    await userEvent.click(merge)
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("One of these records changed. Review them again.")
    // Both records are read again so a retry sends their new versions.
    await waitFor(() => expect(calls(fetchMock, "GET", `/nodes/${EXISTING}`).length).toBeGreaterThan(reads))
  })

  it("Confirm event confirms the event through the node update", async () => {
    const fetchMock = setup("editor", [CONFIRM])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: 'Confirm the event of "Confirm Kickoff"' }))
    await waitFor(() => expect(calls(fetchMock, "PATCH", `/nodes/${EVENT}`)).toHaveLength(1))
    const [patch] = calls(fetchMock, "PATCH", `/nodes/${EVENT}`)
    expect(patch!.headers.get("If-Match")).toBe('"2"')
    expect(await bodyOf(patch!)).toEqual({ event_status: "confirmed", mode: "active" })
    expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(0)
  })

  it("Fill in sends only the missing fields, then resolves", async () => {
    const fetchMock = setup("editor", [MISSING])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: 'Fill in the missing fields of "Acme Ltd"' }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.type(await within(dialog).findByRole("textbox", { name: "Sector" }), "Energy")
    expect(within(dialog).getByRole("textbox", { name: "City" })).toBeInTheDocument()
    expect(within(dialog).queryByRole("textbox", { name: "Website" })).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls(fetchMock, "POST", "/resolve")).toHaveLength(1))
    const [patch] = calls(fetchMock, "PATCH", `/nodes/${IMPORTED}`)
    expect(await bodyOf(patch!)).toEqual({ mode: "active", properties: { sector: { state: "value", value: "Energy" } } })
    expect(await bodyOf(calls(fetchMock, "POST", "/resolve")[0]!)).toEqual({ answer: "done" })
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
  })

  it("names the fields still missing when the server refuses to close the task", async () => {
    setup("editor", [MISSING], (request) =>
      new URL(request.url).pathname.endsWith("/resolve")
        ? jsonResponse({ type: "validation_failed", title: "Invalid", status: 422, detail: "Fill in City first.", code: "fields_still_missing", labels: ["City"] }, 422)
        : undefined)
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await userEvent.click(await screen.findByRole("button", { name: 'Fill in the missing fields of "Acme Ltd"' }))
    const dialog = await screen.findByRole("dialog")
    await userEvent.type(await within(dialog).findByRole("textbox", { name: "Sector" }), "Energy")
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Still missing: City.")
  })
})

describe("TasksPage sections", () => {
  const FINISHED = task("9", { title: "Send the minutes", status: "done" })
  const STARTED = task("8", { title: "Draft the proposal", status: "in_progress" })

  it("keeps open tasks in To do on top and collapses Done by default", async () => {
    setup("editor", [FINISHED, GENERAL, STARTED])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await screen.findByText("Call the sponsor")

    const todo = screen.getByRole("region", { name: /to do/i })
    const titles = within(todo).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)
    expect(titles).toEqual(["Call the sponsor", "Draft the proposal"])
    expect(screen.queryByText("Send the minutes")).not.toBeInTheDocument()

    const toggle = screen.getByRole("button", { name: "Done (1)" })
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).not.toBeNull()
  })

  it("shows done tasks below once Done is expanded, from the keyboard too", async () => {
    setup("editor", [FINISHED, GENERAL])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    const toggle = await screen.findByRole("button", { name: "Done (1)" })
    toggle.focus()
    await userEvent.keyboard("{Enter}")
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    const finished = screen.getByText("Send the minutes")
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toContainElement(finished)
    // Done tasks sit after the open ones.
    const order = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)
    expect(order).toEqual(["Call the sponsor", "Send the minutes"])
    await userEvent.click(toggle)
    expect(screen.queryByText("Send the minutes")).not.toBeInTheDocument()
  })

  it("shows a friendly note when everything is done", async () => {
    setup("editor", [FINISHED])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    expect(await screen.findByText("Nothing left to do. Nice work!")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Done (1)" })).toBeInTheDocument()
  })
})
