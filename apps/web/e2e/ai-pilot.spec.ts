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

  const request = "Crée un responsable de livraison, ajoute-le au groupe Delivery Partner A et relie-le à Education Ontology."
  await page.getByRole("textbox", { name: "Message" }).fill(request)
  await page.getByRole("button", { name: "Send" }).click()
  const result = page.getByRole("region", { name: "Draft result" }).last()
  await expect(page.getByRole("log", { name: "Octopus AI conversation" })).toContainText("Graph advice")
  await expect(result.getByRole("heading", { name: "Create entity" })).toBeVisible()
  await expect(result.getByText("Delivery Partner A", { exact: true })).toBeVisible()
  await expect(result.getByRole("heading", { name: "Create relationship" })).toBeVisible()
  await expect(result.getByText("contributes_to", { exact: true })).toBeVisible()
  await expectEntityMissing("Responsable de livraison")
  const graphUrl = page.url()
  await result.getByRole("button", { name: "Apply all changes" }).click()
  await expect(result.getByText("Changes applied", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(graphUrl)
  const nodes = await page.request.get(`/api/v1/workspaces/${workspaceId}/nodes`, { params: { q: "Responsable de livraison" } })
  const [lead] = (await nodes.json()).items
  expect(lead.groups).toEqual(["Delivery Partner A"])
  const links = await page.request.get(`/api/v1/workspaces/${workspaceId}/nodes/${lead.id}/relationships`)
  const relationship = (await links.json()).find((item: { other: { display_name: string } }) => item.other.display_name === "Education Ontology")
  expect(relationship).toBeDefined()
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot().highlighted)).toContain(relationship.id)

  await page.getByRole("textbox", { name: "Message" }).fill(
    "Reviewed the current handoff.\nDemo PM is now the Delivery Coordinator. Demo FDE B contributes to Education Ontology.\nDemo FDE B contributes to Service Operations.",
  )
  await page.getByRole("button", { name: "Send" }).click()
  await expect(result.getByText(/1 line was skipped/)).toBeVisible()
  await expect(page.getByRole("log", { name: "Octopus AI conversation" })).toContainText(request)
  await result.getByRole("link", { name: "Review Change Set" }).click()
  const review = page.getByRole("region", { name: "Proposal review" })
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
