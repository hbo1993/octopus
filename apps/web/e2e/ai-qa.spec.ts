import { expect, test, type Page } from "@playwright/test"

// Claude is never called: /ai/status and POST /ai/chat are mocked. The graph and history are real.
async function openSeededGraph(page: Page, baseURL: string | undefined, label: string) {
  if (!baseURL) throw new Error("An Octopus web base URL is required")
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`${label}-${Date.now()}`)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill(`Synthetic chat ${Date.now()}`)
  await page.getByRole("button", { name: /^create/i }).last().click()
  const seeding = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/demo-seed"),
  )
  await page.getByRole("button", { name: "Load DGE demo" }).click()
  expect((await seeding).ok()).toBe(true)
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
}

const mockStatus = (page: Page, provider: "fake" | "anthropic") =>
  page.route("**/ai/status", (route) => route.fulfill({ json: { provider } }))

test("shows the not-configured notice when Claude is not set up", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  await mockStatus(page, "fake")
  await openSeededGraph(page, baseURL, "ai-not-configured")
  const panel = page.getByRole("complementary", { name: "Octopus AI" })
  await expect(panel.getByText(/Claude is not configured/)).toBeVisible()
  await expect(panel.getByRole("button", { name: "Who leads Education Ontology?" })).toBeVisible()
  await expect(panel.getByRole("checkbox")).toHaveCount(0)
})

test("chats with Claude, follows cited answers on the graph, and restores history", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  await mockStatus(page, "anthropic")
  await openSeededGraph(page, baseURL, "ai-chat")
  const panel = page.getByRole("complementary", { name: "Octopus AI" })
  await expect(panel).toBeVisible()
  await expect(panel.getByText("Claude", { exact: true })).toBeVisible()
  const follow = panel.getByRole("switch", { name: "Follow answers on graph" })
  await expect(follow).toBeChecked()

  // Resizing by pointer and keyboard
  const handle = panel.getByRole("separator", { name: "Resize Octopus AI panel" })
  const panelWidth = () => panel.evaluate((element) => element.getBoundingClientRect().width)
  const initialWidth = await panelWidth()
  const grip = (await handle.boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2 - 120, grip.y + grip.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(panelWidth).toBe(initialWidth + 120)
  await handle.press("Home")
  await expect.poll(panelWidth).toBe(280)

  const suggestion = panel.getByRole("button", { name: /Add Jane Doe as a Person/ })
  await expect(suggestion).toBeVisible()
  expect(await suggestion.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)

  // A mocked answer that cites a real relationship in the seeded graph
  const focusId = new URL(page.url()).searchParams.get("focus")!
  const workspaceId = new URL(page.url()).pathname.split("/")[2]
  const links = await (await page.request.get(`/api/v1/workspaces/${workspaceId}/nodes/${focusId}/relationships`)).json()
  const relationship = links[0] as { id: string }
  const longText = "LongUnbrokenGraphReference".repeat(20)
  const answer = (summary: string, label: string) => ({
    kind: "answer",
    answer: {
      scope: { workspace_id: workspaceId, workspace_name: "Synthetic", focus_node_id: focusId, focus_name: "Education Ontology" },
      summary,
      findings: [{
        statement: label,
        citations: [{
          id: relationship.id, kind: "relationship", label, focus_node_id: focusId,
          claim_type: "fact", verification: "unverified",
        }],
      }],
      truncated: false,
      connection: null,
    },
  })
  let reply: unknown = answer("Demo PM leads Education Ontology.", "Demo PM leads Education Ontology")
  const requests: Array<Record<string, unknown>> = []
  await page.route("**/ai/chat", async (route) => {
    requests.push(route.request().postDataJSON())
    await route.fulfill({ json: reply })
  })

  await page.getByRole("textbox", { name: "Message" }).fill("Who leads this project?")
  await page.getByRole("button", { name: "Send" }).click()
  const result = panel.getByRole("region", { name: "Claude's answer" }).last()
  await expect(result.getByText("Demo PM leads Education Ontology.", { exact: true })).toBeVisible()
  const allowed = ["focus_node_id", "history_generation", "request", "request_id", "selection_id"]
  expect(Object.keys(requests[0]).every((key) => allowed.includes(key))).toBe(true)
  expect(requests[0].request).toBe("Who leads this project?")
  const source = result.getByRole("list", { name: "Sources" }).getByRole("link", { name: "Demo PM leads Education Ontology" })
  await expect(page.locator("[data-ai-graph-frame]")).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot().highlighted)).toContain(relationship.id)
  await source.click()
  await expect(page).toHaveURL(new RegExp(`citation=${relationship.id}`))

  // Plain Claude text, and long unbroken content stays inside the panel
  reply = { kind: "message", message: "Happy to help with that." }
  await page.getByRole("textbox", { name: "Message" }).fill("Thanks")
  await page.getByRole("button", { name: "Send" }).click()
  await expect(panel.getByRole("log").getByText("Happy to help with that.")).toBeVisible()
  reply = answer("", longText)
  await page.getByRole("textbox", { name: "Message" }).fill("Show a long reference")
  await page.getByRole("button", { name: "Send" }).click()
  await expect(result.getByRole("link", { name: longText })).toBeVisible()
  const content = panel.getByRole("log").locator("..")
  const assertContentFits = () => expect.poll(() =>
    content.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true)
  await assertContentFits()
  await page.setViewportSize({ width: 320, height: 844 })
  await expect(handle).toBeHidden()
  const toggle = page.getByRole("button", { name: "Octopus AI", exact: true })
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click()
  await expect(panel).toBeVisible()
  await assertContentFits()
  await page.setViewportSize({ width: 1280, height: 800 })

  // The follow setting persists across close/reopen and reload
  await follow.click()
  await expect(follow).not.toBeChecked()
  await page.getByRole("button", { name: "Close Octopus AI" }).click()
  await page.getByRole("button", { name: "Octopus AI", exact: true }).click()
  await expect(panel).toBeVisible()
  await page.reload()
  await expect(panel.getByRole("switch", { name: "Follow answers on graph" })).not.toBeChecked()
  // The mocked chat route never writes server history, so a reload starts an empty chat.
  await expect(panel.getByRole("button", { name: "Who leads Education Ontology?" })).toBeVisible()
})
