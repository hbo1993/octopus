import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import type { NodeRelationship } from "./api"
import { DeleteRelationshipDialog } from "./DeleteRelationshipDialog"
import { EndRelationshipDialog } from "./EndRelationshipDialog"
import { todayIso } from "./validity"
import { CLAIM } from "@/test/claims"

const WS = "33333333-3333-4333-8333-333333333333"
const PM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

const row: NodeRelationship = {
  id: "e1",
  version: 3,
  lifecycle: "active",
  ended: false,
  validity: { from: { status: "unknown" }, to: { status: "open" } },
  context: null,
  possible_duplicate_ids: [],
  claim: CLAIM,
  direction: "outgoing",
  label: "leads",
  relationship_type: { id: "77777777-7777-4777-8777-777777777773", key: "leads" },
  other: { id: PROJECT, display_name: "Education Ontology", type: { id: "t", key: "project", label: "Project" } },
}

function serve() {
  setCsrfToken("csrf-synthetic-token")
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse({ id: "e1" })),
  )
}

afterEach(() => vi.restoreAllMocks())

/**
 * The page that passes onEnded/onDeleted announces the outcome in its own live region, so the dialog must not also
 * raise a toast (one announcement channel). Without the callback (entity page) the toast stays.
 */
describe("End and Delete dialogs: one announcement channel", () => {
  it.each([true, false])("End with onEnded=%s", async (withCallback) => {
    serve()
    const success = vi.spyOn(toast, "success")
    const onEnded = vi.fn()
    const onClose = vi.fn()
    renderWithProviders(
      <EndRelationshipDialog workspaceId={WS} relationship={row} subjectName="Demo PM" onClose={onClose} {...(withCallback ? { onEnded } : {})} />,
      { queryClient: createTestQueryClient() },
    )
    const dialog = await screen.findByRole("dialog", { name: "End relationship" })
    await userEvent.click(within(dialog).getByRole("button", { name: "End relationship" }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    if (withCallback) {
      expect(onEnded).toHaveBeenCalledWith({ date: todayIso(), precision: "day" })
      expect(success).not.toHaveBeenCalled()
    } else {
      expect(success).toHaveBeenCalledWith("Relationship ended")
    }
  })

  it.each([true, false])("Delete with onDeleted=%s", async (withCallback) => {
    serve()
    const success = vi.spyOn(toast, "success")
    const onDeleted = vi.fn()
    const onClose = vi.fn()
    renderWithProviders(
      <DeleteRelationshipDialog
        workspaceId={WS}
        relationship={row}
        subject={{ id: PM, display_name: "Demo PM" }}
        onClose={onClose}
        {...(withCallback ? { onDeleted } : {})}
      />,
      { queryClient: createTestQueryClient() },
    )
    const dialog = await screen.findByRole("alertdialog", { name: "Delete relationship (entered in error)" })
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    if (withCallback) {
      expect(onDeleted).toHaveBeenCalled()
      expect(success).not.toHaveBeenCalled()
    } else {
      expect(success).toHaveBeenCalledWith("Relationship deleted")
    }
  })

  it("Delete states the evidence deleted with the relationship", async () => {
    serve()
    const { unmount } = await renderWithProviders(
      <DeleteRelationshipDialog
        workspaceId={WS}
        relationship={{ ...row, claim: { ...CLAIM, evidence_count: 1 } }}
        subject={{ id: PM, display_name: "Demo PM" }}
        onClose={vi.fn()}
      />,
      { queryClient: createTestQueryClient() },
    )
    const dialog = await screen.findByRole("alertdialog", { name: "Delete relationship (entered in error)" })
    expect(within(dialog).getByText("Its 1 evidence item is deleted too.")).toBeInTheDocument()
    unmount()
    await renderWithProviders(
      <DeleteRelationshipDialog workspaceId={WS} relationship={row} subject={{ id: PM, display_name: "Demo PM" }} onClose={vi.fn()} />,
      { queryClient: createTestQueryClient() },
    )
    const again = await screen.findByRole("alertdialog", { name: "Delete relationship (entered in error)" })
    expect(within(again).queryByText(/evidence/)).not.toBeInTheDocument()
  })
})
