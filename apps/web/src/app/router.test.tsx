import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router"
import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { createTestQueryClient, jsonResponse } from "@/test/utils"

import { routeTree } from "./router"

const WS = "33333333-3333-4333-8333-333333333333"
const workspace = { id: WS, name: "Synthetic", data_flag: "synthetic", role: "editor", version: 1, team_group: "Unit8" }

describe("workspace routes", () => {
  it("an unknown page inside a workspace keeps the workspace menu", async () => {
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname
      if (path === "/api/v1/me") return jsonResponse({ id: "u1", display_name: "Demo Admin", email: "a@synthetic.test", csrf_token: "t" })
      if (path === "/api/v1/workspaces") return jsonResponse([workspace])
      if (path === `/api/v1/workspaces/${WS}`) return jsonResponse(workspace)
      return jsonResponse([])
    }))
    const queryClient = createTestQueryClient()
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: [`/w/${WS}/no-such-tab`] }),
    })
    await router.load()
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(await screen.findByText("Not found")).toBeInTheDocument()
    // The first-visit "Who are you" dialog may sit on top; the menu is still rendered behind it.
    const nav = await screen.findByRole("navigation", { name: "Workspace", hidden: true })
    expect(nav).toHaveTextContent("Milestones")
  })
})
