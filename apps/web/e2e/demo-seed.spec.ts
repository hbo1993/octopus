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
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  await expect(page).toHaveURL(/\/graph\?.*focus=/)
  await expect(page.getByText("Education Ontology", { exact: true }).first()).toBeVisible()
  await page.getByRole("link", { name: "Entities", exact: true }).click()
  await page.getByRole("searchbox", { name: "Search" }).fill("Delivery Engineer")
  await expect(page.getByRole("link", { name: "Demo FDE A", exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "Demo FDE B", exact: true })).toHaveCount(0)
})
