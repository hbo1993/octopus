import { expect, test } from "@playwright/test"

test("revises the same draft and explains a suggested opportunity without Claude", async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`ai-followup-${Date.now()}`)
  await page.locator('input[type="submit"]').click()
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill("Synthetic chat follow-ups")
  await page.getByRole("button", { name: /^create/i }).last().click()
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()

  async function send(message: string) {
    await page.getByRole("textbox", { name: "Message" }).fill(message)
    await page.getByRole("button", { name: "Send" }).click()
  }

  const graphUrl = page.url()
  const workspaceId = new URL(graphUrl).pathname.split("/")[2]
  await send([
    "Action: Demo FDE A to Confirm buying process by 2027-01-15.",
    "Education Ontology pain: Manual reviews.",
    "Education Ontology potential sponsor: Demo PM.",
  ].join("\n"))
  const draft = page.getByRole("region", { name: "Draft result" })
  const proposalLink = draft.getByRole("link", { name: "Review Change Set" })
  await expect(draft.getByText("Demo FDE A", { exact: true })).toBeVisible()
  const originalLink = await proposalLink.getAttribute("href")

  await page.reload()
  await expect(draft.getByText("Demo FDE A", { exact: true })).toBeVisible()
  await expect(page.getByRole("log").getByText("Meeting notes", { exact: true })).toBeVisible()
  await send("Assign that task to Demo PM instead")
  await expect(draft).toHaveCount(1)
  await expect(draft.getByText("Task details revised in chat.")).toBeVisible()
  await expect(draft.getByRole("listitem").filter({ hasText: "Confirm buying process" })
    .getByText("Demo PM", { exact: true })).toBeVisible()
  await expect(proposalLink).toHaveAttribute("href", originalLink ?? "")

  await send("Make that task due on 2027-02-01")
  await expect(draft.getByText("2027-02-01", { exact: true })).toBeVisible()
  await send("Show me why you proposed that opportunity")
  const explanation = page.getByRole("region", { name: "Opportunity explanation" })
  await expect(explanation.getByRole("heading", { name: "Education Ontology follow-up" })).toBeVisible()
  await expect(explanation.getByText("Education Ontology pain: Manual reviews.", { exact: true })).toBeVisible()
  await expect(explanation.getByRole("link", { name: "Demo PM" })).toHaveAttribute("href", /\/graph\?focus=/)
  await expect(page).toHaveURL(graphUrl)
  await expect(page.locator("[data-ai-graph-frame]")).toBeAttached()

  const tasks = () => page.request.get(`/api/v1/workspaces/${workspaceId}/tasks`)
  expect(await (await tasks()).json()).toEqual([])
  await draft.getByRole("button", { name: "Apply 1 change", exact: true }).click()
  await expect(draft.getByText("Changes applied")).toBeVisible()
  const [task] = await (await tasks()).json()
  expect(task).toMatchObject({ title: "Confirm buying process", assignee_name: "Demo PM", due_on: "2027-02-01" })
  await page.getByRole("button", { name: "Clear chat", exact: true }).click()
  const confirm = page.getByRole("alertdialog", { name: "Clear this chat?" })
  await confirm.getByRole("button", { name: "Clear chat", exact: true }).click()
  await expect(page.getByRole("log", { name: "Octopus AI conversation" })).toHaveCount(0)
  await page.reload()
  await expect(page.getByText("Ask about the graph, describe a change, or paste meeting notes.")).toBeVisible()
  expect((await (await tasks()).json())).toHaveLength(1)

})
