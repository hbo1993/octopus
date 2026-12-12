import { expect, test } from "@playwright/test"

test("applies one opportunity and assigned task from chat and edits the task", async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`ai-task-${Date.now()}`)
  await page.locator('input[type="submit"]').click()
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill("Synthetic opportunity and task")
  await page.getByRole("button", { name: /^create/i }).last().click()
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  const graphUrl = page.url()
  const workspaceId = new URL(graphUrl).pathname.split("/")[2]

  await page.getByRole("textbox", { name: "Message" }).fill(
    "Create an opportunity named DGE Renewal, set its pain to Manual validation, " +
    "set its champion to Demo PM, and create a task named Confirm buying process " +
    "for it assigned to Demo FDE A due on 2027-01-15",
  )
  await page.getByRole("button", { name: "Send" }).click()
  const draft = page.getByRole("region", { name: "Draft result" }).last()
  await expect(draft.getByRole("heading", { name: "Create opportunity" })).toBeVisible()
  await expect(draft.getByText("Manual validation", { exact: false })).toBeVisible()
  await expect(draft.getByRole("heading", { name: "Create task" })).toBeVisible()
  await expect(draft.getByText("2027-01-15", { exact: true })).toBeVisible()
  const before = await page.request.get(`/api/v1/workspaces/${workspaceId}/tasks`)
  expect(await before.json()).toEqual([])
  await draft.getByRole("button", { name: "Apply all changes" }).click()
  await expect(draft.getByText("Changes applied")).toBeVisible()
  await expect(page).toHaveURL(graphUrl)
  await draft.getByRole("link", { name: "Open Tasks" }).click()

  const row = page.getByRole("listitem").filter({ hasText: "Confirm buying process" })
  await expect(row.getByText("Demo FDE A")).toBeVisible()
  await expect(row.getByRole("link", { name: "DGE Renewal" })).toHaveAttribute("href", /\/graph\?focus=/)
  await row.getByRole("button", { name: "Edit Confirm buying process" }).click()
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("done")
  await page.getByRole("button", { name: "Save task" }).click()
  await expect(row.getByText("Done", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "New task" }).click()
  await page.getByLabel("Title", { exact: true }).fill("Send decision checklist")
  await page.getByRole("searchbox", { name: "Search assignee" }).fill("Demo PM")
  await page.getByRole("button", { name: "Demo PM", exact: true }).click()
  await page.getByRole("searchbox", { name: "Search related entity" }).fill("DGE Renewal")
  await page.getByRole("button", { name: "DGE Renewal", exact: true }).click()
  await page.getByRole("button", { name: "Create task", exact: true }).click()
  const manual = page.getByRole("listitem").filter({ hasText: "Send decision checklist" })
  await expect(manual.getByText("Demo PM", { exact: true })).toBeVisible()

  await page.getByRole("link", { name: "Opportunities", exact: true }).click()
  await page.getByRole("link", { name: /DGE Renewal/ }).click()
  await expect(page.getByText("Manual validation", { exact: true })).toBeVisible()
  await expect(page.getByText("Demo PM", { exact: true })).toBeVisible()
})
