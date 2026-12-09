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

function nodeType(id: string, key: string, label: string, contextCapable = false): NodeType {
  return {
    id,
    key,
    label,
    description: null,
    icon: null,
    icon_unrecognised: false,
    is_association: false,
    is_context_capable: contextCapable,
    color: null,
    archived_at: null,
    version: 1,
    distribution_default: "standard",
    properties: [],
    participants: [],
  }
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
  context_types: null,
  max_per_source: null,
  max_per_target: null,
  cardinality_scope: "global",
  duplicate_policy: "flag_overlapping",
  distribution_default: "standard",
  version: 2,
  archived_at: null,
}

function seeded(role: Workspace["role"], types: RelationshipType[] = [leads]) {
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(workspaceKeys.detail(WS), { id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role, version: 1 })
  queryClient.setQueryData(["w", WS, "node-types"], [nodeType(PERSON, "person", "Person"), nodeType(PROJECT, "project", "Project", true)])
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

  it("confirms an internal only distribution default downgrade before saving", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const internal = { ...leads, distribution_default: "internal_only" as const }
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "PATCH" ? jsonResponse({ ...internal, distribution_default: "standard", version: 3 }) : jsonResponse([internal]),
    )
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [internal]) })

    await user.click(await screen.findByRole("button", { name: /edit leads/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("radio", { name: "Standard" }))
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
    expect(await within(dialog).findByText(/tick the confirmation/i)).toBeInTheDocument()
    expect(within(dialog).getByRole("checkbox", { name: /confirm the change to standard/i })).toHaveFocus()
    expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(0)

    await user.click(within(dialog).getByRole("checkbox", { name: /confirm the change to standard/i }))
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
    expect(await within(dialog).findByText("A reason is required.")).toBeInTheDocument()
    expect(within(dialog).getByRole("textbox", { name: /^reason/i })).toHaveFocus()
    expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(0)
    await user.type(within(dialog).getByRole("textbox", { name: /^reason/i }), "Synthetic reason: no client-sensitive notes")
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
    const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
    expect(await patch.clone().json()).toMatchObject({ distribution_default: "standard", confirm: true, reason: "Synthetic reason: no client-sensitive notes" })
  })

  it("shows a server reason_required error on the reason field", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const internal = { ...leads, distribution_default: "internal_only" as const }
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "PATCH"
        ? jsonResponse(
            {
              type: "validation_failed",
              title: "Validation failed",
              status: 422,
              errors: [{ loc: ["body", "reason"], code: "required", msg: "Field is required." }],
            },
            422,
          )
        : jsonResponse([internal]),
    )
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [internal]) })

    await user.click(await screen.findByRole("button", { name: /edit leads/i }))
    const dialog = await screen.findByRole("dialog")
    await user.click(within(dialog).getByRole("radio", { name: "Standard" }))
    await user.click(within(dialog).getByRole("checkbox", { name: /confirm the change to standard/i }))
    const reason = within(dialog).getByRole("textbox", { name: /^reason/i })
    await user.type(reason, "Synthetic reason: no client-sensitive notes")
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
    await waitFor(() => expect(reason).toHaveAccessibleDescription(/Field is required\./))
    expect(reason).toHaveAttribute("aria-invalid", "true")
  })

  it("an unexpected confirmation_required offers a reload instead of a missing checkbox", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) =>
        request.method === "PATCH"
          ? jsonResponse({ type: "confirmation_required", title: "Confirmation required", status: 409 }, 409)
          : jsonResponse([leads]),
      ),
    )
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
    await user.click(await screen.findByRole("button", { name: /edit leads/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), " more")
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
    expect(
      await within(dialog).findByText("These settings changed since you opened them. Reload to see the current values."),
    ).toBeInTheDocument()
    expect(within(dialog).queryByText(/tick the confirmation/i)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole("checkbox", { name: /confirm the change/i })).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^label/i)).toHaveValue("Leads more")
    await user.click(within(dialog).getByRole("button", { name: /reload latest/i }))
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
  })

  it.each([
    { name: "archive", archived_at: null, button: /archive leads/i, confirm: /^archive$/i, suffix: "archive" },
    { name: "restore", archived_at: "2026-12-01T00:00:00Z", button: /restore leads/i, confirm: /^restore$/i, suffix: "restore" },
  ])("$name asks for confirmation then posts with If-Match", async ({ archived_at, button, confirm, suffix }) => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const row = { ...leads, archived_at }
    const fetchMock = vi.fn(async (request: Request) =>
      request.method === "POST" ? jsonResponse({ ...row, version: 3 }) : jsonResponse([row]),
    )
    vi.stubGlobal("fetch", fetchMock)
    const qc = seeded("admin", [row])
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: qc })

    await user.click(await screen.findByRole("button", { name: button }))
    const confirmation = await screen.findByRole("alertdialog")
    expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(0)
    await user.click(within(confirmation).getByRole("button", { name: confirm }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
    const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
    expect(new URL(post.url).pathname).toBe(`/api/v1/workspaces/${WS}/relationship-types/${leads.id}/${suffix}`)
    expect(post.headers.get("If-Match")).toBe('"2"')
  })

  it("keeps the archive confirmation open when the server rejects it", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) =>
        request.method === "POST"
          ? jsonResponse({ type: "version_conflict", title: "Version conflict", status: 409 }, 409)
          : jsonResponse([leads]),
      ),
    )
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
    await user.click(await screen.findByRole("button", { name: /archive leads/i }))
    const confirmation = await screen.findByRole("alertdialog")
    await user.click(within(confirmation).getByRole("button", { name: /^archive$/i }))
    await waitFor(() => expect(within(confirmation).getByRole("button", { name: /^archive$/i })).toBeEnabled())
    expect(screen.getByRole("alertdialog")).toBeInTheDocument()
  })

  it("edit mode opening a restricted endpoint to Any type sends source_any with no add ids", async () => {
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
    await user.click(within(source).getByRole("checkbox", { name: /any type/i }))
    await user.click(within(dialog).getByRole("button", { name: /save changes/i }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
    const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
    const body = await patch.clone().json()
    expect(body).toMatchObject({ source_any: true, add_source_type_ids: [] })
    // The target end was already "any": it must not be re-sent as a loosening.
    expect(body.target_any).toBe(false)
  })

  it("client validation requires an inverse label and a non-empty endpoint selection", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async () => jsonResponse([leads]))
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })

    await user.click(await screen.findByRole("button", { name: /new relationship type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Manages")
    await user.type(within(dialog).getByLabelText(/forward label/i), "manages")
    const source = within(dialog).getByRole("group", { name: /source types/i })
    await user.click(within(source).getByRole("checkbox", { name: /any type/i }))
    await user.click(within(dialog).getByRole("button", { name: /create relationship type/i }))

    expect(await within(dialog).findByText(/inverse label is required/i)).toBeInTheDocument()
    expect(within(dialog).getByText(/choose at least one type, or any type/i, { selector: "p" })).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/inverse label/i)).toHaveFocus()
    expect(within(dialog).getByTestId("relationship-sentence")).toHaveTextContent("(choose types) manages")
    expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(0)
  })

  it("focuses the endpoint picker when only its selection is invalid", async () => {
    const user = userEvent.setup()
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([leads])))
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
    await user.click(await screen.findByRole("button", { name: /new relationship type/i }))
    const dialog = await screen.findByRole("dialog")
    await user.type(within(dialog).getByLabelText(/^label/i), "Manages")
    await user.type(within(dialog).getByLabelText(/forward label/i), "manages")
    await user.type(within(dialog).getByLabelText(/inverse label/i), "managed by")
    const source = within(dialog).getByRole("group", { name: /source types/i })
    await user.click(within(source).getByRole("checkbox", { name: /any type/i }))
    await user.click(within(dialog).getByRole("button", { name: /create relationship type/i }))
    expect(source).toHaveFocus()
  })

  it("viewer sees relationship types read-only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([leads])))
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("viewer") })
    expect(await screen.findByText("Leads")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /new relationship type|edit|archive|restore/i })).not.toBeInTheDocument()
  })

  it("shows loading and error states in the endpoint pickers instead of only Any type", async () => {
    const user = userEvent.setup()
    setCsrfToken("csrf-synthetic-token")
    let fail = true
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        if (request.url.includes("/node-types"))
          return fail ? jsonResponse({ type: "internal_error", title: "Boom", status: 500 }, 500) : jsonResponse([nodeType(PERSON, "person", "Person")])
        return jsonResponse([leads])
      }),
    )
    const qc = createTestQueryClient()
    qc.setQueryData(workspaceKeys.detail(WS), { id: WS, name: "Synthetic Gamma", data_flag: "synthetic", role: "admin", version: 1 })
    qc.setQueryData(["w", WS, "relationship-types"], [leads])
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: qc })

    await user.click(await screen.findByRole("button", { name: /new relationship type/i }))
    const dialog = await screen.findByRole("dialog")
    // Source, target and context type pickers all depend on the node-type list.
    expect(await within(dialog).findAllByText(/couldn't load node types/i)).toHaveLength(3)
    fail = false
    await user.click(within(dialog).getAllByRole("button", { name: /retry/i })[0])
    const source = within(dialog).getByRole("group", { name: /source types/i })
    await user.click(within(source).getByRole("checkbox", { name: /any type/i }))
    expect(await within(source).findByRole("checkbox", { name: "Person" })).toBeInTheDocument()
  })

  it("shows permission denied on 403", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ type: "forbidden_action", title: "Forbidden", status: 403 }, 403)))
    const qc = createTestQueryClient()
    await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: qc })
    expect(await screen.findByRole("heading", { name: /can't view relationship types/i })).toBeInTheDocument()
  })

  describe("M1.4 rules", () => {
    async function openCreate(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole("button", { name: /new relationship type/i }))
      const dialog = await screen.findByRole("dialog")
      await user.type(within(dialog).getByLabelText(/^label/i), "Reports To")
      await user.type(within(dialog).getByLabelText(/forward label/i), "reports to")
      await user.type(within(dialog).getByLabelText(/inverse label/i), "manages")
      return dialog
    }

    it("relationship type editor sets context types, cardinality and duplicate policy", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) =>
        request.method === "POST" ? jsonResponse({ ...leads, id: "99999999-9999-4999-8999-999999999993", key: "reports_to" }, 201) : jsonResponse([leads]),
      )
      vi.stubGlobal("fetch", fetchMock)
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openCreate(user)

      const contextGroup = within(dialog).getByRole("group", { name: /context types/i })
      expect(within(contextGroup).queryByRole("checkbox", { name: /any type/i })).not.toBeInTheDocument()
      expect(within(contextGroup).queryByRole("checkbox", { name: "Person" })).not.toBeInTheDocument()
      await user.click(within(contextGroup).getByRole("checkbox", { name: "Project" }))

      const perSource = within(dialog).getByRole("spinbutton", { name: "At most per source" })
      const perTarget = within(dialog).getByRole("spinbutton", { name: "At most per target" })
      expect(perSource).toHaveValue(null)
      expect(perSource).toHaveAccessibleDescription(/empty = no limit/i)
      expect(perTarget).toHaveValue(null)
      await user.type(perSource, "1")

      await user.click(within(dialog).getByRole("combobox", { name: "Scope" }))
      await user.click(await screen.findByRole("option", { name: "Per context node" }))
      const duplicates = within(dialog).getByRole("combobox", { name: "Duplicates" })
      expect(duplicates).toHaveTextContent("Flag overlapping (default)")
      await user.click(duplicates)
      expect(screen.getByRole("option", { name: "Allow" })).toBeInTheDocument()
      expect(screen.getByRole("option", { name: "Flag overlapping (default)" })).toBeInTheDocument()
      await user.click(screen.getByRole("option", { name: "Reject overlapping" }))

      await user.click(within(dialog).getByRole("button", { name: /create relationship type/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(await post.clone().json()).toMatchObject({
        context_type_ids: [PROJECT],
        max_per_source: 1,
        max_per_target: null,
        cardinality_scope: "per_context_node",
        duplicate_policy: "reject_overlapping",
      })
    })

    it("defaults send no context types, no limits, global scope and flag overlapping", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const fetchMock = vi.fn(async (request: Request) => (request.method === "POST" ? jsonResponse(leads, 201) : jsonResponse([leads])))
      vi.stubGlobal("fetch", fetchMock)
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openCreate(user)
      await user.click(within(dialog).getByRole("button", { name: /create relationship type/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "POST")).toHaveLength(1))
      const [post] = fetchMock.mock.calls.find(([r]) => r.method === "POST")!
      expect(await post.clone().json()).toMatchObject({
        context_type_ids: null,
        max_per_source: null,
        max_per_target: null,
        cardinality_scope: "global",
        duplicate_policy: "flag_overlapping",
      })
    })

    it("edit mode sends only changed rules and keeps existing context types locked", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      const ruled: RelationshipType = {
        ...leads,
        context_types: [{ id: PROJECT, key: "project", label: "Project" }],
        max_per_source: 2,
        duplicate_policy: "reject_overlapping",
      }
      const fetchMock = vi.fn(async (request: Request) => (request.method === "PATCH" ? jsonResponse({ ...ruled, version: 3 }) : jsonResponse([ruled])))
      vi.stubGlobal("fetch", fetchMock)
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [ruled]) })
      await user.click(await screen.findByRole("button", { name: /edit leads/i }))
      const dialog = await screen.findByRole("dialog")
      const contextGroup = within(dialog).getByRole("group", { name: /context types/i })
      expect(within(contextGroup).getByRole("checkbox", { name: /project/i })).toBeDisabled()
      const perSource = within(dialog).getByRole("spinbutton", { name: "At most per source" })
      expect(perSource).toHaveValue(2)
      await user.clear(perSource)
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(fetchMock.mock.calls.filter(([r]) => r.method === "PATCH")).toHaveLength(1))
      const [patch] = fetchMock.mock.calls.find(([r]) => r.method === "PATCH")!
      const body = await patch.clone().json()
      expect(body).toMatchObject({ max_per_source: null, add_context_type_ids: [] })
      expect(body).not.toHaveProperty("max_per_target")
      expect(body).not.toHaveProperty("cardinality_scope")
      expect(body).not.toHaveProperty("duplicate_policy")
    })

    it("edit mode disables tightening choices and explains locked context types", async () => {
      const user = userEvent.setup()
      const ruled: RelationshipType = {
        ...leads,
        context_types: [{ id: PROJECT, key: "project", label: "Project" }],
        cardinality_scope: "per_active_period",
        duplicate_policy: "flag_overlapping",
      }
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([ruled])))
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin", [ruled]) })
      await user.click(await screen.findByRole("button", { name: /edit leads/i }))
      const dialog = await screen.findByRole("dialog")

      const contextGroup = within(dialog).getByRole("group", { name: /context types/i })
      expect(contextGroup).toHaveAccessibleDescription(/existing context types are locked/i)

      const scope = within(dialog).getByRole("combobox", { name: "Scope" })
      expect(scope).toHaveAccessibleDescription(/can be loosened, not tightened/i)
      await user.click(scope)
      expect(screen.getByRole("option", { name: "Overall (default)" })).toHaveAttribute("aria-disabled", "true")
      expect(screen.getByRole("option", { name: "Per active period" })).not.toHaveAttribute("aria-disabled")
      expect(screen.getByRole("option", { name: "Per context node" })).not.toHaveAttribute("aria-disabled")
      await user.keyboard("{Escape}")

      const duplicates = within(dialog).getByRole("combobox", { name: "Duplicates" })
      expect(duplicates).toHaveAccessibleDescription(/Flag saves it and marks it as a possible duplicate; Reject refuses to save it/)
      await user.click(duplicates)
      expect(screen.getByRole("option", { name: "Reject overlapping" })).toHaveAttribute("aria-disabled", "true")
      expect(screen.getByRole("option", { name: "Allow" })).not.toHaveAttribute("aria-disabled")
    })

    it("create mode offers every scope and duplicate choice", async () => {
      const user = userEvent.setup()
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([leads])))
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      const dialog = await openCreate(user)
      const scope = within(dialog).getByRole("combobox", { name: "Scope" })
      expect(scope).not.toHaveAccessibleDescription(/not tightened/i)
      await user.click(scope)
      for (const name of ["Overall (default)", "Per active period", "Per context node"])
        expect(screen.getByRole("option", { name })).not.toHaveAttribute("aria-disabled")
    })

    it("tightening_requires_migration maps to the field", async () => {
      const user = userEvent.setup()
      setCsrfToken("csrf-synthetic-token")
      vi.stubGlobal(
        "fetch",
        vi.fn(async (request: Request) =>
          request.method === "PATCH"
            ? jsonResponse(
                {
                  type: "validation_failed",
                  title: "Validation failed",
                  status: 422,
                  code: "tightening_requires_migration",
                  errors: [{ loc: ["body", "max_per_target"], code: "tightening_requires_migration", msg: "Narrowing this rule needs a migration, which is not available yet." }],
                },
                422,
              )
            : jsonResponse([leads]),
        ),
      )
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("admin") })
      await user.click(await screen.findByRole("button", { name: /edit leads/i }))
      const dialog = await screen.findByRole("dialog")
      const perTarget = within(dialog).getByRole("spinbutton", { name: "At most per target" })
      await user.type(perTarget, "3")
      await user.click(within(dialog).getByRole("button", { name: /save changes/i }))
      await waitFor(() => expect(perTarget).toHaveAccessibleDescription(/Narrowing this rule needs a migration \(not available yet\)\./))
      expect(perTarget).toHaveAttribute("aria-invalid", "true")
      expect(within(dialog).getByText(/check the highlighted fields/i)).toBeInTheDocument()
    })

    it("viewer sees the rules of a relationship type read-only", async () => {
      const ruled: RelationshipType = {
        ...leads,
        context_types: [{ id: PROJECT, key: "project", label: "Project" }],
        max_per_source: 1,
        cardinality_scope: "per_context_node",
        duplicate_policy: "reject_overlapping",
      }
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse([ruled])))
      await renderWithProviders(<RelationshipTypesPage workspaceId={WS} />, { queryClient: seeded("viewer", [ruled]) })
      const rules = await screen.findByTestId(`relationship-rules-${ruled.id}`)
      expect(rules).toHaveTextContent("Context: Project")
      expect(rules).toHaveTextContent("At most 1 per source")
      expect(rules).toHaveTextContent("Per context node")
      expect(rules).toHaveTextContent("Reject overlapping")
    })
  })
})
