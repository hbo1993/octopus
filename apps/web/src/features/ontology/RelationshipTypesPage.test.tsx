import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { NodeType, RelationshipType, Workspace } from "@/api/types"
import { workspaceKeys } from "@/features/workspaces/api"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { RelationshipTypesPage } from "./RelationshipTypesPage"

const WS = "33333333-3333-4333-8333-333333333333"
const PERSON = "66666666-6666-4666-8666-666666666661"
const PROJECT = "66666666-6666-4666-8666-666666666662"

function nodeType(id: string, key: string, label: string): NodeType {
  return { id, key, label, description: null, icon: null, color: null, archived_at: null, version: 1, properties: [] }
}

const leads: RelationshipType = {
  id: "99999999-9999-4999-8999-999999999991",
  key: "leads",
  label: "Leads",
  description: null,
  color: null,
  forward_label: "leads",
  inverse_label: "led by",
  is_symmetric: false,
  source_types: [{ id: PERSON, key: "person", label: "Person" }],
  target_types: null,
  allow_self_loop: false,
  version: 2,
  archived_at: null,
}

function seeded(role: Workspace["role"], types: RelationshipType[] = [leads]) {
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(workspaceKeys.detail(WS), { id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role, version: 1 })
  queryClient.setQueryData(["w", WS, "node-types"], [nodeType(PERSON, "person", "Person"), nodeType(PROJECT, "project", "Project")])
  queryClient.setQueryData(["w", WS, "relationship-types"], types)
  return queryClient
}

describe("RelationshipTypesPage", () => {
  it("admin creates a relationship type with sentence preview", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "POST" ? jsonResponse({ ...leads, id: "99999999-9999-4999-8999-999999999992", key: "manages" }, 201) : jsonResponse([leads]),
    )
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    expect(await screen.findByText("Person")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /new relationship type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Manages")
    expect(within(dialog).getByLabelText(/^key/i)).toHaveValue("manages")
    await user.type(within(dialog).getByLabelText(/forward label/i), "manages")
    await user.type(within(dialog).getByLabelText(/inverse label/i), "managed by")
    const sourceGroup = within(dialog).getByRole("group", { name: /source types/i })
    await user.click(within(sourceGroup).getByRole("checkbox", { name: /any type/i }))
    await user.click(within(sourceGroup).getByRole("checkbox", { name: "Person" }))
    const targetGroup = within(dialog).getByRole("group", { name: /target types/i })
    await user.click(within(targetGroup).getByRole("checkbox", { name: /any type/i }))
    await user.click(within(targetGroup).getByRole("checkbox", { name: "Project" }))

    const sentence = within(dialog).getByTestId("relationship-sentence")
    expect(sentence).toHaveTextContent("Person manages Project")
    expect(sentence).toHaveTextContent("Project managed by Person")
    await user.click(within(dialog).getByRole("button", { name: /create relationship type/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(await post.clone().json()).toMatchObject({
      label: "Manages",
      forward_label: "manages",
      inverse_label: "managed by",
      is_symmetric: false,
      source_type_ids: [PERSON],
      target_type_ids: [PROJECT],
    })
  })

  it("lists the sentence with Any type for open ends", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([leads])))
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
    const sentence = await screen.findByTestId("relationship-sentence")
    expect(sentence).toHaveTextContent("Person leads Any type")
    expect(sentence).toHaveTextContent("Any type led by Person")
  })

  it("symmetric mirrors the inverse label and endpoints", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "POST" ? jsonResponse({ ...leads, is_symmetric: true }, 201) : jsonResponse([leads]),
    )
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /new relationship type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Works with")
    await user.type(within(dialog).getByLabelText(/forward label/i), "works with")
    await user.click(within(dialog).getByRole("checkbox", { name: /symmetric/i }))
    expect(within(dialog).queryByLabelText(/inverse label/i)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("group", { name: /target types/i })).not.toBeInTheDocument()
    const group = within(dialog).getByRole("group", { name: /allowed types/i })
    await user.click(within(group).getByRole("checkbox", { name: /any type/i }))
    await user.click(within(group).getByRole("checkbox", { name: "Person" }))
    expect(within(dialog).getByTestId("relationship-sentence")).toHaveTextContent("Person works with Person")
    await user.click(within(dialog).getByRole("button", { name: /create relationship type/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    const body = await post.clone().json()
    expect(body).toMatchObject({ is_symmetric: true, source_type_ids: [PERSON], target_type_ids: [PERSON] })
    expect(body.inverse_label).toBeUndefined()
  })

  it("edit mode cannot remove existing endpoints", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "PATCH" ? jsonResponse({ ...leads, version: 3 }) : jsonResponse([leads]),
    )
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /edit leads/i }))
    const dialog = await screen.findByRole("dialog")
    const source = within(dialog).getByRole("group", { name: /source types/i })
    expect(within(source).getByRole("checkbox", { name: /person/i })).toBeDisabled()
    expect(within(source).getByRole("checkbox", { name: /person/i })).toBeChecked()
    const target = within(dialog).getByRole("group", { name: /target types/i })
    expect(within(target).getByRole("checkbox", { name: /any type/i })).toBeDisabled()
    await user.click(within(source).getByRole("checkbox", { name: "Project" }))
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
    const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
    expect(patch.headers.get("If-Match")).toBe('"2"')
    expect(await patch.clone().json()).toMatchObject({
      add_source_type_ids: [PROJECT],
      add_target_type_ids: [],
      source_any: false,
      target_any: false,
    })
  })

  it("editor sees relationship types read-only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([leads])))
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("editor") })
    expect(await screen.findByText("Leads")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /new relationship type/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
  })

  it("version conflict keeps input", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) =>
        request.method === "PATCH"
          ? jsonResponse({ type: "version_conflict", title: "Version conflict", status: 409, current_version: 4 }, 409)
          : jsonResponse([leads]),
      ),
    )
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /edit leads/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), " more")
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))

    expect(await within(dialog).findByText(/changed while you were working/i)).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^label/i)).toHaveValue("Leads more")
  })

  it("shows permission denied on 403", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403 }, 403)))
    const qc = createTestQueryClient()
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: qc })
    expect(await screen.findByRole("heading", { name: /can't view relationship types/i })).toBeInTheDocument()
  })
})
