import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { AiPanel } from "./AiPanel"

const WS = "33333333-3333-4333-8333-333333333333"
const ME = "11111111-1111-4111-8111-111111111111"
const NODE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const REL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const CHANGE_SET = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

const answer = {
  kind: "answer",
  answer: {
    scope: { workspace_id: WS, workspace_name: "Synthetic", focus_node_id: null, focus_name: null },
    summary: "[Demo PM](cite:0) leads Education Ontology.",
    findings: [{
      statement: "Demo PM leads Education Ontology",
      citations: [{
        id: REL, kind: "relationship", label: "Demo PM leads Education Ontology", focus_node_id: NODE,
        claim_type: "fact", verification: "unverified",
      }],
    }],
    truncated: false,
    connection: null,
  },
}

function setup({ provider = "anthropic", chat = () => jsonResponse(answer) }: {
  provider?: "fake" | "anthropic" | "disabled"
  chat?: (body: Record<string, unknown>) => Response
} = {}) {
  setCsrfToken("csrf-synthetic-token")
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const { pathname } = new URL(request.url)
    if (pathname === `/api/v1/workspaces/${WS}`) return jsonResponse({ id: WS, name: "Synthetic", role: "editor" })
    if (pathname === "/api/v1/me") return jsonResponse({ id: ME })
    if (pathname.endsWith("/ai/status")) return jsonResponse({ provider })
    if (pathname.endsWith("/ai/chat/history")) return jsonResponse({ generation: 1, turns: [] })
    if (pathname.endsWith("/ai/chat")) {
      const body = await request.json()
      bodies.push(body)
      return chat(body)
    }
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  }))
  const onAnswerEvidence = vi.fn()
  return {
    bodies,
    onAnswerEvidence,
    mount: () => renderWithProviders(
      <AiPanel workspaceId={WS} open onClose={() => {}} onAnswerEvidence={onAnswerEvidence} />,
      { queryClient: createTestQueryClient(), initialPath: `/w/${WS}/graph` },
    ),
  }
}

async function ask(text: string) {
  await userEvent.type(await screen.findByRole("textbox", { name: "Message" }), text)
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled())
  await userEvent.click(screen.getByRole("button", { name: "Send" }))
}

afterEach(() => vi.unstubAllGlobals())

describe("AiPanel (single Claude agent)", () => {
  it("shows a not-configured notice, examples, and no opt-in controls", async () => {
    await setup({ provider: "fake" }).mount()
    expect(await screen.findByText(/Claude is not configured/)).toBeInTheDocument()
    // Examples come from the workspace's own records; with none loaded, generic starters.
    expect(await screen.findByRole("button", { name: "What is in this workspace so far?" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Jane Doe/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument()
    // Follow answers on graph is an icon toggle under the message box, on by default.
    expect(screen.getByRole("button", { name: "Follow answers on graph" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.queryByText(/local fake provider|since my last login|project/i)).not.toBeInTheDocument()
  })

  it("shows the model picker (Auto by default) and sends only the reduced request fields", async () => {
    const { mount, bodies, onAnswerEvidence } = setup()
    await mount()
    expect(await screen.findByRole("button", { name: "Model: Auto" })).toBeInTheDocument()
    await ask("Who leads Education Ontology?")
    const reply = await screen.findByRole("region", { name: "Claude's answer" })
    // The source is a link on the words it supports, inside the sentence itself.
    const link = within(reply).getByRole("link", { name: "Demo PM" })
    expect(link).toHaveAttribute("href", expect.stringContaining(`citation=${REL}`))
    expect(link.closest("p")).toHaveTextContent("Demo PM leads Education Ontology.")
    expect(within(reply).queryByRole("list", { name: "Sources" })).not.toBeInTheDocument()
    expect(Object.keys(bodies[0]).sort()).toEqual(["history_generation", "model", "request", "request_id"])
    expect(bodies[0].model).toBe("auto")
    expect(bodies[0].history_generation).toBe(1)
    expect(onAnswerEvidence).toHaveBeenCalledWith(expect.objectContaining({ citations: [{ kind: "relationship", id: REL }] }))
  })

  it("sends the model picked in the dropdown, with each model explained", async () => {
    const { mount, bodies } = setup()
    await mount()
    await userEvent.click(await screen.findByRole("button", { name: "Model: Auto" }))
    const opus = await screen.findByRole("menuitemradio", { name: /Opus 5\.5/ })
    expect(opus).toHaveTextContent("Most capable, for complex questions")
    expect(screen.queryByRole("menuitemradio", { name: /Fable/ })).not.toBeInTheDocument()
    await userEvent.click(opus)
    expect(screen.getByRole("button", { name: "Model: Opus 5.5" })).toBeInTheDocument()
    await ask("Who leads Education Ontology?")
    await screen.findByRole("region", { name: "Claude's answer" })
    expect(bodies[0].model).toBe("opus")
  })

  it("falls back to a Sources list when an answer has findings but no inline links", async () => {
    const { mount } = setup({
      chat: () => jsonResponse({ ...answer, answer: { ...answer.answer, summary: "Demo PM leads it." } }),
    })
    await mount()
    await ask("Who leads it?")
    const reply = await screen.findByRole("region", { name: "Claude's answer" })
    expect(within(within(reply).getByRole("list", { name: "Sources" })).getByRole("link")).toBeInTheDocument()
  })

  it("renders plain messages and reuses the request id when retrying after an error", async () => {
    let attempts = 0
    const { mount, bodies } = setup({
      chat: () => (++attempts === 1
        ? jsonResponse({ type: "internal", title: "Server error", status: 500, detail: "Claude is unavailable." }, 500)
        : jsonResponse({ kind: "message", message: "Hello from Claude." })),
    })
    await mount()
    await ask("Hi")
    expect(await screen.findByRole("alert")).toHaveTextContent(/unavailable/)
    await userEvent.click(screen.getByRole("button", { name: "Send" }))
    expect(await screen.findByText("Hello from Claude.")).toBeInTheDocument()
    expect(bodies).toHaveLength(2)
    expect(bodies[1].request_id).toBe(bodies[0].request_id)
  })

  it("shows a draft's message above the Change Set review", async () => {
    const { mount } = setup({
      chat: () => jsonResponse({
        kind: "draft",
        message: "I prepared this change for you.",
        draft: { change_set_id: CHANGE_SET, fingerprint: "f".repeat(64), title: "Add Jane Doe" },
      }),
    })
    await mount()
    await ask("Add Jane Doe as a Person")
    const draft = await screen.findByRole("region", { name: "Draft result" })
    expect(within(draft).getByText("I prepared this change for you.")).toBeInTheDocument()
    expect(within(draft).getByRole("heading", { name: "Add Jane Doe" })).toBeInTheDocument()
  })
})
