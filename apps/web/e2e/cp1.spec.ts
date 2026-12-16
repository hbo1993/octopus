import { expect, test, type Page } from "@playwright/test"

// Synthetic users only. The mock IdP accepts any username; email becomes <username>@synthetic.test.
async function signIn(page: Page, username: string) {
  await page.goto("/")
  await page.waitForURL(/localhost:8080\/default\/authorize/)
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL(/localhost:5173/)
}

test("user signs in, creates a workspace and sees it in the switcher", async ({ page }) => {
  const user = `alice-${Date.now()}`
  const name = `Demo Engagement ${Date.now()}`
  await signIn(page, user)

  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill(name)
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Skip" }).click()

  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}\//)
  await expect(page.getByText(name).first()).toBeVisible()
  await expect(page.getByText(/synthetic/i).first()).toBeVisible()
})

test("a second user cannot open the first user's workspace", async ({ browser }) => {
  const ownerCtx = await browser.newContext()
  const owner = await ownerCtx.newPage()
  await signIn(owner, `owner-${Date.now()}`)
  await owner.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await owner.getByLabel(/name/i).fill(`Private ${Date.now()}`)
  await owner.getByRole("button", { name: "Next" }).click()
  await owner.getByRole("button", { name: "Skip" }).click()
  await expect(owner).toHaveURL(/\/w\/[0-9a-f-]{36}\//)
  const workspaceUrl = owner.url()

  const otherCtx = await browser.newContext()
  const other = await otherCtx.newPage()
  await signIn(other, `mallory-${Date.now()}`)
  await other.goto(workspaceUrl)
  await expect(other.getByText(/not found|doesn.t exist|no access/i).first()).toBeVisible()

  const status = await other.evaluate(async (url) => {
    const id = new URL(url).pathname.split("/")[2]
    return (await fetch(`/api/v1/workspaces/${id}`)).status
  }, workspaceUrl)
  expect(status).toBe(404)

  await ownerCtx.close()
  await otherCtx.close()
})
