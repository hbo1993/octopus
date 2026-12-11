import { expect, test } from "@playwright/test"

test("creates an opportunity with MEDPICC notes and stakeholders", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error("An Octopus web base URL is required")
  const stamp = Date.now()
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`opportunity-${stamp}`)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))
  const me = await page.request.get("/api/v1/me")
  expect(me.ok()).toBe(true)
  const headers = { "X-Octopus-CSRF": (await me.json()).csrf_token as string }
  const created = await page.request.post("/api/v1/workspaces", {
    headers,
    data: { name: `Opportunity test ${stamp}`, data_flag: "synthetic" },
  })
  expect(created.ok()).toBe(true)
  const { id: workspaceId } = await created.json() as { id: string }
  const root = `/api/v1/workspaces/${workspaceId}`
  expect((await page.request.post(`${root}/node-types`, { headers, data: { label: "Person" } })).ok()).toBe(true)
  for (const name of ["Demo Champion", "Demo Buyer"]) {
    expect((await page.request.post(`${root}/nodes`, {
      headers, data: { node_type_key: "person", display_name: name },
    })).ok()).toBe(true)
  }

  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Opportunities" }).click()
  await page.getByRole("button", { name: "New opportunity" }).click()
  const form = page.getByRole("dialog", { name: "New opportunity" })
  await form.getByLabel("Opportunity name").fill("Education expansion")
  await form.getByLabel("Customer pain").fill("Manual reviews delay onboarding")
  await form.getByLabel("Metrics").fill("Cut onboarding time by 30%")
  await form.getByLabel("Decision criteria").fill("Works with the current review workflow")
  await form.getByLabel("Search entities for Champions").fill("Demo Champ")
  await form.getByRole("button", { name: "Add Demo Champion to Champions" }).click()
  await form.getByLabel("Search entities for Economic buyers").fill("Demo Buy")
  await form.getByRole("button", { name: "Add Demo Buyer to Economic buyers" }).click()
  await form.getByRole("button", { name: "Create opportunity" }).click()
  await expect(page.getByRole("heading", { name: "Education expansion" })).toBeVisible()
  await expect(page.getByText("Cut onboarding time by 30%", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Demo Buyer", exact: true })).toBeVisible()
  await page.getByRole("link", { name: "View on graph" }).click()
  const graph = page.getByRole("region", { name: "Graph grouped by MEDPICC" })
  await expect(graph.getByRole("button", { name: /Demo Champion .*Champion/ })).toBeVisible()
  await expect(graph.getByRole("button", { name: /Demo Buyer .*Economic Buyer/ })).toBeVisible()
  await expect(graph.locator("path > title").filter({ hasText: "Education expansion has champion Demo Champion" })).toHaveCount(1)
  await expect(graph.locator("path > title").filter({ hasText: "Education expansion has economic buyer Demo Buyer" })).toHaveCount(1)
  const championEdge = graph.locator("path").filter({ hasText: "Education expansion has champion Demo Champion" })
  await championEdge.evaluate((path) => path.dispatchEvent(new MouseEvent("click", { bubbles: true })))
  await expect(page.getByRole("heading", { name: "Education expansion has champion Demo Champion" })).toBeVisible()
  const card = graph.getByRole("button", { name: /^Education expansion/ })
  await expect(card.locator('img[src*="/graph-icons/target"]')).toBeVisible()
  await expect(card.locator("img").locator("..")).toHaveCSS("background-color", "rgb(184, 134, 11)")
  await card.click()
  await page.getByRole("link", { name: "Open opportunity" }).click()
  await page.getByRole("button", { name: "Edit opportunity" }).click()
  const edit = page.getByRole("dialog", { name: "Edit opportunity" })
  await expect(edit.getByLabel("Customer pain")).toHaveValue("Manual reviews delay onboarding")
  await edit.getByRole("button", { name: "Remove Demo Champion from Champions" }).click()
  await edit.getByRole("button", { name: "Save changes" }).click()
  await expect(edit).toBeHidden()
  await expect(page.getByRole("link", { name: "Demo Champion", exact: true })).toHaveCount(0)
  await page.getByRole("link", { name: "View on graph" }).click()
  await expect(graph.locator("path > title").filter({ hasText: "Education expansion has economic buyer Demo Buyer" })).toHaveCount(1)
  await expect(graph.locator("path > title").filter({ hasText: "Education expansion has champion Demo Champion" })).toHaveCount(0)
})
