import { fireEvent, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { ImportPage } from "./ImportPage"

const WS = "55555555-5555-4555-8555-555555555555"

function serve(statusDelay = 0) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith("/ai/status") && statusDelay) await new Promise((resolve) => setTimeout(resolve, statusDelay))
    if (path === `/api/v1/workspaces/${WS}`) {
      return jsonResponse({ id: WS, name: "New engagement", role: "admin", version: 1, team_group: "Unit8" })
    }
    if (path.endsWith("/ai/status")) return jsonResponse({ provider: "anthropic" })
    if (path.endsWith("/bootstrap")) return jsonResponse([])
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

async function renderPage() {
  await renderWithProviders(<ImportPage workspaceId={WS} />, {
    queryClient: createTestQueryClient(), initialPath: `/w/${WS}/import`,
  })
  return screen.findByRole("button", { name: /Choose a file/ })
}

describe("ImportPage file choice", () => {
  it("opens the file picker from the button and names the chosen file", async () => {
    serve()
    const choose = await renderPage()
    const input = screen.getByLabelText(/File \(\.xlsx/) as HTMLInputElement
    const open = vi.spyOn(input, "click")
    await userEvent.click(choose)
    expect(open).toHaveBeenCalledTimes(1)
    await userEvent.upload(input, new File(["# Brief"], "brief.md", { type: "text/markdown" }))
    expect(screen.getByText("brief.md")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Build graph/ })).toBeEnabled()
  })

  it("accepts a file dropped on the area", async () => {
    serve()
    await renderPage()
    const area = screen.getByText("or drop it here").parentElement!
    const dropped = new File(["# Brief"], "dropped.md", { type: "text/markdown" })
    fireEvent.drop(area, { dataTransfer: { files: [dropped] } })
    expect(await screen.findByText("dropped.md")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Build graph/ })).toBeEnabled()
  })
})

describe("ImportPage instructions for Claude", () => {
  it("starts with the default instructions, lets the user edit them and sends them with the file", async () => {
    const fetchMock = serve()
    await renderPage()
    const box = await screen.findByLabelText("Instructions for Claude (optional)")
    const value = () => (box as HTMLTextAreaElement).value
    expect(value()).toMatch(/^How to model this client\n\nBuilt-in types/)
    expect(value()).toContain('the built-in "Person" type')
    expect(screen.queryByRole("button", { name: "Restore default instructions" })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Clear" }))
    expect(box).toHaveValue("")
    await userEvent.click(screen.getByRole("button", { name: "Restore default instructions" }))
    expect(value()).toMatch(/^How to model this client/)
    await userEvent.type(box, "\nAlso: keep it short.")
    await userEvent.upload(screen.getByLabelText(/File \(\.xlsx/), new File(["# Brief"], "brief.md", { type: "text/markdown" }))
    await userEvent.click(screen.getByRole("button", { name: /Build graph/ }))
    // The page reads the file before sending it, so the request can arrive after the click.
    const findStart = () =>
      fetchMock.mock.calls
        .map(([request]) => request as Request)
        .find((request) => request.method === "POST" && new URL(request.url).pathname.endsWith("/bootstrap"))
    await waitFor(() => expect(findStart()).toBeDefined())
    const started = findStart()
    const body = (await started!.clone().json()) as { use_claude: boolean; instructions: string }
    expect(body.use_claude).toBe(true)
    expect(body.instructions).toMatch(/^How to model this client[\s\S]*Also: keep it short\.$/)
  })

  it("ticks Claude and shows the default instructions even when Claude's status arrives after the page", async () => {
    serve(150)
    await renderPage()
    const box = await screen.findByLabelText("Instructions for Claude (optional)")
    expect(screen.getByLabelText(/Send this file to Claude/)).toBeChecked()
    expect((box as HTMLTextAreaElement).value).toMatch(/^How to model this client/)
  })

  it("hides the instructions when the file is not sent to Claude", async () => {
    serve()
    await renderPage()
    await screen.findByLabelText("Instructions for Claude (optional)")
    await userEvent.click(screen.getByLabelText(/Send this file to Claude/))
    expect(screen.queryByLabelText("Instructions for Claude (optional)")).not.toBeInTheDocument()
  })
})
