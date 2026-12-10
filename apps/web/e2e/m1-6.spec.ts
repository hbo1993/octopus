import AxeBuilder from "@axe-core/playwright"
import { expect, test, type APIResponse, type Browser, type Page } from "@playwright/test"

import type { Me, Node, NodeType, Workspace } from "../src/api/types"

async function read<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.status()} ${response.url()}`).toBeTruthy()
  return response.json() as Promise<T>
}

async function signIn(browser: Browser, username: string, baseURL: string) {
  const context = await browser.newContext({ baseURL, colorScheme: "light" })
  const page = await context.newPage()
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))
  const user = await read<Me>(await page.request.get("/api/v1/me"))
  return { page, context, user, headers: { "X-Octopus-CSRF": user.csrf_token } }
}

const titleClaim = (page: Page) => page.getByRole("region", { name: "Claim details for Title" })
const openTitle = (page: Page) => page.getByRole("button", { name: "Claim details for Title" }).click()

test("M1.6: claim review, evidence and supersede history", async ({ browser, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error("An Octopus web base URL is required")
  const stamp = Date.now()
  const admin = await signIn(browser, `admin16-${stamp}`, baseURL)
  const editor = await signIn(browser, `editor16-${stamp}`, baseURL)
  const viewer = await signIn(browser, `viewer16-${stamp}`, baseURL)
  const workspaces = "/api/v1/workspaces"
  const workspace = await read<Workspace>(await admin.page.request.post(workspaces, {
    headers: admin.headers,
    data: { name: `M1.6 claims ${stamp}`, data_flag: "synthetic" },
  }))
  const api = `${workspaces}/${workspace.id}`
  for (const [member, role] of [[editor, "editor"], [viewer, "viewer"]] as const) {
    await read(await admin.page.request.post(`${api}/members`, {
      headers: admin.headers,
      data: { email: member.user.email, role, reason: "Synthetic e2e setup" },
    }))
  }
  const type = await read<NodeType>(await admin.page.request.post(`${api}/node-types`, {
    headers: admin.headers,
    data: { label: "Person" },
  }))
  await read(await admin.page.request.post(`${api}/node-types/${type.id}/properties`, {
    headers: admin.headers,
    data: { label: "Title", datatype: "short_text" },
  }))
  const entity = await read<Node>(await editor.page.request.post(`${api}/nodes`, {
    headers: editor.headers,
    data: {
      node_type_key: type.key,
      display_name: "Demo PM",
      properties: { title: { state: "value", value: "Programme lead" } },
    },
  }))
  const entityPage = `/w/${workspace.id}/entities/${entity.id}`

  await test.step("editor disputes, resolves and reconfirms the claim", async () => {
    const page = editor.page
    await page.goto(entityPage)
    await openTitle(page)
    const claim = titleClaim(page)
    await claim.getByRole("button", { name: "Change claim type…" }).click()
    const typeDialog = page.getByRole("dialog", { name: "Change claim type" })
    await typeDialog.getByRole("radio", { name: /^Proposal/ }).check()
    await typeDialog.getByRole("button", { name: "Save" }).click()
    await expect(claim.getByText("Proposal", { exact: true })).toBeVisible()

    await claim.getByRole("button", { name: "Dispute…" }).click()
    const dispute = page.getByRole("dialog", { name: "Dispute this claim" })
    await dispute.getByLabel("Reason").fill("The synthetic org chart differs")
    await dispute.getByRole("button", { name: "Save" }).click()
    await expect(claim.getByText("Disputed", { exact: true })).toBeVisible()
    await expect(claim.getByRole("button", { name: "Reconfirm" })).toHaveCount(0)
    await claim.getByRole("button", { name: "Verify", exact: true }).click()
    await expect(claim.getByText("Verified", { exact: true })).toBeVisible()
    await expect(claim.getByText("Last confirmed: Never")).toBeVisible()
    await claim.getByRole("button", { name: "Reconfirm" }).click()
    await expect(claim.getByText(/^Last confirmed: (?!Never)/)).toBeVisible()
  })

  await test.step("evidence stays classified when the editor supersedes the value", async () => {
    const page = editor.page
    await titleClaim(page).getByRole("button", { name: "Attach evidence…" }).click()
    const evidence = page.getByRole("dialog", { name: "Attach evidence to Title" })
    await evidence.getByLabel("Source").selectOption({ label: "Meeting record" })
    await evidence.getByLabel("Text").fill("<b>meeting note</b>")
    await evidence.getByLabel("Internal only").check()
    await evidence.getByRole("button", { name: "Save" }).click()
    await expect(titleClaim(page).getByText("<b>meeting note</b>", { exact: true })).toBeVisible()
    await expect(titleClaim(page).getByText(/Effective: Internal only \(from evidence\)/)).toBeVisible()

    await page.getByRole("button", { name: "Edit", exact: true }).click()
    await page.getByRole("textbox", { name: "Title" }).fill("Delivery lead")
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page.getByText("Delivery lead", { exact: true })).toBeVisible()
    await openTitle(page)
    await expect(titleClaim(page).getByText("Internal only", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Claim details for Demo PM" }).click()
    await page.getByRole("button", { name: "Show history" }).click()
    const history = page.getByRole("group", { name: "History", exact: true })
    await expect(history.getByText(/Superseded by/)).toBeVisible()
    await expect(history.getByText("Programme lead", { exact: true })).toBeVisible()
    const violations = (await new AxeBuilder({ page }).analyze()).violations
    expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([])
  })

  await test.step("viewer can read but cannot write, including through the API", async () => {
    const page = viewer.page
    await page.goto(entityPage)
    await openTitle(page)
    await expect(titleClaim(page).getByText("Internal only", { exact: true })).toBeVisible()
    await expect(titleClaim(page).getByRole("button")).toHaveCount(0)
    const evidence = page.getByRole("region", { name: "Evidence (1)" })
    await expect(evidence.getByText("<b>meeting note</b>", { exact: true })).toBeVisible()
    await expect(evidence.getByText("on a previous value")).toBeVisible()
    await page.getByRole("button", { name: "Claim details for Demo PM" }).click()
    await page.getByRole("button", { name: "Show history" }).click()
    await expect(page.getByRole("group", { name: "History", exact: true }).getByText("Programme lead", { exact: true })).toBeVisible()

    const current = await read<Node>(await page.request.get(`${api}/nodes/${entity.id}`))
    const refused = await page.request.patch(`${api}/claims/property_value/${current.properties.title.id}`, {
      headers: { ...viewer.headers, "If-Match": `"${current.version}"` },
      data: { verification: "verified" },
    })
    expect(refused.status()).toBe(403)
    const other = await read<Workspace>(await page.request.post(workspaces, {
      headers: viewer.headers,
      data: { name: `M1.6 isolation ${stamp}`, data_flag: "synthetic" },
    }))
    for (const path of ["evidence", "history"]) {
      const foreign = await page.request.get(`${workspaces}/${other.id}/nodes/${entity.id}/${path}`)
      expect(foreign.status()).toBe(404)
    }
  })

  await Promise.all([admin.context.close(), editor.context.close(), viewer.context.close()])
})
