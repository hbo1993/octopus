import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Node, NodeType, Workspace } from "@/api/types"
import { claim } from "@/test/claims"
import { jsonResponse, renderWithProviders } from "@/test/utils"

import type { Task } from "./api"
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
  is_association: false, is_context_capable: false, has_power_interest: false, is_event: false, is_milestone: false,
  has_notes: false, can_have_events: true, can_have_milestones: true, color: null, archived_at: null, version: 1,
  participants: [], properties: [def("sector", "Sector"), def("city", "City"), def("website", "Website")],
} as unknown as NodeType

function node(id: string, name: string, version = 5): Node {
  return {
    id, type: { id: TYPE_ID, key: "organisation", label: "Organisation" }, display_name: name, is_draft: false,
    lifecycle: "active", version, properties: {}, missing_required: [], saved_as_draft: false, aliases: [],
    participants: [], missing_participants: [], created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    claim: claim(),
  } as Node
}

function workspace(role: Workspace["role"]): Workspace {
  return { id: WS, name: "Synthetic Gamma", role, version: 1, team_group: "Unit8" }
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
    expect(screen.getByRole("button", { name: '"Acme Ltd" and "Acme" are the same' })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: '"Acme Ltd" and "Acme" are different' })).toBeInTheDocument()
    expect(screen.getAllByRole("link", { name: "Acme" })[0]).toHaveAttribute("href", `/w/${WS}/entities/${EXISTING}`)
    // A legacy duplicate task without its match: Done plus a hint.
    expect(screen.getByRole("button", { name: 'Mark "Old duplicate" done' })).toBeInTheDocument()
    expect(screen.getByText("Open both records to compare.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: 'Fill in the missing fields of "Acme Ltd"' })).toBeInTheDocument()
  })

  it("lets viewers see status only", async () => {
    setup("viewer", [GENERAL, SAME])
    await renderWithProviders(<TasksPage workspaceId={WS} />)
    await screen.findByText("Call the sponsor")
    expect(screen.queryAllByRole("button")).toHaveLength(0)
    expect(screen.getAllByText("Open")).toHaveLength(2)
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
