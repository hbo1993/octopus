import { screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { renderWithProviders } from "@/test/utils"

import { DuplicateWarning } from "./DuplicateWarning"

const WS = "33333333-3333-4333-8333-333333333333"
const candidate = { id: "44444444-4444-4444-8444-444444444444", display_name: "Demo PM", type: { label: "Person" } }

describe("DuplicateWarning", () => {
  it("is an alert with links that announce they open in a new tab", async () => {
    const onCreateAnyway = vi.fn()
    await renderWithProviders(<DuplicateWarning workspaceId={WS} candidates={[candidate]} onCreateAnyway={onCreateAnyway} />)
    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("Possible duplicate")
    const link = within(alert).getByRole("link", { name: "Demo PM (opens in new tab)" })
    expect(link).toHaveAttribute("target", "_blank")
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"))
    expect(link).toHaveAttribute("href", `/w/${WS}/entities/${candidate.id}`)
    await userEvent.setup().click(within(alert).getByRole("button", { name: "Create anyway" }))
    expect(onCreateAnyway).toHaveBeenCalledOnce()
  })

  it("shows a loading state while the matching entities load", async () => {
    await renderWithProviders(<DuplicateWarning workspaceId={WS} candidates={undefined} onCreateAnyway={() => {}} />)
    const alert = screen.getByRole("alert")
    expect(within(alert).getByRole("status")).toHaveTextContent("Loading matching entities…")
    expect(within(alert).queryByRole("link")).not.toBeInTheDocument()
    expect(within(alert).getByRole("button", { name: "Create anyway" })).toBeEnabled()
  })

  it("shows an error state when the matching entities cannot be loaded, and still offers Create anyway", async () => {
    await renderWithProviders(<DuplicateWarning workspaceId={WS} candidates={undefined} loadError onCreateAnyway={() => {}} />)
    const alert = screen.getByRole("alert")
    expect(alert).toHaveTextContent("Couldn't load the matching entities.")
    expect(within(alert).queryByRole("status")).not.toBeInTheDocument()
    expect(within(alert).getByRole("button", { name: "Create anyway" })).toBeEnabled()
  })

  it("lists the entities it could load when some could not be", async () => {
    await renderWithProviders(<DuplicateWarning workspaceId={WS} candidates={[candidate]} loadError onCreateAnyway={() => {}} />)
    const alert = screen.getByRole("alert")
    expect(within(alert).getByRole("link", { name: "Demo PM (opens in new tab)" })).toBeInTheDocument()
    expect(alert).toHaveTextContent("Couldn't load all of the matching entities.")
  })

  it("disables Create anyway while creating", async () => {
    await renderWithProviders(<DuplicateWarning workspaceId={WS} candidates={[candidate]} pending onCreateAnyway={() => {}} />)
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDisabled()
  })
})
