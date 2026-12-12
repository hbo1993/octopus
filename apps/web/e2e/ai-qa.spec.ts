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
  const panel = page.getByRole("complementary", { name: "Octopus AI" })
  await expect(panel).toBeVisible()
  await expect(page.getByLabel("Question scope")).toContainText("Education Ontology")
  await expect(page.getByText("Local fake provider")).toBeVisible()

  const handle = panel.getByRole("separator", { name: "Resize Octopus AI panel" })
  const panelWidth = () => panel.evaluate((element) => element.getBoundingClientRect().width)
  const initialWidth = await panelWidth()
  const grip = (await handle.boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2 - 120, grip.y + grip.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(panelWidth).toBe(initialWidth + 120)

  const focusId = new URL(page.url()).searchParams.get("focus")
  expect(focusId).toBeTruthy()
  const longName = "EducationOntology".repeat(7)
  await page.route(`**/nodes/${focusId}`, async (route) => {
    const response = await route.fetch()
    const node = await response.json()
    await route.fulfill({ response, json: { ...node, display_name: longName } })
  })
  await page.reload()
  await expect.poll(panelWidth).toBe(initialWidth + 120)
  await handle.press("Home")
  await expect.poll(panelWidth).toBe(280)
  await handle.press("ArrowLeft")
  await expect.poll(panelWidth).toBeGreaterThan(280)
  await handle.press("Home")

  const scopeBadge = page.getByLabel("Question scope").getByText(longName, { exact: true })
  await expect(scopeBadge).toBeVisible()
  expect(await scopeBadge.evaluate((element) =>
    element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
  )).toBe(true)

  const suggestion = panel.getByRole("button", { name: /Demo PM is now the Delivery Coordinator/ })
  await expect(suggestion).toBeVisible()
  expect(await suggestion.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)

  const firstReply = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/ai/chat"),
  )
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

  const currentGraph = await page.evaluate(() => window.__octopusCanvas!.snapshot())
  const graphUrl = page.url()
  const evidenceButton = answer.getByRole("button", { name: "Show on graph" })
  await evidenceButton.click()
  await expect(page.getByRole("application", { name: "Graph of answer evidence" })).toBeVisible()
  await page.waitForFunction((id) => {
    const graph = window.__octopusCanvas?.snapshot()
    return graph?.nodeIds.length === 2 && graph.edgeIds.length === 1 && graph.highlighted.includes(id!)
  }, citationId)
  await page.getByRole("button", { name: "Back to graph" }).click()
  await expect(page).toHaveURL(graphUrl)
  await expect(evidenceButton).toBeFocused()
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot())).toEqual(currentGraph)

  await panel.getByRole("textbox", { name: "Message" }).fill("And how are they connected to Demo FDE B?")
  await panel.getByRole("button", { name: "Send" }).click()
  await expect(answer.getByText("Asked about Demo PM")).toBeVisible()
  await expect(answer.getByText(/Demo PM .* Demo FDE A/).first()).toBeVisible()
  await expect(answer.getByText(/Demo FDE A .* Demo FDE B/).first()).toBeVisible()
  await answer.getByRole("button", { name: "Show on graph" }).click()
  await page.waitForFunction(() => {
    const graph = window.__octopusCanvas?.snapshot()
    return graph?.nodeIds.length === 3 && graph.edgeIds.length === 2 && graph.highlighted.length === 5
  })
  await page.getByRole("button", { name: "Back to graph" }).click()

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

  const longText = "LongUnbrokenGraphReference".repeat(20)
  const result = await (await firstReply).json()
  result.answer.summary = longText
  result.answer.findings[0].statement = longText
  result.answer.findings[0].citations[0].label = longText
  await page.route("**/ai/chat", (route) => route.fulfill({ json: result }))
  await page.getByRole("textbox", { name: "Message" }).fill(`Who leads Education Ontology?\n${longText}`)
  await page.getByRole("button", { name: "Send" }).click()
  await expect(answer.getByRole("link", { name: longText })).toBeVisible()

  const content = panel.getByRole("log").locator("..")
  const assertContentFits = () => expect.poll(() =>
    content.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true)
  await assertContentFits()

  await page.setViewportSize({ width: 320, height: 844 })
  await expect(handle).toBeHidden()
  await expect(answer.getByRole("link", { name: longText })).toBeVisible()
  await assertContentFits()
  await answer.getByRole("button", { name: "Show on graph" }).click()
  await expect(panel).toBeHidden()
  await expect(page.getByRole("application", { name: "Graph of answer evidence" })).toBeVisible()
  await page.getByRole("button", { name: "Back to graph" }).click()
  await expect(panel).toBeVisible()
  await expect(answer.getByRole("link", { name: longText })).toBeVisible()
})
