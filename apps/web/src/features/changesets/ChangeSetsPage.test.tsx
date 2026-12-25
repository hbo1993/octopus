import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { InlineChangeSet } from "@/features/ai/InlineChangeSet"

import { ChangeSetsPage } from "./ChangeSetsPage"

const WS = "88888888-8888-4888-8888-888888888888"
const CS = "99999999-9999-4999-8999-999999999999"
const ITEMS = ["Alice Martin", "Bob Lee", "Chen Wu"].map((name, i) => ({
  id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${i}`,
  action: "create_node",
  node: { display_name: name, node_type_key: "person", mode: "draft", acknowledge_duplicates: false },
}))

const PERSON_T = {
  id: "66666666-6666-4666-8666-666666666661", key: "person", label: "Person", color: null, description: null, icon: "user",
  icon_unrecognised: false, is_association: false, is_context_capable: false, has_power_interest: true, is_event: false, is_milestone: false, is_person: false, has_notes: false,
  archived_at: null, version: 1, properties: [], participants: [],
}

const ROLE_DEF = {
  id: "77777777-7777-4777-8777-000000000001", key: "job_title", label: "Job title", description: null, datatype: "short_text",
  required_for_complete: false, is_personal_data: false, default_value: null, is_temporal: false, options: [],
  constraints: {}, display_order: 1, version: 1,
}
const PERSON_WITH_ROLE = { ...PERSON_T, properties: [ROLE_DEF] }

const EXISTING = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

const EVENT_T = { ...{
  id: "66666666-6666-4666-8666-666666666662", key: "event", label: "Event", color: null, description: null, icon: "calendar",
  icon_unrecognised: false, is_association: false, is_context_capable: false, has_power_interest: false, is_event: true, is_milestone: false, is_person: false, has_notes: false,
  archived_at: null, version: 1, properties: [], participants: [],
} }
const UNDATED = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000009", action: "create_node",
  node: { display_name: "Steering review", node_type_key: "event", mode: "active", acknowledge_duplicates: false },
}

function serve(role: "editor" | "viewer", { refuse = false, items = ITEMS, types = [PERSON_T, EVENT_T] }: { refuse?: boolean; items?: unknown[]; types?: unknown[] } = {}) {
  setCsrfToken("csrf-synthetic-token")
  const proposal = {
    id: CS, title: "Import batch 1", status: "draft", created_at: "2026-12-17T09:00:00Z", reverts_id: null,
    proposed_by: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", reviewed_by: null, source: "import", items,
    labels: { nodes: {}, relationships: {} }, fingerprint: "f".repeat(64), application: null,
    undone_by_id: null, undo_fingerprint: null,
  }
  const fetchMock = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path === `/api/v1/workspaces/${WS}`) {
      return jsonResponse({ id: WS, name: "Engagement", role, version: 1, team_group: "Unit8" })
    }
    if (path.endsWith(`/change-sets/${CS}/apply`)) {
      if (refuse) {
        return jsonResponse({
          type: "validation_failed", title: "Validation failed", status: 422, detail: "Give the event a date.",
          code: "event_date_required", item_id: ITEMS[1].id,
        }, 422)
      }
      return jsonResponse({ ...proposal, status: "applied" })
    }
    if (path.endsWith(`/change-sets/${CS}`)) {
      if (request.method === "PATCH") return jsonResponse({ ...proposal, ...((await request.clone().json()) as object) })
      return jsonResponse(proposal)
    }
    if (path.endsWith("/change-sets")) return jsonResponse([proposal])
    if (path.endsWith("/node-types")) return jsonResponse(types)
    if (path.endsWith("/group-categories")) return jsonResponse([])
    if (path.endsWith(`/nodes/${EXISTING}`)) return jsonResponse({ id: EXISTING, display_name: "Dana Ross", type: { id: PERSON_T.id, key: "person", label: "Person" } })
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

async function render() {
  await renderWithProviders(<ChangeSetsPage workspaceId={WS} proposalId={CS} select={() => {}} />, {
    queryClient: createTestQueryClient(), initialPath: `/w/${WS}/change-sets?proposal=${CS}`,
  })
}

describe("Change set items", () => {
  it("titles a new record by its type, with the type's icon, instead of a Type row", async () => {
    serve("editor")
    await render()
    const headings = await screen.findAllByRole("heading", { level: 3, name: "Create Person" })
    expect(headings).toHaveLength(3)
    expect(headings[0].querySelector('[data-icon="user"]')).not.toBeNull()
    expect(screen.queryByText("Create entity")).toBeNull()
  })

  it("shows a new event's missing date and lets the reviewer add it", async () => {
    const fetchMock = serve("editor", { items: [UNDATED] })
    await render()
    expect(await screen.findByText(/Missing: use Edit item to add it/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Edit item" }))
    const date = screen.getByLabelText("Date")
    await userEvent.type(date, "2027-04-15")
    await userEvent.click(screen.getByRole("button", { name: "Save edit" }))
    const patch = fetchMock.mock.calls.map(([r]) => r as Request).find((r) => r.method === "PATCH")
    const body = (await patch!.clone().json()) as { items: { node: { starts_on?: string } }[] }
    expect(body.items[0].node.starts_on).toBe("2027-04-15")
  })

  it("lets the reviewer edit a new record's properties, not only its name", async () => {
    const item = { ...ITEMS[0], node: { ...ITEMS[0].node, properties: { job_title: { state: "value", value: "Analyst" } } } }
    const fetchMock = serve("editor", { items: [item], types: [PERSON_WITH_ROLE, EVENT_T] })
    await render()
    expect(await screen.findByText("Job title")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Edit item" }))
    const field = screen.getByRole("textbox", { name: "Job title" })
    expect(field).toHaveValue("Analyst")
    await userEvent.clear(field)
    await userEvent.type(field, "Head of Data")
    await userEvent.click(screen.getByRole("button", { name: "Save edit" }))
    const patch = fetchMock.mock.calls.map(([r]) => r as Request).find((r) => r.method === "PATCH")
    const body = (await patch!.clone().json()) as { items: { node: { properties: Record<string, unknown> } }[] }
    expect(body.items[0].node.properties.job_title).toEqual({ state: "value", value: "Head of Data" })
  })

  it("lets the reviewer edit a proposed change to an existing record", async () => {
    const item = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000005", action: "edit_node_fields", node: { kind: "node", id: EXISTING },
      properties: { job_title: { state: "value", value: "Analyst" } }, power_interest: "monitor",
    }
    const fetchMock = serve("editor", { items: [item], types: [PERSON_WITH_ROLE, EVENT_T] })
    await render()
    await userEvent.click(await screen.findByRole("button", { name: "Edit item" }))
    const field = await screen.findByRole("textbox", { name: "Job title" })
    expect(field).toHaveValue("Analyst")
    // Only what the proposal changes is offered: no name field, since the name isn't changing.
    expect(screen.queryByRole("textbox", { name: "Proposed name" })).toBeNull()
    expect(screen.getByRole("combobox", { name: "Power / interest" })).toHaveTextContent("Monitor")
    await userEvent.clear(field)
    await userEvent.type(field, "Head of Data")
    await userEvent.click(screen.getByRole("button", { name: "Save edit" }))
    const patch = fetchMock.mock.calls.map(([r]) => r as Request).find((r) => r.method === "PATCH")
    const body = (await patch!.clone().json()) as { items: { properties: Record<string, unknown>; power_interest: string; display_name?: string }[] }
    expect(body.items[0].properties.job_title).toEqual({ state: "value", value: "Head of Data" })
    expect(body.items[0].power_interest).toBe("monitor")
    expect(body.items[0].display_name).toBeUndefined()
  })

  it("lets the reviewer add aliases and power / interest to a new record", async () => {
    const user = userEvent.setup()
    const fetchMock = serve("editor", { items: [ITEMS[0]] })
    await render()
    await user.click(await screen.findByRole("button", { name: "Edit item" }))
    await user.type(screen.getByLabelText("Add alias"), "Ali{Enter}")
    await user.click(screen.getByRole("combobox", { name: "Power / interest" }))
    await user.click(await screen.findByRole("option", { name: "Keep informed" }))
    await user.click(screen.getByRole("button", { name: "Save edit" }))
    const patch = fetchMock.mock.calls.map(([r]) => r as Request).find((r) => r.method === "PATCH")
    const body = (await patch!.clone().json()) as { items: { node: { aliases?: string[]; power_interest?: string } }[] }
    expect(body.items[0].node.aliases).toEqual(["Ali"])
    expect(body.items[0].node.power_interest).toBe("keep_informed")
  })

  it("names the item a refused apply stopped on", async () => {
    serve("editor", { refuse: true })
    await render()
    await userEvent.click(await screen.findByRole("button", { name: /Approve all 3/ }))
    await userEvent.click(screen.getAllByRole("button", { name: "Apply 3 approved" })[0])
    expect(await screen.findByRole("alert")).toHaveTextContent("Item 2, Bob Lee: Give the event a date.")
  })
})

describe("Approve all in a change set", () => {
  it("ticks every item in one click, and applies them all with the apply button", async () => {
    const fetchMock = serve("editor")
    await render()
    await userEvent.click(await screen.findByRole("button", { name: /Approve all 3/ }))
    for (const n of [1, 2, 3]) expect(screen.getByRole("checkbox", { name: `Approve item ${n}` })).toBeChecked()
    // Nothing is written until the reviewer applies.
    expect(fetchMock.mock.calls.some(([r]) => (r as Request).method === "POST")).toBe(false)
    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }))
    expect(screen.getByRole("checkbox", { name: "Approve item 2" })).not.toBeChecked()
    await userEvent.click(screen.getByRole("button", { name: /Approve all 3/ }))
    // The same apply action sits next to "Approve all" and at the bottom of the list.
    const applyButtons = screen.getAllByRole("button", { name: "Apply 3 approved" })
    expect(applyButtons).toHaveLength(2)
    await userEvent.click(applyButtons[0])
    const applied = fetchMock.mock.calls.map(([r]) => r as Request).find((r) => r.method === "POST")
    expect(new URL(applied!.url).pathname).toBe(`/api/v1/workspaces/${WS}/change-sets/${CS}/apply`)
    expect(((await applied!.clone().json()) as { approve: string[] }).approve).toEqual(ITEMS.map((i) => i.id))
  })

  it("is not offered to viewers", async () => {
    serve("viewer")
    await render()
    await screen.findByRole("heading", { name: "Import batch 1" })
    expect(screen.queryByRole("button", { name: /Approve all/ })).not.toBeInTheDocument()
  })
})

describe("Octopilot's proposal in the chat", () => {
  it("edits a proposed record in place, then applies it from the chat", async () => {
    const user = userEvent.setup()
    const item = { ...ITEMS[0], node: { ...ITEMS[0].node, properties: { job_title: { state: "value", value: "Analyst" } } } }
    const fetchMock = serve("editor", { items: [item], types: [PERSON_WITH_ROLE, EVENT_T] })
    const onApplied = vi.fn()
    await renderWithProviders(<InlineChangeSet workspaceId={WS} changeSetId={CS} canApply onApplied={onApplied} />, {
      queryClient: createTestQueryClient(), initialPath: `/w/${WS}/graph`,
    })
    await user.click(await screen.findByRole("button", { name: "Edit this change" }))
    const field = screen.getByRole("textbox", { name: "Job title" })
    await user.clear(field)
    await user.type(field, "Head of Data")
    // Apply waits until the edit is saved.
    expect(screen.getByRole("button", { name: "Apply all changes" })).toBeDisabled()
    await user.click(screen.getByRole("button", { name: "Save edit" }))
    const patch = fetchMock.mock.calls.map(([r]) => r as Request).find((r) => r.method === "PATCH")
    const body = (await patch!.clone().json()) as { items: { node: { properties: Record<string, unknown> } }[] }
    expect(body.items[0].node.properties.job_title).toEqual({ state: "value", value: "Head of Data" })
    await screen.findByRole("button", { name: "Edit this change" })
    await user.click(screen.getByRole("button", { name: "Apply all changes" }))
    await vi.waitFor(() => expect(onApplied).toHaveBeenCalled())
  })

  it("a viewer sees the proposal without Edit or Apply", async () => {
    serve("viewer")
    await renderWithProviders(<InlineChangeSet workspaceId={WS} changeSetId={CS} canApply={false} onApplied={() => {}} />, {
      queryClient: createTestQueryClient(), initialPath: `/w/${WS}/graph`,
    })
    await screen.findAllByRole("heading", { name: "Create Person" })
    expect(screen.queryByRole("button", { name: "Edit this change" })).toBeNull()
    expect(screen.queryByRole("button", { name: /Apply/ })).toBeNull()
  })
})

