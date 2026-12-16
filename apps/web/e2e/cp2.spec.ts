import { expect, test, type Browser, type Page } from "@playwright/test"

// Synthetic users and names only. The mock IdP accepts any username; email becomes <username>@synthetic.test.
async function signIn(page: Page, username: string) {
  await page.goto("/")
  await page.waitForURL(/localhost:8080\/default\/authorize/)
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL(/localhost:5173/)
}

async function newUser(browser: Browser, username: string) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signIn(page, username)
  return { context, page, email: `${username}@synthetic.test` }
}

async function createWorkspace(page: Page, name: string): Promise<string> {
  await page.getByRole("button", { name: /create workspace|new workspace/i }).first().click()
  await page.getByLabel(/name/i).fill(name)
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Skip" }).click()
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}\//)
  return new URL(page.url()).pathname.split("/")[2]
}

async function definePersonType(page: Page, workspaceId: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: "New node type" }).first().click()
  const typeDialog = page.getByRole("dialog")
  await typeDialog.getByLabel("Label", { exact: true }).fill("Person")
  await typeDialog.getByRole("button", { name: "Create node type" }).click()
  await expect(typeDialog).toBeHidden()

  const toggle = page.getByRole("button", { name: "Show properties of Person" })
  if (await toggle.isVisible()) await toggle.click()

  // seniority: single_select, required
  await page.getByRole("button", { name: "Add property to Person" }).click()
  let dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill("Seniority")
  await dialog.getByRole("combobox", { name: "Data type" }).click()
  await page.getByRole("option", { name: "Single select" }).click()
  const optionInput = dialog.getByPlaceholder("Add an option")
  for (const option of ["Junior", "Senior"]) {
    await optionInput.fill(option)
    await optionInput.press("Enter")
  }
  await dialog.getByLabel("Required for complete").check()
  await dialog.getByRole("button", { name: "Add property" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("list", { name: "Properties of Person" }).getByText("Seniority", { exact: true })).toBeVisible()

  // email: url
  await page.getByRole("button", { name: "Add property to Person" }).click()
  dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill("Email")
  await expect(dialog.getByLabel("Key", { exact: true })).toHaveCount(0)
  await dialog.getByRole("combobox", { name: "Data type" }).click()
  await page.getByRole("option", { name: "URL", exact: true }).click()
  await dialog.getByRole("button", { name: "Add property" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("list", { name: "Properties of Person" }).getByText("Email", { exact: true })).toBeVisible()
}

async function addMember(page: Page, workspaceId: string, email: string, role: "Viewer" | "Editor") {
  await page.goto(`/w/${workspaceId}/admin/members`)
  await page.getByRole("button", { name: "Add member" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Email").fill(email)
  await dialog.getByRole("combobox", { name: "Role" }).click()
  await page.getByRole("option", { name: role, exact: true }).click()
  await dialog.getByLabel("Reason").fill("Synthetic e2e access")
  await dialog.getByRole("button", { name: "Add member" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(email).first()).toBeVisible()
}

async function createEntity(page: Page, workspaceId: string, displayName: string, seniority?: string) {
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("button", { name: "New entity" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Type" }).click()
  await page.getByRole("option", { name: "Person" }).click()
  await dialog.getByLabel("Display name").fill(displayName)
  if (seniority) await dialog.getByRole("combobox", { name: "Seniority", exact: true }).selectOption({ label: seniority })
  // M1.2 (S01): an active Save needs the required Seniority; without it the entity is saved as a draft.
  await dialog.getByRole("button", { name: seniority ? "Save" : "Save as draft", exact: true }).click()
  await expect(page).toHaveURL(/\/entities\/[0-9a-f-]{36}/)
  await expect(page.getByRole("heading", { name: displayName })).toBeVisible()
}

test("admin defines Person type with properties, editor creates and edits an entity", async ({ browser }) => {
  const stamp = Date.now()
  const bobName = `bob-${stamp}`
  const bob = await newUser(browser, bobName) // bob must have signed in once before being added
  const alice = await newUser(browser, `alice-${stamp}`)

  const workspaceId = await createWorkspace(alice.page, `Demo Engagement ${stamp}`)
  await definePersonType(alice.page, workspaceId)
  await addMember(alice.page, workspaceId, bob.email, "Editor")

  const page = bob.page
  const entityName = `Demo FDE A ${stamp}`
  await createEntity(page, workspaceId, entityName)
  await expect(page.getByText("Incomplete").first()).toBeVisible()

  // Fill the required property: no longer incomplete.
  await page.getByRole("button", { name: "Edit" }).click()
  await page.getByRole("combobox", { name: "Seniority", exact: true }).selectOption({ label: "Junior" })
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible()
  await expect(page.getByText("Junior").first()).toBeVisible()
  await expect(page.getByText("Incomplete")).toHaveCount(0)

  // Edit the value.
  await page.getByRole("button", { name: "Edit" }).click()
  await page.getByRole("combobox", { name: "Seniority", exact: true }).selectOption({ label: "Senior" })
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible()
  await expect(page.getByText("Senior").first()).toBeVisible()
  await expect(page.getByText("Incomplete")).toHaveCount(0)

  // Archive.
  await page.getByRole("button", { name: "Archive" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Archive" }).click()
  await expect(page.getByText("Archived").first()).toBeVisible()
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0)

  await alice.context.close()
  await bob.context.close()
})

test("viewer cannot edit entity", async ({ browser }) => {
  const stamp = Date.now()
  const viewer = await newUser(browser, `viewer-${stamp}`)
  const alice = await newUser(browser, `alice-${stamp}`)

  const workspaceId = await createWorkspace(alice.page, `Viewer Check ${stamp}`)
  await definePersonType(alice.page, workspaceId)
  await createEntity(alice.page, workspaceId, `Demo FDE B ${stamp}`, "Junior")
  const entityUrl = alice.page.url()
  const nodeId = new URL(entityUrl).pathname.split("/").pop()!
  await addMember(alice.page, workspaceId, viewer.email, "Viewer")

  const page = viewer.page
  await page.goto(entityUrl)
  await expect(page.getByRole("heading", { name: `Demo FDE B ${stamp}` })).toBeVisible()
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Archive" })).toHaveCount(0)

  // Forced PATCH with the viewer's own CSRF token and a current version: the 403 is the role check.
  const status = await page.evaluate(
    async ({ workspaceId, nodeId }) => {
      const me = await (await fetch("/api/v1/me", { credentials: "include" })).json()
      const base = `/api/v1/workspaces/${workspaceId}/nodes/${nodeId}`
      const current = await (await fetch(base, { credentials: "include" })).json()
      const res = await fetch(base, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "If-Match": `"${current.version}"`,
          "X-Octopus-CSRF": me.csrf_token,
        },
        body: JSON.stringify({ display_name: "Tampered" }),
      })
      return res.status
    },
    { workspaceId, nodeId },
  )
  expect(status).toBe(403)

  await page.reload()
  await expect(page.getByRole("heading", { name: `Demo FDE B ${stamp}` })).toBeVisible()

  await alice.context.close()
  await viewer.context.close()
})

test("foreign entity URL is not found", async ({ browser }) => {
  const stamp = Date.now()
  const alice = await newUser(browser, `alice-${stamp}`)
  const mallory = await newUser(browser, `mallory-${stamp}`)

  const workspaceId = await createWorkspace(alice.page, `Private ${stamp}`)
  await definePersonType(alice.page, workspaceId)
  await createEntity(alice.page, workspaceId, `Demo FDE C ${stamp}`)
  const entityUrl = alice.page.url()
  const nodeId = new URL(entityUrl).pathname.split("/").pop()!

  await mallory.page.goto(entityUrl)
  await expect(mallory.page.getByText(/not found/i).first()).toBeVisible()
  await expect(mallory.page.getByText(`Demo FDE C ${stamp}`)).toHaveCount(0)

  const status = await mallory.page.evaluate(
    async ({ workspaceId, nodeId }) =>
      (await fetch(`/api/v1/workspaces/${workspaceId}/nodes/${nodeId}`, { credentials: "include" })).status,
    { workspaceId, nodeId },
  )
  expect(status).toBe(404)

  await alice.context.close()
  await mallory.context.close()
})
