import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { PropertyDef } from "@/api/types"
import { ClientEntryForm } from "@/features/client/ClientEntryForm"
import type { Draft } from "@/features/entities/draft"
import { PropertyField } from "@/features/entities/PropertyField"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

const WS = "88888888-8888-4888-8888-888888888881"
const LABEL = "Rewrite with Octopilot: factual and concise"

/** AI status says a provider is on; the rewrite endpoint echoes the kind and text it was sent. */
function serve() {
  setCsrfToken("csrf-synthetic-token")
  const sent: unknown[] = []
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    if (request.url.endsWith("/ai/status")) return jsonResponse({ provider: "fake" })
    if (request.url.endsWith("/ai/rewrite")) {
      const body = (await request.clone().json()) as { kind: string; text: string }
      sent.push(body)
      return jsonResponse({ text: `Rewritten (${body.kind}): ${body.text}` })
    }
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  }))
  return sent
}

const PROFILE: PropertyDef = {
  id: "77777777-7777-4777-8777-000000000009", key: "profile", label: "Profile", description: null,
  datatype: "long_text", required_for_complete: false, is_personal_data: false, default_value: null,
  is_temporal: false, options: [], constraints: {}, display_order: 1, version: 1,
}

function LongText() {
  const [draft, setDraft] = useState<Draft>({ state: "value", value: "so basically leads the data team" })
  return <PropertyField workspaceId={WS} def={PROFILE} draft={draft} onChange={setDraft} showError={false} />
}

describe("Rewrite with Octopilot on long texts", () => {
  it("rewrites any long-text property in place", async () => {
    const sent = serve()
    await renderWithProviders(<LongText />, { queryClient: createTestQueryClient() })
    await userEvent.click(await screen.findByRole("button", { name: LABEL }))
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Profile" })).toHaveValue("Rewritten (text): so basically leads the data team"))
    expect(sent).toEqual([{ kind: "text", text: "so basically leads the data team" }])
  })

  it("rewrites a Client entry's text, and only in an existing workspace", async () => {
    const sent = serve()
    const { unmount } = await renderWithProviders(
      <ClientEntryForm submitLabel="Add entry" onSubmit={() => {}} initial={{ title: "Engagement", body: "so the goal is X", claim_type: "observation" }} />,
      { queryClient: createTestQueryClient() })
    expect(screen.queryByRole("button", { name: LABEL })).not.toBeInTheDocument()
    unmount()
    await renderWithProviders(
      <ClientEntryForm workspaceId={WS} submitLabel="Add entry" onSubmit={() => {}} initial={{ title: "Engagement", body: "so the goal is X", claim_type: "observation" }} />,
      { queryClient: createTestQueryClient() })
    await userEvent.click(await screen.findByRole("button", { name: LABEL }))
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Text" })).toHaveValue("Rewritten (client): so the goal is X"))
    expect(sent).toEqual([{ kind: "client", text: "so the goal is X", record_name: "Engagement" }])
  })
})

describe("Text list fields", () => {
  const RESPONSIBILITIES: PropertyDef = { ...PROFILE, id: "77777777-7777-4777-8777-00000000000a", key: "responsibilities", label: "Responsibilities", datatype: "text_list" }

  function ListField({ seen }: { seen: Draft[] }) {
    const [draft, setDraft] = useState<Draft>({ state: "value", value: ["Owns the data platform"] })
    return <PropertyField def={RESPONSIBILITIES} draft={draft} onChange={(next) => { seen.push(next); setDraft(next) }} showError={false} />
  }

  it("edits one item per line and drops blank lines from the value", async () => {
    const seen: Draft[] = []
    await renderWithProviders(<ListField seen={seen} />, { queryClient: createTestQueryClient() })
    const box = screen.getByRole("textbox", { name: "Responsibilities" })
    expect(box).toHaveValue("Owns the data platform")
    await userEvent.type(box, "{Enter}{Enter}Runs the steering committee")
    expect(box).toHaveValue("Owns the data platform\n\nRuns the steering committee")
    expect(seen.at(-1)).toEqual({ state: "value", value: ["Owns the data platform", "Runs the steering committee"] })
    await userEvent.clear(box)
    expect(seen.at(-1)).toBeNull()
  })
})

