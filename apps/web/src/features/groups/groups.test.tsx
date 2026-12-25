import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeType, Workspace } from "@/api/types"
import { workspaceKeys } from "@/features/workspaces/api"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import type { GroupCategory } from "./api"
import { GroupPicker } from "./GroupPicker"
import { EventChannelsSection } from "@/features/channels/EventChannelsSection"
import { GroupsPage } from "./GroupsPage"

const WS = "33333333-3333-4333-8333-333333333333"
const PERSON = "66666666-6666-4666-8666-666666666661"
const COMPANY_ID = "55555555-5555-4555-8555-555555555551"
const value = (id: string, name: string) => ({ id, key: null, name, orientation: "vertical" as const, version: 1 })
const company: GroupCategory = {
  id: COMPANY_ID, built_in: null, name: "Company", node_type_ids: [PERSON], version: 1,
  values: [value("55555555-5555-4555-8555-555555555552", "Unit8"), value("55555555-5555-4555-8555-555555555553", "DGE")],
}
const team: GroupCategory = {
  id: "55555555-5555-4555-8555-555555555561", built_in: null, name: "Team", node_type_ids: [PERSON], version: 1,
  values: [value("55555555-5555-4555-8555-555555555562", "Steering")],
}
const powerInterest: GroupCategory = {
  id: null, built_in: "power_interest", name: "Power & interest", node_type_ids: [PERSON], version: 0,
  values: [
    { id: null, key: "manage_closely", name: "Manage closely", orientation: "vertical", version: 0 },
    { id: null, key: "monitor", name: "Monitor", orientation: "vertical", version: 0 },
  ],
}
const categories = [company, team, powerInterest]
const MEETING = "57575757-5757-4575-8575-575757575751"
const FAX = "57575757-5757-4575-8575-575757575752"
const channels = [
  { id: MEETING, name: "Meeting", icon_key: "users", position: 0, archived: false, version: 3 },
  { id: FAX, name: "Fax", icon_key: "file-text", position: 1, archived: true, version: 1 },
]

function seeded(role: Workspace["role"]) {
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(workspaceKeys.detail(WS), { id: WS, name: "Synthetic Gamma", role, version: 1, team_group: "Unit8" })
  queryClient.setQueryData(["w", WS, "group-categories"], categories)
  queryClient.setQueryData(["w", WS, "node-types"], [])
  queryClient.setQueryData(["w", WS, "event-channels"], channels)
  return queryClient
}

describe("GroupsPage", () => {
  it("an administrator adds a value to a category; the request names the category", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => {
      if (request.method === "POST") return jsonResponse({ ...value("55555555-5555-4555-8555-555555555554", "Capgemini"), category_id: COMPANY_ID }, 201)
      return jsonResponse(request.url.includes("group-categories") ? categories : [])
    })
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<GroupsPage workspaceId={WS} />, { queryClient: seeded("admin") })

    const card = await screen.findByRole("listitem", { name: "Company" })
    await user.click(within(card).getByRole("button", { name: /add value/i }))
    await user.type(within(card).getByLabelText(/value name/i), "Capgemini")
    await user.click(within(card).getByRole("button", { name: "Add" }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(post.url).toMatch(/\/groups$/)
    expect(await post.clone().json()).toEqual({ name: "Capgemini", orientation: "vertical", category_id: COMPANY_ID })
  })

  it("shows Power & interest as built-in with fixed values", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(categories)))
    await renderWithProviders(<GroupsPage workspaceId={WS} />, { queryClient: seeded("admin") })
    const card = await screen.findByRole("listitem", { name: "Power & interest" })
    expect(within(card).getByText("Built-in")).toBeInTheDocument()
    expect(within(card).getByText("Manage closely")).toBeInTheDocument()
    expect(within(card).queryByRole("button", { name: /add value/i })).not.toBeInTheDocument()
    expect(within(card).queryByRole("button", { name: /^edit/i })).not.toBeInTheDocument()
    expect(within(card).getByRole("link", { name: "Node types" })).toBeInTheDocument()
  })

  it("Company is built in: its name is fixed and it always applies to the Person type", async () => {
    const user = userEvent.setup()
    const builtInCompany = { ...company, built_in: "company" as const }
    const personType = { id: PERSON, key: "person", label: "Person", is_person: true, archived_at: null } as unknown as NodeType
    const projectType = { id: "66666666-6666-4666-8666-666666666662", key: "project", label: "Project", is_person: false, archived_at: null } as unknown as NodeType
    vi.stubGlobal("fetch", vi.fn(async (request: Request) =>
      jsonResponse(request.url.includes("group-categories") ? [builtInCompany, team, powerInterest] : request.url.includes("node-types") ? [personType, projectType] : [])))
    const queryClient = seeded("admin")
    queryClient.setQueryData(["w", WS, "group-categories"], [builtInCompany, team, powerInterest])
    queryClient.setQueryData(["w", WS, "node-types"], [personType, projectType])
    await renderWithProviders(<GroupsPage workspaceId={WS} />, { queryClient })

    const card = await screen.findByRole("listitem", { name: "Company" })
    expect(within(card).getByText("Built-in")).toBeInTheDocument()
    await user.click(within(card).getByRole("button", { name: "Edit Company" }))
    const form = await screen.findByRole("form", { name: "Edit Company" })
    expect(within(form).getByRole("textbox", { name: /category name/i })).toHaveAttribute("readonly")
    const person = within(form).getByRole("checkbox", { name: "Person" })
    expect(person).toBeChecked()
    expect(person).toBeDisabled()
    expect(within(form).getByRole("checkbox", { name: "Project" })).toBeEnabled()
  })

  it.each(["viewer", "editor"] as const)("a %s sees the categories read-only", async (role) => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(categories)))
    await renderWithProviders(<GroupsPage workspaceId={WS} />, { queryClient: seeded(role) })
    const card = await screen.findByRole("listitem", { name: "Company" })
    expect(within(card).getByText("Unit8")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /new category/i })).not.toBeInTheDocument()
    expect(within(card).queryByRole("button", { name: /add value|edit/i })).not.toBeInTheDocument()
  })
})

