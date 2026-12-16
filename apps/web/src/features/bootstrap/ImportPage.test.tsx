import { fireEvent, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { ImportPage } from "./ImportPage"

const WS = "55555555-5555-4555-8555-555555555555"

function serve() {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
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
    expect(screen.getByRole("button", { name: /Analyze file/ })).toBeEnabled()
  })

  it("accepts a file dropped on the area", async () => {
    serve()
    await renderPage()
    const area = screen.getByText("or drop it here").parentElement!
    const dropped = new File(["# Brief"], "dropped.md", { type: "text/markdown" })
    fireEvent.drop(area, { dataTransfer: { files: [dropped] } })
    expect(await screen.findByText("dropped.md")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Analyze file/ })).toBeEnabled()
  })
})
