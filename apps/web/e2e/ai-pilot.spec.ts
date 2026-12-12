import { expect, test } from "@playwright/test"

test("advises from the graph and sends requests and notes through Change Set review", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error("An Octopus web base URL is required")
  const stamp = Date.now()

  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`pilot-ai-${stamp}`)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))

  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill(`Synthetic AI pilot ${stamp}`)
  await page.getByRole("button", { name: /^create/i }).last().click()
  const seeding = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/demo-seed"),
  )
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  expect((await seeding).ok()).toBe(true)
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Octopus AI" })).toBeVisible()
  const workspaceId = new URL(page.url()).pathname.split("/")[2]

  async function expectEntityMissing(name: string) {
    const response = await page.request.get(`/api/v1/workspaces/${workspaceId}/nodes`, { params: { q: name } })
    expect(response.ok()).toBeTruthy()
    expect((await response.json()).items).toHaveLength(0)
  }

  await page.getByRole("textbox", { name: "Message" }).fill("What should we do next for Education Ontology?")
  await page.getByRole("button", { name: "Send" }).click()
  const answer = page.getByRole("region", { name: "Graph answer" }).last()
  await expect(answer.getByRole("heading", { name: "Graph advice" })).toBeVisible()
  await expect(answer.getByRole("heading", { name: "Recommended next steps" })).toBeVisible()
  await expect(answer.getByRole("link").first()).toHaveAttribute("href", /\/graph/)

  await page.getByRole("textbox", { name: "Message" }).fill("Create a Person named Delivery Lead")
  await page.getByRole("button", { name: "Send" }).click()
  const result = page.getByRole("region", { name: "Draft result" }).last()
  await expect(page.getByRole("log", { name: "Octopus AI conversation" })).toContainText("Graph advice")
  await result.getByRole("link", { name: "Review Change Set" }).click()
  const review = page.getByRole("region", { name: "Proposal review" })
  await expect(review.getByText("Delivery Lead", { exact: true })).toBeVisible()
  await expect(review.getByText("New", { exact: true })).toHaveClass(/text-emerald-800/)
  await expectEntityMissing("Delivery Lead")
  await review.getByRole("checkbox", { name: "Approve item 1" }).check()
  await review.getByRole("button", { name: "Apply 1 approved" }).click()
  await review.getByRole("link", { name: /^Open entity/ }).click()
  await expect(page.getByRole("heading", { name: "Delivery Lead", exact: true })).toBeVisible()

  await page.getByRole("link", { name: "Graph", exact: true }).click()
  await page.getByRole("textbox", { name: "Message" }).fill(
    "Reviewed the current handoff.\nDemo PM is now the Delivery Coordinator. Demo FDE B contributes to Education Ontology.\nDemo FDE B contributes to Service Operations.",
  )
  await page.getByRole("button", { name: "Send" }).click()
  await expect(result.getByText(/1 line was skipped/)).toBeVisible()
  await expect(page.getByRole("log", { name: "Octopus AI conversation" })).toContainText("Create a Person named Delivery Lead")
  await result.getByRole("link", { name: "Review Change Set" }).click()
  await expect(review.getByText("Demo PM is now the Delivery Coordinator.", { exact: true })).toBeVisible()
  await expect(review.getByText("Demo FDE B contributes to Education Ontology.", { exact: true })).toBeVisible()
  await expect(review.getByText("Change", { exact: true })).toHaveClass(/text-orange-900/)
  await expect(review.locator("del")).toContainText("Project Manager")
  await expect(review.locator("del")).toHaveCSS("text-decoration-line", "line-through")
  await expect(review.locator("ins")).toContainText("Delivery Coordinator")
  await expect(review.locator("ins")).toHaveClass(/text-emerald-800/)
  await expect(review.getByRole("link", { name: "View existing relationship" })).toHaveAttribute("href", /citation=/)
  await expect(review.getByRole("checkbox", { name: "Approve item 3" })).not.toBeChecked()
  await review.getByRole("checkbox", { name: "Approve item 1" }).check()
  await review.getByRole("checkbox", { name: "Approve item 2" }).check()
  await review.getByRole("button", { name: "Apply 2 approved" }).click()
  await review.getByRole("button", { name: "Undo applied changes" }).click()
  await expect(review.getByText("Archive", { exact: true })).toHaveClass(/text-red-800/)
  await review.getByRole("button", { name: "Cancel", exact: true }).click()
  await review.getByRole("link", { name: /^Open entity/ }).click()
  await expect(page.getByText("Delivery Coordinator", { exact: true })).toBeVisible()
})
