import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Claim, ClaimRef } from "@/api/types"
import { claim as makeClaim } from "@/test/claims"
import { jsonResponse, renderWithProviders } from "@/test/utils"

import { ClaimDetail } from "./ClaimDetail"

const WS = "33333333-3333-4333-8333-333333333333"
const VALUE_ID = "55555555-5555-4555-8555-555555555555"
const REF: ClaimRef = { kind: "property_value", id: VALUE_ID }

function serve(respond: (request: Request) => Response = () => jsonResponse({ claim: makeClaim(), owner_version: 5 })) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn<(request: Request) => Promise<Response>>(async (request) => respond(request))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

async function renderDetail({ claim = makeClaim(), canEdit = true }: { claim?: Claim; canEdit?: boolean } = {}) {
  return renderWithProviders(<ClaimDetail workspaceId={WS} claimRef={REF} claim={claim} ownerVersion={4} label="Title" canEdit={canEdit} />)
}

async function sent(fetchMock: ReturnType<typeof serve>, index = 0) {
  const request = fetchMock.mock.calls[index][0]
  const body = request.method === "PATCH" ? ((await request.clone().json()) as unknown) : null
  return { method: request.method, path: new URL(request.url).pathname, ifMatch: request.headers.get("If-Match"), body }
}

describe("ClaimDetail", () => {
  it("shows every dimension, provenance and Never for an unconfirmed claim", async () => {
    serve()
    await renderDetail({ claim: makeClaim({ claim_type: "proposal", verification: "verified", distribution: "internal_only", asserted_by_name: "Synthetic Editor", recorded_at: "2026-03-04T10:00:00Z" }) })
    const region = screen.getByRole("region", { name: "Claim details for Title" })
    const field = (label: string) => within(region).getByText(label, { selector: "dt" }).nextElementSibling
    expect(field("Claim type")).toHaveTextContent("Proposal")
    expect(field("Origin")).toHaveTextContent("Manual")
    expect(field("Verification")).toHaveTextContent("Verified")
    expect(field("Lifecycle")).toHaveTextContent("Active")
    expect(field("Distribution")).toHaveTextContent("Internal only")
    expect(region).toHaveTextContent(/Recorded by Synthetic Editor on .*2026/)
    expect(region).toHaveTextContent("Last confirmed: Never")
  })

  it("Verify sends the verification with the owner's version", async () => {
    const fetchMock = serve()
    await renderDetail()
    await userEvent.click(screen.getByRole("button", { name: "Verify" }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(await sent(fetchMock)).toEqual({
      method: "PATCH",
      path: `/api/v1/workspaces/${WS}/claims/property_value/${VALUE_ID}`,
      ifMatch: '"4"',
      body: { verification: "verified" },
    })
  })

  it("Dispute needs a reason before it can be saved", async () => {
    const fetchMock = serve()
    await renderDetail()
    await userEvent.click(screen.getByRole("button", { name: "Dispute…" }))
    const dialog = await screen.findByRole("dialog", { name: "Dispute this claim" })
    const save = within(dialog).getByRole("button", { name: "Save" })
    expect(save).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText("Reason"), "Org chart of Dec 2026 says otherwise")
    expect(save).toBeEnabled()
    await userEvent.click(save)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect((await sent(fetchMock)).body).toEqual({ verification: "disputed", note: "Org chart of Dec 2026 says otherwise" })
  })

  it("Change claim type offers no Assessment", async () => {
    const fetchMock = serve()
    await renderDetail()
    await userEvent.click(screen.getByRole("button", { name: "Change claim type…" }))
    const dialog = await screen.findByRole("dialog", { name: "Change claim type" })
    const options = within(dialog).getAllByRole("radio")
    expect(options.map((o) => o.getAttribute("value"))).toEqual(["fact", "observation", "assumption", "proposal"])
    for (const label of ["Fact", "Observation", "Assumption", "Proposal"]) expect(within(dialog).getByLabelText(new RegExp(`^${label}`))).toBeInTheDocument()
    expect(within(dialog).getByText(/Established and documented/)).toBeInTheDocument()
    expect(within(dialog).getByText("Assessments are recorded separately and are not available here.")).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/Assessment/)).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByLabelText(/^Proposal/))
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect((await sent(fetchMock)).body).toEqual({ claim_type: "proposal" })
  })

  it("Reconfirm posts to the reconfirm route", async () => {
    const fetchMock = serve()
    await renderDetail()
    await userEvent.click(screen.getByRole("button", { name: "Reconfirm" }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(await sent(fetchMock)).toEqual({
      method: "POST",
      path: `/api/v1/workspaces/${WS}/claims/property_value/${VALUE_ID}/reconfirm`,
      ifMatch: '"4"',
      body: null,
    })
  })

  it("offers Verify and hides Reconfirm for a disputed claim", async () => {
    serve()
    await renderDetail({ claim: makeClaim({ verification: "disputed" }) })
    expect(screen.getByRole("button", { name: "Verify" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "Reconfirm" })).not.toBeInTheDocument()
  })

  it("shows every field to a viewer with no actions", async () => {
    serve()
    await renderDetail({ canEdit: false, claim: makeClaim({ last_confirmed_at: "2026-04-01T09:00:00Z" }) })
    const region = screen.getByRole("region", { name: "Claim details for Title" })
    for (const label of ["Claim type", "Origin", "Verification", "Lifecycle", "Distribution"]) expect(within(region).getByText(label)).toBeInTheDocument()
    expect(region).not.toHaveTextContent("Never")
    expect(within(region).queryAllByRole("button")).toEqual([])
  })

  it("effective classification sentence", async () => {
    serve()
    await renderDetail({ claim: makeClaim({ distribution: "standard", effective_distribution: "internal_only", effective_reasons: ["evidence"] }) })
    const region = screen.getByRole("region", { name: "Claim details for Title" })
    const dt = within(region).getByText("Distribution", { selector: "dt" })
    expect(`${dt.textContent}: ${dt.nextElementSibling?.textContent}`).toBe("Distribution: Standard · Effective: Internal only (from evidence)")
  })

  it("shows only the record value when the effective classification is the same", async () => {
    serve()
    await renderDetail({ claim: makeClaim({ distribution: "internal_only" }) })
    const region = screen.getByRole("region", { name: "Claim details for Title" })
    expect(within(region).getByText("Distribution", { selector: "dt" }).nextElementSibling).toHaveTextContent(/^Internal only$/)
  })

  it("Mark Internal only sends the upgrade", async () => {
    const fetchMock = serve()
    await renderDetail()
    await userEvent.click(screen.getByRole("button", { name: "Mark Internal only" }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(await sent(fetchMock)).toEqual({
      method: "PATCH",
      path: `/api/v1/workspaces/${WS}/claims/property_value/${VALUE_ID}`,
      ifMatch: '"4"',
      body: { distribution: "internal_only" },
    })
  })

  it("an Internal Only record offers no way back to Standard", async () => {
    serve()
    await renderDetail({ claim: makeClaim({ distribution: "internal_only" }) })
    const region = screen.getByRole("region", { name: "Claim details for Title" })
    expect(within(region).queryByRole("button", { name: "Mark Internal only" })).not.toBeInTheDocument()
    expect(within(region).getByText("Only an administrator can change this back to Standard.")).toBeInTheDocument()
  })

  it.each([
    [409, { type: "version_conflict", title: "Version conflict", status: 409 }, "This changed since you opened it. Reload to see the latest."],
    [
      422,
      { type: "validation_failed", title: "Validation failed", status: 422, code: "claim_not_current" },
      "This value was replaced. Reload to see the current value.",
    ],
  ])("explains a %i", async (status, problem, copy) => {
    serve(() => jsonResponse(problem, status))
    await renderDetail()
    await userEvent.click(screen.getByRole("button", { name: "Verify" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(copy)
  })
})
