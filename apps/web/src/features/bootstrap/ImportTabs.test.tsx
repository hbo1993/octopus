import { screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StrictMode } from "react"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { ImportPage } from "./ImportPage"

// The preview draws with Cytoscape; the table under it is what these tests read.
const cy = vi.hoisted(() => ({ destroy: vi.fn() }))
vi.mock("cytoscape", () => ({ default: vi.fn(() => cy) }))

const WS = "66666666-6666-4666-8666-666666666666"
const RUN = "77777777-7777-4777-8777-777777777777"

function run(phase: "schema_review" | "staging") {
  const staging = phase === "staging"
  return {
    id: RUN, filename: "who.pdf", file_format: "pdf", method: "claude", instructions: "Model people as Person.",
    phase, sections: 2, cursor: 2, version: 3, created_at: "2026-12-17T09:00:00Z", updated_at: "2026-12-17T09:00:00Z",
    proposal: {
      node_types: [{
        ref: "person", label: "Person", include: true, existing_key: staging ? "person" : null, has_power_interest: true,
        is_event: false, is_milestone: false, has_notes: true, subtitle_ref: "job_title", icon: "user", mentions: 3, evidence: [],
        properties: [{ ref: "job_title", label: "Job title", datatype: "short_text", include: true, options: [], examples: [] }],
      }],
      relationship_types: [{
        ref: "reports_to", label: "Reports to", forward_label: "reports to", inverse_label: "leads", include: true,
        source_refs: ["person"], target_refs: ["person"], evidence: [], mentions: 1,
      }],
      groups: [{ ref: "unit8", name: "Unit8", include: true, evidence: [], mentions: 2 }],
      notes: [],
    },
    proposal_fingerprint: "f", schema_changes: staging ? 0 : 3, problems: [], questions: [], batches: [], review: [],
    progress: staging ? {
      records: 2, existing: 0, to_create: 2, waiting_for_answers: 0, values_to_fill: 0, links: 1, links_ready: 1,
      links_waiting: 0, links_existing: 0, links_unresolved: 0, values_not_converted: 0, skipped: 0,
    } : null,
    records: staging ? [
      { key: "a", name: "Alice Martin", type_label: "Person", status: "new", aliases: [], values: 1, conflicts: [], node_id: null },
      { key: "b", name: "Bob Lee", type_label: "Person", status: "new", aliases: [], values: 1, conflicts: [], node_id: null },
    ] : [],
    links: staging ? [{ source_key: "b", target_key: "a", label: "reports to" }] : [],
    client_entries: staging ? [{
      title: "Project goals", text: "Move reporting to one platform by June.", claim_type: "fact",
      quote: "The goal is one reporting platform by June.",
    }] : [],
  }
}

async function open(phase: "schema_review" | "staging") {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path === `/api/v1/workspaces/${WS}`) {
      return jsonResponse({ id: WS, name: "Engagement", role: "admin", version: 1, team_group: "Unit8" })
    }
    if (path.endsWith("/ai/status")) return jsonResponse({ provider: "anthropic" })
    if (path.endsWith(`/bootstrap/${RUN}`)) return jsonResponse(run(phase))
    if (path.endsWith("/bootstrap")) return jsonResponse([run(phase)])
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  await renderWithProviders(<ImportPage workspaceId={WS} />, {
    queryClient: createTestQueryClient(), initialPath: `/w/${WS}/import`,
  })
  await userEvent.click(await screen.findByRole("button", { name: "Open" }))
  return fetchMock
}

