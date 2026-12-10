import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it } from "vitest"

import type { WorkspaceSummary } from "@/api/types"
import { accessibleNameOfButton, visibleText } from "@/test/a11y"
import { renderWithProviders } from "@/test/utils"

import { WorkspaceSwitcher } from "./WorkspaceSwitcher"

const ALPHA = "11111111-1111-4111-8111-111111111111"
const BETA = "22222222-2222-4222-8222-222222222222"

const workspaces: WorkspaceSummary[] = [
  { id: ALPHA, name: "Synthetic Alpha", data_flag: "synthetic", role: "admin" },
  { id: BETA, name: "Synthetic Beta", data_flag: "synthetic", role: "viewer" },
]

describe("WorkspaceSwitcher", () => {
  it("lists the user's workspaces with their data flag", async () => {
    const user = userEvent.setup()
    await renderWithProviders(
      <WorkspaceSwitcher workspaces={workspaces} currentWorkspaceId={ALPHA} canCreateWorkspaces={false} />,
      { initialPath: `/w/${ALPHA}/graph` },
    )

    const trigger = await screen.findByRole("button", { name: /switch workspace/i })
    expect(trigger).toHaveTextContent("Synthetic Alpha")
    expect(trigger).toHaveTextContent(/synthetic/i)

    await user.click(trigger)

    const items = await screen.findAllByRole("menuitemradio")
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Synthetic Alpha"),
      expect.stringContaining("Synthetic Beta"),
    ])
    expect(items[0]).toHaveAttribute("aria-checked", "true")
    expect(screen.queryByRole("menuitem", { name: /create workspace/i })).not.toBeInTheDocument()
  })

  it("navigates to the selected workspace graph", async () => {
    const user = userEvent.setup()
    const { router } = await renderWithProviders(
      <WorkspaceSwitcher workspaces={workspaces} currentWorkspaceId={ALPHA} canCreateWorkspaces />,
      { initialPath: `/w/${ALPHA}/graph` },
    )

    await user.click(await screen.findByRole("button", { name: /switch workspace/i }))
    await user.click(await screen.findByRole("menuitemradio", { name: /synthetic beta/i }))

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${BETA}/graph`))
  })

  it("has an accessible name that contains its visible text (WCAG 2.5.3 label in name)", async () => {
    await renderWithProviders(
      <WorkspaceSwitcher workspaces={workspaces} currentWorkspaceId={ALPHA} canCreateWorkspaces={false} />,
      { initialPath: `/w/${ALPHA}/graph` },
    )
    await screen.findByRole("button", { name: /switch workspace/i })
    const { element, name } = accessibleNameOfButton(/switch workspace/i)
    const visible = visibleText(element)
    expect(visible).toMatch(/^Synthetic Alpha/)
    expect(name.replace(/\s+/g, " ")).toContain(visible)
  })
})
