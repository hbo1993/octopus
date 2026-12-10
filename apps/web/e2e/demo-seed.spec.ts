import { expect, test } from "@playwright/test"

test("loads the synthetic DGE demo and opens its graph", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error("An Octopus web base URL is required")
  const stamp = Date.now()

  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`seed-${stamp}`)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))

  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill(`DGE demo ${stamp}`)
  await page.getByRole("button", { name: /^create/i }).last().click()
  const seeding = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/demo-seed"),
  )
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  expect((await seeding).ok()).toBe(true)
  await expect(page).toHaveURL(/\/graph\?.*focus=/)
  await expect(page.getByText("Education Ontology", { exact: true }).first()).toBeVisible()
  await expect(page).toHaveURL(/\/graph/)
  const search = page.getByRole("searchbox", { name: "Search entities" })
  await search.fill("Delivery Engineer")
  const results = page.getByRole("list", { name: "Search results" })
  await expect(results.getByRole("button", { name: /Demo FDE B/ })).toHaveCount(0)
  await results.getByRole("button", { name: /Demo FDE A/ }).click()
  const graph = page.getByRole("application", { name: /Graph of Demo FDE A/ })
  await expect(graph).toBeVisible()
  await expect(page.getByLabel("Question scope")).toContainText("Demo FDE A")

  await page.setViewportSize({ width: 390, height: 844 })
  const toggle = page.getByRole("button", { name: "Octopus AI", exact: true })
  const panel = page.getByRole("complementary", { name: "Octopus AI" })
  await expect(panel).toBeHidden()
  await toggle.click()
  await expect(panel).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeInViewport()
  await page.getByRole("button", { name: "Close Octopus AI" }).click()
  await expect(toggle).toBeFocused()
  await expect(graph).toBeVisible()
})