// Event channels now live on the Event type (Node types page); the section is tested on its own.
describe("Event channels", () => {
  it("an administrator adds a channel with a name and an icon", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => request.method === "POST"
      ? jsonResponse({ id: "57575757-5757-4575-8575-575757575753", name: "Site visit", icon_key: "circle", position: 2, archived: false, version: 1 }, 201)
      : jsonResponse(request.url.includes("event-channels") ? channels : categories))
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<EventChannelsSection workspaceId={WS} admin />, { queryClient: seeded("admin") })

    const section = await screen.findByRole("region", { name: "Event channels" })
    await user.click(within(section).getByRole("button", { name: /add channel/i }))
    await user.type(within(section).getByLabelText(/channel name/i), "Site visit")
    await user.click(within(section).getByRole("button", { name: "Add" }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(post.url).toMatch(/\/event-channels$/)
    expect(await post.clone().json()).toEqual({ name: "Site visit", icon_key: "circle" })
  })

  it("an administrator archives and restores channels and reorders them", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) => jsonResponse(
      request.method === "PATCH" ? { ...channels[0], archived: true, version: 4 } : request.method === "PUT" ? [...channels].reverse() : channels))
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<EventChannelsSection workspaceId={WS} admin />, { queryClient: seeded("admin") })

    const section = await screen.findByRole("region", { name: "Event channels" })
    expect(within(section).getByRole("listitem", { name: "Fax" })).toHaveTextContent("Archived")
    expect(within(section).getByRole("button", { name: "Restore Fax" })).toBeInTheDocument()
    await user.click(within(section).getByRole("button", { name: "Archive Meeting" }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
    const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
    expect(patch.url).toMatch(new RegExp(`/event-channels/${MEETING}$`))
    expect(patch.headers.get("If-Match")).toBe('"3"')
    expect(await patch.clone().json()).toEqual({ archived: true })

    await user.click(within(section).getByRole("button", { name: "Move Fax up" }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(1))
    const [put] = fetchMock.mock.calls.find(([r]) => r.method === "PUT")!
    expect(put.url).toMatch(/\/event-channel-order$/)
    expect(await put.clone().json()).toEqual({ channel_ids: [FAX, MEETING] })
  })

  it.each(["viewer", "editor"] as const)("a %s sees the channels without actions", async (role) => {
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => jsonResponse(request.url.includes("event-channels") ? channels : categories)))
    await renderWithProviders(<EventChannelsSection workspaceId={WS} admin={false} />, { queryClient: seeded(role) })
    const section = await screen.findByRole("region", { name: "Event channels" })
    expect(within(section).getByRole("listitem", { name: "Meeting" })).toBeInTheDocument()
    expect(within(section).queryByRole("button")).not.toBeInTheDocument()
  })
})

describe("GroupPicker", () => {
  it("offers one choice per category and replaces only that category's value", async () => {
    const user = userEvent.setup()
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(categories)))
    const onChange = vi.fn()
    await renderWithProviders(<GroupPicker workspaceId={WS} nodeTypeId={PERSON} value={["Unit8", "Steering"]} onChange={onChange} />,
      { queryClient: seeded("editor") })

    // Power & interest has its own field, so only Company and Team are offered here.
    expect(screen.queryByRole("combobox", { name: "Power & interest" })).not.toBeInTheDocument()
    await user.click(await screen.findByRole("combobox", { name: "Company" }))
    await user.click(await screen.findByRole("option", { name: "DGE" }))
    expect(onChange).toHaveBeenLastCalledWith(["Steering", "DGE"])

    await user.click(screen.getByRole("combobox", { name: "Team" }))
    await user.click(await screen.findByRole("option", { name: "None" }))
    expect(onChange).toHaveBeenLastCalledWith(["Unit8"])
  })

  it("warns about a legacy record holding several values in one category until one is picked", async () => {
    const user = userEvent.setup()
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(categories)))
    const onChange = vi.fn()
    await renderWithProviders(<GroupPicker workspaceId={WS} nodeTypeId={PERSON} value={["Unit8", "DGE"]} onChange={onChange} />,
      { queryClient: seeded("editor") })
    expect(await screen.findByText("Pick one Company")).toBeInTheDocument()
    await user.click(screen.getByRole("combobox", { name: "Company" }))
    await user.click(await screen.findByRole("option", { name: "Unit8" }))
    expect(onChange).toHaveBeenLastCalledWith(["Unit8"])
  })
})
