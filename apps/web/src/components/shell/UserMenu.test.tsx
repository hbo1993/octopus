import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CSRF_HEADER, setCsrfToken } from "@/api/client"
import type { Me } from "@/api/types"
import { accessibleNameOfButton, visibleText } from "@/test/a11y"
import { renderWithProviders } from "@/test/utils"

import { UserMenu } from "./UserMenu"

const me: Me = {
  id: "33333333-3333-4333-8333-333333333333",
  email: "alice@synthetic.test",
  display_name: "Alice",
  can_create_workspaces: true,
  csrf_token: "fresh-token",
}

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
})

describe("UserMenu sign out", () => {
  it("refreshes a stale CSRF token and retries logout once", async () => {
    setCsrfToken("stale-token")
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign, pathname: "/", search: "" })
    const logoutTokens: string[] = []
    const fetchMock = vi.fn(async (request: Request) => {
      const url = new URL(request.url)
      if (url.pathname === "/api/v1/me") return Response.json(me)
      if (url.pathname === "/auth/logout") {
        const token = request.headers.get(CSRF_HEADER) ?? ""
        logoutTokens.push(token)
        if (token !== "fresh-token") {
          return Response.json(
            { type: "forbidden_action", title: "Forbidden", status: 403 },
            { status: 403, headers: { "content-type": "application/problem+json" } },
          )
        }
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const user = userEvent.setup()
    await renderWithProviders(<UserMenu me={me} />)
    await user.click(await screen.findByRole("button", { name: /account: alice/i }))
    await user.click(await screen.findByRole("menuitem", { name: /sign out/i }))

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"))
    expect(logoutTokens).toEqual(["stale-token", "fresh-token"])
  })

  it("clears graph session entries (positions and recent focus) on sign out", async () => {
    setCsrfToken("token")
    const assign = vi.fn()
    vi.stubGlobal("location", { ...window.location, assign, pathname: "/", search: "" })
    window.sessionStorage.setItem("octopus.graph.positions:ws-1:node-1", JSON.stringify({ a: { x: 1, y: 2 } }))
    window.sessionStorage.setItem("octopus.graph.recent:ws-1", JSON.stringify(["node-1"]))
    window.sessionStorage.setItem("unrelated", "kept")
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const url = new URL(request.url)
        if (url.pathname === "/api/v1/me") return Response.json(me)
        if (url.pathname === "/auth/logout") return new Response(null, { status: 204 })
        return new Response(null, { status: 404 })
      }),
    )
    const user = userEvent.setup()
    await renderWithProviders(<UserMenu me={me} />)
    await user.click(await screen.findByRole("button", { name: /account: alice/i }))
    await user.click(await screen.findByRole("menuitem", { name: /sign out/i }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"))
    expect(window.sessionStorage.getItem("octopus.graph.positions:ws-1:node-1")).toBeNull()
    expect(window.sessionStorage.getItem("octopus.graph.recent:ws-1")).toBeNull()
    expect(window.sessionStorage.getItem("unrelated")).toBe("kept")
    window.sessionStorage.clear()
  })
})

describe("UserMenu accessible name", () => {
  it("contains the visible initials (WCAG 2.5.3 label in name)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })))
    await renderWithProviders(<UserMenu me={me} />)
    await screen.findByRole("button", { name: /account: alice/i })
    const { element, name } = accessibleNameOfButton(/account: alice/i)
    const visible = visibleText(element)
    expect(visible).toBe("A")
    expect(name.toLowerCase()).toContain(visible.toLowerCase())
    expect(name).toBe("Account: Alice, initials A")
  })
})

describe("UserMenu workspace links", () => {
  it.each(["admin", "editor", "viewer"] as const)("shows the right links for a workspace %s", async (role) => {
    const user = userEvent.setup()
    const workspace = { id: "77777777-7777-4777-8777-777777777777", role }
    await renderWithProviders(<UserMenu me={me} workspace={workspace} />)
    await user.click(await screen.findByRole("button", { name: /account: alice/i }))
    expect(screen.getByRole("menuitem", { name: "Change sets" })).toHaveAttribute("href", `/w/${workspace.id}/change-sets`)
    expect(screen.getByRole("menuitem", { name: "Roadmap" })).toHaveAttribute("href", `/w/${workspace.id}/roadmap`)
    for (const name of ["Node types", "Relationship types", "Groups", "Members", "Audit log"]) {
      const link = screen.queryByRole("menuitem", { name })
      if (role === "admin") expect(link).toBeInTheDocument()
      else expect(link).not.toBeInTheDocument()
    }
  })
})
