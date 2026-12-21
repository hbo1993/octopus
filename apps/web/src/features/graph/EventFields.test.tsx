import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Node, Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { EventFields, EventImportantButton } from "./EventsSection"

const WS = "33333333-3333-4333-8333-333333333333"
const EVENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
const CALL = "73737373-7373-4373-8373-737373737373"

const event = {
  id: EVENT, type: { id: "t-event", key: "event", label: "Event" }, display_name: "Synthetic visit",
  version: 4, event_status: "planned", starts_on: "2099-01-04", is_important: false, event_channel_id: CALL,
  saved_as_draft: false, properties: {},
} as unknown as Node

function serve(role: Workspace["role"]) {
  setCsrfToken("csrf-synthetic-token")
  const writes: { method: string; ifMatch: string | null; body: unknown }[] = []
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (request.method !== "GET") {
      writes.push({ method: request.method, ifMatch: request.headers.get("If-Match"), body: await request.json() })
      return jsonResponse({ ...event, version: 5 })
    }
    if (path === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic", role, version: 1, team_group: "Team", can_delete: false })
    if (path.endsWith("/event-channels")) return jsonResponse([{ id: CALL, name: "Call", icon_key: "phone", position: 0, archived: false, version: 1 }])
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  }))
  return writes
}

const render = (role: Workspace["role"]) => {
  const writes = serve(role)
  void renderWithProviders(
    <div className="@container/inspector">
      <EventImportantButton workspaceId={WS} node={event} />
      <EventFields workspaceId={WS} node={event} />
    </div>,
    { queryClient: createTestQueryClient() },
  )
  return writes
}

describe("Event fields in the inspector", () => {
  it("shows status, date and channel once each as property rows", async () => {
    render("viewer")
    expect(await screen.findByRole("group", { name: "Status" })).toHaveTextContent("Planned")
    expect(screen.getByRole("group", { name: "Date" })).toHaveTextContent("4 Jan 2099")
    expect(await screen.findByText("Call")).toBeInTheDocument()
    // Viewers read: no status menu, no date or channel edit, no star toggle (it is not important).
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })

  it("an editor confirms the event from the status badge", async () => {
    const writes = render("editor")
    await userEvent.click(await screen.findByRole("button", { name: /^Status: Planned/ }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Confirmed/ }))
    await waitFor(() => expect(writes).toEqual([{ method: "PATCH", ifMatch: '"4"', body: { event_status: "confirmed", mode: "active" } }]))
  })

  it("an editor changes the date in place and marks it important", async () => {
    const writes = render("editor")
    const date = await screen.findByRole("group", { name: "Date" })
    await userEvent.click(await within(date).findByRole("button", { name: "Change date" }))
    const input = within(date).getByLabelText("Date")
    await userEvent.clear(input)
    await userEvent.type(input, "2099-02-01{Enter}")
    await waitFor(() => expect(writes.map((w) => w.body)).toEqual([{ starts_on: "2099-02-01", mode: "active" }]))
    await userEvent.click(screen.getByRole("button", { name: "Important" }))
    await waitFor(() => expect(writes.map((w) => w.body)).toContainEqual({ is_important: true, mode: "active" }))
  })
})
