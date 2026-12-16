import { screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { Workspace } from "@/api/types"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { GraphStart } from "./GraphStart"

const WS = "44444444-4444-4444-8444-444444444444"

function serve(role: Workspace["role"]) {
  setCsrfToken("csrf-synthetic-token")
  const fetchMock = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path === `/api/v1/workspaces/${WS}`) {
      return jsonResponse({ id: WS, name: "New engagement", role, version: 1, team_group: "Unit8" })
    }
    if (path.endsWith("/nodes")) return jsonResponse({ items: [], next_cursor: null })
    if (path.endsWith("/node-types") || path.endsWith("/relationship-types")) return jsonResponse([])
    return jsonResponse({ type: "not_found", title: "Not found", status: 404 }, 404)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("GraphStart", () => {
  it("asks an administrator of a new workspace how to start, with the document option first", async () => {
    const fetchMock = serve("admin")
    await renderWithProviders(<GraphStart workspaceId={WS} onStart={vi.fn()} />, {
      queryClient: createTestQueryClient(), initialPath: `/w/${WS}/graph`,
    })
    expect(await screen.findByRole("heading", { name: "How do you want to start?" })).toBeInTheDocument()
    const fromDocument = screen.getByRole("link", { name: "Start from a document" })
    expect(fromDocument).toHaveAttribute("href", `/w/${WS}/import`)
    expect(screen.getByRole("button", { name: "Load DGE demo" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Set up node types yourself" })).toBeInTheDocument()
    const order = [fromDocument, screen.getByRole("button", { name: "Load DGE demo" })]
    expect(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Asking writes nothing.
    expect(fetchMock.mock.calls.every(([request]) => (request as Request).method === "GET")).toBe(true)
  })

  it("does not offer setup to a viewer", async () => {
    serve("viewer")
    await renderWithProviders(<GraphStart workspaceId={WS} onStart={vi.fn()} />, {
      queryClient: createTestQueryClient(), initialPath: `/w/${WS}/graph`,
    })
    expect(await screen.findByRole("heading", { name: "No entities to explore" })).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Start from a document" })).not.toBeInTheDocument()
  })
})
