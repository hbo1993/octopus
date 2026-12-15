import { expect, test } from "@playwright/test"

test("shows note evidence and lets the user leave a suggested opportunity out of approval", async ({ page }) => {
  test.setTimeout(90_000)
  await page.route("**/ai/status", (route) => route.fulfill({ json: { provider: "anthropic" } }))
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`ai-notes-${Date.now()}`)
  await page.locator('input[type="submit"]').click()
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill("Synthetic meeting notes")
  await page.getByRole("button", { name: /^create/i }).last().click()
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  const workspaceId = new URL(page.url()).pathname.split("/")[2]
  await page.route("**/ai/chat", async (route) => {
    if (route.request().postDataJSON().request === "I'm trying to make sense of this handoff") {
      await route.fulfill({ json: { kind: "message", message: "Let's map the handoff together." } })
    } else {
      await route.continue()
    }
  })

  const useClaudeForChat = page.getByRole("checkbox", {
    name: /Send chat text and eligible Standard graph context to Claude/,
  })
  await expect(useClaudeForChat).not.toBeChecked()
  await useClaudeForChat.check()
  const greetingRequest = page.waitForRequest((request) =>
    request.url().endsWith("/ai/chat") &&
    request.postDataJSON().request === "I'm trying to make sense of this handoff",
  )
  await page.getByRole("textbox", { name: "Message" }).fill("I'm trying to make sense of this handoff")
  await page.getByRole("button", { name: "Send" }).click()
  const greetingBody = (await greetingRequest).postDataJSON()
  expect(greetingBody.allow_chat_to_claude).toBe(true)
  expect(greetingBody.allow_model_capture).toBe(false)
  await expect(page.getByText("Let's map the handoff together.")).toBeVisible()
  await useClaudeForChat.uncheck()

  const pain = "Education Ontology pain: Manual reviews."
  const sponsor = "Education Ontology potential sponsor: Demo PM."
  const conflictingRole = "Demo PM is now the Procurement Lead."
  await page.getByRole("textbox", { name: "Message" }).fill([
    "Demo PM is now the Delivery Coordinator.",
    conflictingRole,
    "Action: Demo FDE A to Confirm buying process for Education Ontology Extension by 2027-01-15.",
    pain,
    sponsor,
  ].join("\n"))
  const useClaude = page.getByRole("checkbox", { name: /Send synthetic notes to Claude/ })
  await expect(useClaude).not.toBeChecked()
  const localRequest = page.waitForRequest((request) => request.url().endsWith("/ai/chat"))
  await page.getByRole("button", { name: "Send" }).click()
  expect((await localRequest).postDataJSON().allow_model_capture).toBe(false)

  const result = page.getByRole("region", { name: "Draft result" }).last()
  await expect(result.getByRole("region", { name: "Conflicting notes" }).getByText(conflictingRole)).toBeVisible()
  await expect(result.getByRole("heading", { name: "Suggested opportunity" })).toBeVisible()
  await expect(result.locator("blockquote").filter({ hasText: pain })).toBeVisible()
  await expect(result.locator("blockquote").filter({ hasText: sponsor })).toBeVisible()
  await expect(page.locator("[data-ai-graph-frame]")).toBeAttached()
  const include = result.getByRole("checkbox", { name: "Include in approval" })
  await expect(include).not.toBeChecked()
  await include.check()
  await expect(result.getByRole("button", { name: "Apply 2 changes", exact: true })).toBeEnabled()
  await include.uncheck()
  await result.getByRole("button", { name: "Apply 1 change", exact: true }).click()
  await expect(result.getByText("Changes applied")).toBeVisible()
  const opportunities = await page.request.get(`/api/v1/workspaces/${workspaceId}/nodes`, {
    params: { q: "Education Ontology follow-up" },
  })
  expect(opportunities.ok()).toBeTruthy()
  expect((await opportunities.json()).items).toHaveLength(0)
  await useClaude.check()
  const claudeRequest = page.waitForRequest((request) => request.url().endsWith("/ai/chat"))
  await page.getByRole("textbox", { name: "Message" }).fill("The team discussed the handover.")
  await page.getByRole("button", { name: "Send" }).click()
  expect((await claudeRequest).postDataJSON().allow_model_capture).toBe(true)
  await expect(page.getByText(/I couldn't identify a question or a change/)).toBeVisible()
  await result.getByRole("link", { name: "Open Tasks" }).click()
  await expect(page.getByRole("listitem").filter({ hasText: "Confirm buying process" }).getByText("Demo FDE A")).toBeVisible()
})
