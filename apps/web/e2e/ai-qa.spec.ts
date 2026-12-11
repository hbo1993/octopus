import { expect, test } from "@playwright/test"

test("asks the synthetic graph and opens a cited relationship", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error("An Octopus web base URL is required")

  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`fake-ai-${Date.now()}`)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))

  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill(`Synthetic Q&A ${Date.now()}`)
  await page.getByRole("button", { name: /^create/i }).last().click()
  const seeding = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/demo-seed"),
  )
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  expect((await seeding).ok()).toBe(true)
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  await expect(page.getByRole("complementary", { name: "Octopus AI" })).toBeVisible()
  await expect(page.getByLabel("Question scope")).toContainText("Education Ontology")
  await expect(page.getByText("Local fake provider")).toBeVisible()

  await page.getByRole("textbox", { name: "Message" }).fill("Who leads this project?")
  await page.getByRole("button", { name: "Send" }).click()
  const answer = page.getByRole("region", { name: "Graph answer" }).last()
  await expect(answer.getByText(/Education Ontology led by Demo PM/).first()).toBeVisible()
  const citation = answer.getByRole("link", { name: /Education Ontology led by Demo PM/ })
  const citationId = new URL((await citation.getAttribute("href"))!, baseURL).searchParams.get("citation")
  expect(citationId).toBeTruthy()
  await citation.click()
  await expect(page).toHaveURL(/\/graph\?.*citation=/)
  await page.waitForFunction((id) => {
    const canvas = (window as unknown as {
      __octopusCanvas?: { snapshot: () => { highlighted: string[] } }
    }).__octopusCanvas
    return typeof id === "string" && canvas?.snapshot().highlighted.includes(id)
  }, citationId)

  await expect(page.getByRole("log").getByText("Who leads this project?", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Close Octopus AI" }).click()
  await expect(answer).toBeHidden()
  await page.getByRole("button", { name: "Octopus AI", exact: true }).click()
  await expect(page.getByRole("log").getByText("Who leads this project?", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Clear selection" }).click()
  await page.getByRole("textbox", { name: "Message" }).fill("Who approves Education Ontology?")
  await page.getByRole("button", { name: "Send" }).click()
  await expect(answer.getByRole("heading", { name: "Unknown" })).toBeVisible()
  await expect(answer.getByRole("link")).toHaveCount(0)
})
