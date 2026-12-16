import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import { createTestQueryClient, jsonResponse, renderWithProviders } from "@/test/utils"

import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog"

const WS = "33333333-3333-4333-8333-333333333333"

function serve() {
  setCsrfToken("csrf-synthetic-token")
  const writes: { path: string; body: unknown }[] = []
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname
    if (request.method === "POST") {
      writes.push({ path, body: await request.json() })
      return jsonResponse({ id: WS, name: "Synthetic", data_flag: "synthetic", role: "admin", version: 1, team_group: "Unit8" }, 201)
    }
    return jsonResponse([])
  }))
  return writes
}

async function nameStep() {
  await renderWithProviders(<CreateWorkspaceDialog open onOpenChange={() => {}} />, { queryClient: createTestQueryClient() })
  await userEvent.type(await screen.findByRole("textbox", { name: "Name" }), "Synthetic")
  await userEvent.click(screen.getByRole("button", { name: "Next" }))
  expect(await screen.findByRole("heading", { name: "Client information" })).toBeInTheDocument()
}

describe("CreateWorkspaceDialog", () => {
  it("creates a workspace without client entries when the step is skipped", async () => {
    const writes = serve()
    await nameStep()
    expect(screen.getByRole("button", { name: "Create workspace" })).toBeDisabled()
    await userEvent.click(screen.getByRole("button", { name: "Skip" }))
    await waitFor(() => expect(writes).toEqual([
      { path: "/api/v1/workspaces", body: { name: "Synthetic", data_flag: "synthetic", client_entries: [] } },
    ]))
  })

  it("creates a workspace with the client entries added in the optional step", async () => {
    const writes = serve()
    await nameStep()
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Rules of engagement")
    await userEvent.type(screen.getByRole("textbox", { name: "Text" }), "Weekly status on Mondays.")
    await userEvent.click(screen.getByRole("button", { name: "Add entry" }))
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Draft")
    await userEvent.type(screen.getByRole("textbox", { name: "Text" }), "Remove me.")
    await userEvent.click(screen.getByRole("button", { name: "Add entry" }))
    const list = screen.getByRole("list", { name: "Client entries to add" })
    expect(within(list).getAllByRole("listitem")).toHaveLength(2)
    await userEvent.click(within(list).getByRole("button", { name: "Remove Draft" }))
    await userEvent.click(screen.getByRole("button", { name: "Create workspace" }))
    await waitFor(() => expect(writes).toEqual([{
      path: "/api/v1/workspaces",
      body: {
        name: "Synthetic", data_flag: "synthetic",
        client_entries: [{ title: "Rules of engagement", body: "Weekly status on Mondays.", claim_type: "observation" }],
      },
    }]))
  })
})
