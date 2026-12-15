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
  await expect(page.getByText(/Claude available \(opt in below\)|Local fake provider/)).toBeVisible()
  const follow = panel.getByRole("switch", { name: "Follow answers on graph" })
  await expect(follow).toBeChecked()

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
  await expect(answer.getByText(/Education Ontology led by Demo PM/)).toHaveCount(1)
  await expect(answer).not.toContainText("The workspace graph records")
  const evidenceFrame = page.locator("[data-ai-graph-frame]")
  await expect(evidenceFrame).toBeVisible()
  await expect(evidenceFrame).toHaveCSS("background-image", /linear-gradient/)
  await expect(evidenceFrame).toHaveCSS("pointer-events", "none")
  const citationId = new URL((await citation.getAttribute("href"))!, baseURL).searchParams.get("citation")
  expect(citationId).toBeTruthy()
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot().highlighted)).toContain(citationId)
  await citation.click()
  await expect(page).toHaveURL(/\/graph\?.*citation=/)
  await page.waitForFunction((id) => {
    const canvas = (window as unknown as {
      __octopusCanvas?: { snapshot: () => { highlighted: string[] } }
    }).__octopusCanvas
    return typeof id === "string" && canvas?.snapshot().highlighted.includes(id)
  }, citationId)

  const graphUrl = page.url()
  await panel.getByRole("textbox", { name: "Message" }).fill("And how are they connected to Demo FDE B?")
  await panel.getByRole("button", { name: "Send" }).click()
  await expect(answer.getByText("Asked about Demo PM")).toBeVisible()
  await expect(answer.getByText(/Demo PM .* Demo FDE A/).first()).toBeVisible()
  await expect(answer.getByText(/Demo FDE A .* Demo FDE B/).first()).toBeVisible()
  await expect(page).toHaveURL(graphUrl)
  await expect(page.getByRole("application", { name: /Graph of Education Ontology/ })).toBeVisible()
  await expect(evidenceFrame).toBeVisible()
  await expect(answer).not.toContainText("possible connection")
  await expect(answer.getByRole("button", { name: "Show on graph" })).toHaveCount(0)
  const connection = answer.getByRole("link", { name: /Demo FDE A .* Demo FDE B/ })
  const edgeId = new URL((await connection.getAttribute("href"))!, baseURL).searchParams.get("citation")
  await page.waitForFunction(() => {
    const graph = window.__octopusCanvas?.snapshot()
    return graph && graph.nodeIds.length > 3 && graph.edgeIds.length > 2
  })
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot().highlighted)).toContain(edgeId)

  await follow.click()
  await expect(follow).not.toBeChecked()
  const frozenGraph = await page.evaluate(() => window.__octopusCanvas!.snapshot())
  await panel.getByRole("textbox", { name: "Message" }).fill("Who leads Service Knowledge Assistant?")
  await panel.getByRole("button", { name: "Send" }).click()
  await expect(answer.getByText(/Service Knowledge Assistant led by Demo PM/).first()).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot())).toEqual(frozenGraph)
  await expect(page).toHaveURL(graphUrl)

  await page.getByRole("button", { name: "Graph layout: Free layout" }).click()
  await page.getByRole("menuitemradio", { name: "By group" }).click()
  const grouped = page.getByRole("region", { name: "Graph grouped by membership" })
  const citedNode = grouped.getByRole("button", { name: "Demo FDE A Person", exact: true })
  await expect(citedNode).toHaveClass(/ring-primary/)
  await citedNode.click()
  const inspector = page.getByRole("complementary", { name: "Demo FDE A" })
  await expect(inspector).toBeVisible()
  await inspector.getByRole("button", { name: "Expand", exact: true }).click()
  await expect(page.getByText(/Expanded Demo FDE A/)).toBeAttached()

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
  result.answer.summary = ""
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
  await expect(panel).toBeVisible()
  await expect(answer.getByRole("link", { name: longText })).toBeVisible()
  await page.unrouteAll({ behavior: "wait" })
  await page.reload()
  await page.getByRole("button", { name: "Octopus AI", exact: true }).click()
  await expect(follow).not.toBeChecked()
})
