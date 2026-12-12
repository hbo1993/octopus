import { expect, type Page } from "@playwright/test"

export async function clickGraphNode(page: Page, id: string) {
  const inspector = page.getByRole("button", { name: "Close inspector" })
  await expect(async () => {
    // Read coordinates again if the canvas is still finishing its layout.
    const point = await page.evaluate((nodeId) => window.__octopusCanvas?.screenPositionOf(nodeId), id)
    expect(point).toBeTruthy()
    if (!point) return
    await page.mouse.click(point.x, point.y)
    const selection = await page.evaluate(() => window.__octopusCanvas?.snapshot().selection)
    if (!selection?.includes(id) && await inspector.isVisible()) await inspector.click()
    expect(selection).toContain(id)
    expect(await inspector.isVisible()).toBe(true)
  }).toPass({ timeout: 5000 })
}

export async function openGraphRelationship(page: Page, announcement: string) {
  const graph = page.getByRole("application")
  const live = page.getByTestId("graph-live")
  await graph.focus()
  const prefix = `${announcement}, `
  const count = () => page.evaluate(() => window.__octopusCanvas?.snapshot().edgeIds.length ?? 0)
  await expect.poll(count).toBeGreaterThan(0)
  const relationships = await count()
  for (let step = 0; step < relationships; step += 1) {
    await graph.press("]")
    if ((await live.textContent())?.startsWith(prefix)) {
      await graph.press("Shift+Enter")
      return
    }
  }
  throw new Error(`Relationship not found in graph: ${announcement}`)
}
