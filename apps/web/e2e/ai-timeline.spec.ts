import { expect, test } from "@playwright/test"

test("recaps changes since sign-in and opens the cited historical graph", async ({ page }) => {
  test.setTimeout(90_000)
  const username = `timeline-ai-${Date.now()}`
  async function signIn() {
    await page.waitForURL((url) => url.pathname === "/default/authorize")
    await page.locator('input[name="username"]').fill(username)
    await page.locator('input[type="submit"]').click()
  }

  await page.goto("/")
  await signIn()
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill("Synthetic timeline recap")
  await page.getByRole("button", { name: /^create/i }).last().click()
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  const graphUrl = new URL(page.url())
  const workspaceId = graphUrl.pathname.split("/")[2]
  const me = await (await page.request.get("/api/v1/me")).json()
  const node = await page.request.post(`/api/v1/workspaces/${workspaceId}/nodes`, {
    headers: { "X-Octopus-CSRF": me.csrf_token as string },
    data: { node_type_key: "person", display_name: "Timeline Contact" },
  })
  expect(node.ok()).toBeTruthy()

  await page.goto(`/auth/login?next=${encodeURIComponent(graphUrl.pathname + graphUrl.search)}`)
  await signIn()
  await page.getByRole("button", { name: "Since my last login", exact: true }).click()
  const answer = page.getByRole("region", { name: "Timeline answer" }).last()
  await expect(answer.getByRole("heading", { name: "Changes since your last sign-in" })).toBeVisible()
  await expect(answer.getByText(/Previous sign-in was/)).toBeVisible()
  const citation = answer.getByRole("link", { name: "Timeline Contact", exact: true })
  await expect(citation).toHaveAttribute("href", /replayAt=/)
  await citation.click()
  await expect(page.getByRole("application", { name: "Historical graph" })).toBeVisible()
  await expect(page.getByRole("complementary", { name: "Historical details" }).getByRole("heading", {
    name: "Timeline Contact",
  })).toBeVisible()
  await page.getByRole("button", { name: "Back to live graph" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
})
