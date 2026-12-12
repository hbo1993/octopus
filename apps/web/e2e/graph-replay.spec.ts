import { expect, test } from "@playwright/test"

test("replays historical entities in the graph and returns to the live view", async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`graph-replay-${Date.now()}`)
  await page.locator('input[type="submit"]').click()
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill("Synthetic graph history")
  await page.getByRole("button", { name: /^create/i }).last().click()
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  const liveUrl = page.url()
  const workspaceId = new URL(liveUrl).pathname.split("/")[2]
  const me = await (await page.request.get("/api/v1/me")).json()
  const headers = { "X-Octopus-CSRF": me.csrf_token as string }
  const created = await page.request.post(`/api/v1/workspaces/${workspaceId}/nodes`, {
    headers, data: { node_type_key: "person", display_name: "Historical Contact", starts_on: "2020-01-01" },
  })
  expect(created.ok()).toBeTruthy()

  await page.getByRole("button", { name: "Time travel", exact: true }).click()
  const replay = page.getByRole("region", { name: "Graph time travel" })
  await expect(replay.getByRole("slider", { name: "Graph timeline" })).toBeVisible()
  const date = replay.getByLabel("Jump to date")
  await date.fill("2019-12-31")
  await expect(replay.getByText("No entities at this time.")).toBeVisible()
  await date.fill("2020-01-01")
  await expect(replay.getByRole("status")).toHaveText("1 entity · 0 relationships")
  await expect(replay.getByRole("application", { name: "Historical graph" })).toBeVisible()
  await replay.getByRole("button", { name: "Next change", exact: true }).click()
  await expect(replay.locator("time")).not.toHaveAttribute("datetime", "2020-01-01T23:59:59.999999Z")
  await replay.getByRole("slider", { name: "Graph timeline" }).press("End")
  await expect(replay.getByRole("status")).toHaveText(/^[2-9]\d* entities|^1\d+ entities/)
  const lastStep = await replay.locator("time").getAttribute("datetime")
  await replay.getByRole("button", { name: "Play replay" }).click()
  await expect(replay.locator("time")).not.toHaveAttribute("datetime", lastStep ?? "")
  await expect(replay.getByRole("button", { name: "Pause replay" })).toBeEnabled()
  await replay.getByRole("button", { name: "Pause replay" }).click()
  await replay.getByRole("button", { name: "Back to live graph" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  await expect(page).toHaveURL(liveUrl)
})