describe("Import results in three tabs", () => {
  it("opens on the schema while it needs review; Client and Entities say what comes next", async () => {
    await open("schema_review")
    const tabs = await screen.findByRole("tablist", { name: "Import results" })
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Client", "Schema", "Entities"])
    expect(screen.getByRole("tab", { name: "Schema" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("heading", { name: "Review the proposed schema" })).toBeInTheDocument()
    // Octopus AI's icon pick for a new type, which the administrator can change.
    expect(screen.getByLabelText("Icon: User")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("tab", { name: "Client" }))
    expect(screen.getByRole("tabpanel")).toHaveTextContent(/Apply the schema in the Schema tab first\..*appears here once the schema is applied/)
    await userEvent.keyboard("{ArrowRight}{ArrowRight}")
    expect(screen.getByRole("tab", { name: "Entities" })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("tabpanel")).toHaveTextContent(/appear here as a graph/)
    expect(screen.getByText("Instructions Claude followed")).toBeInTheDocument()
  })

  it("shows the entities as a graph with a table, the client entries, and the applied schema", async () => {
    const fetchMock = await open("staging")
    expect(await screen.findByRole("tab", { name: /Entities/ })).toHaveAttribute("aria-selected", "true")
    expect(screen.getByRole("img", { name: /Preview of 2 records and 1 links/ })).toBeInTheDocument()
    expect(screen.getByRole("cell", { name: "Bob Lee" })).toBeInTheDocument()

    await userEvent.click(screen.getByRole("tab", { name: /Client/ }))
    const panel = screen.getByRole("tabpanel")
    expect(within(panel).getByRole("heading", { name: "Project goals" })).toBeInTheDocument()
    expect(within(panel).getByText("Fact")).toBeInTheDocument()
    expect(within(panel).getByText("The goal is one reporting platform by June.")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("tab", { name: "Schema" }))
    expect(screen.getByText("Shows Job title under the name")).toBeInTheDocument()
    expect(screen.getByRole("tabpanel").querySelector('[data-icon="user"]')).not.toBeNull()
    expect(screen.getByText("Notes")).toBeInTheDocument()
    // Switching tabs reads the run already loaded: nothing is written.
    const writes = fetchMock.mock.calls.filter(([request]) => (request as Request).method !== "GET")
    expect(writes).toEqual([])
  })
})

describe("Reading the file section by section", () => {
  it("sends each step once, even when React runs the effect twice", async () => {
    setCsrfToken("csrf-synthetic-token")
    const scanning = { ...run("schema_review"), phase: "scanning", cursor: 0, version: 1, proposal: { node_types: [], relationship_types: [], groups: [], notes: [] } }
    let advances = 0
    const fetchMock = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname
      if (path === `/api/v1/workspaces/${WS}`) {
        return jsonResponse({ id: WS, name: "Engagement", role: "admin", version: 1, team_group: "Unit8" })
      }
      if (path.endsWith("/ai/status")) return jsonResponse({ provider: "anthropic" })
      if (path.endsWith("/advance")) {
        advances += 1
        // Never answers, so only the requests sent on mount are counted.
        return new Promise<Response>(() => {})
      }
      if (path.endsWith(`/bootstrap/${RUN}`)) return jsonResponse(scanning)
      if (path.endsWith("/bootstrap")) return jsonResponse([scanning])
      return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
    })
    vi.stubGlobal("fetch", fetchMock)
    await renderWithProviders(<StrictMode><ImportPage workspaceId={WS} /></StrictMode>, {
      queryClient: createTestQueryClient(), initialPath: `/w/${WS}/import`,
    })
    await userEvent.click(await screen.findByRole("button", { name: "Open" }))
    expect(await screen.findByRole("heading", { name: "Octopus AI is designing your graph" })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("Section 1 of 2")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(advances).toBe(1)
  })
})

describe("When Claude cannot read a section", () => {
  it("says why and offers to try again, instead of a generic error", async () => {
    setCsrfToken("csrf-synthetic-token")
    const reading = { ...run("schema_review"), phase: "extracting", cursor: 1, version: 7 }
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname
      if (path === `/api/v1/workspaces/${WS}`) {
        return jsonResponse({ id: WS, name: "Engagement", role: "admin", version: 1, team_group: "Unit8" })
      }
      if (path.endsWith("/ai/status")) return jsonResponse({ provider: "anthropic" })
      if (path.endsWith("/advance")) {
        return jsonResponse({ type: "ai_unavailable", title: "Octopus AI is unavailable", status: 503,
          detail: "This section took too long. Try again." }, 503)
      }
      if (path.endsWith(`/bootstrap/${RUN}`)) return jsonResponse(reading)
      if (path.endsWith("/bootstrap")) return jsonResponse([reading])
      return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
    }))
    await renderWithProviders(<ImportPage workspaceId={WS} />, {
      queryClient: createTestQueryClient(), initialPath: `/w/${WS}/import`,
    })
    await userEvent.click(await screen.findByRole("button", { name: "Open" }))
    expect(await screen.findByRole("alert")).toHaveTextContent("This section took too long. Try again.")
    expect(screen.queryByText(/Something went wrong on our side/)).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument()
  })
})
