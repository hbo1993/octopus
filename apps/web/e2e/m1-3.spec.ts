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
  await page.getByRole("button", { name: /^create/i }).last().click()
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}\//)
  return new URL(page.url()).pathname.split("/")[2]
}

async function defineSimplePersonType(page: Page, workspaceId: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: "New node type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill("Person")
  await dialog.getByRole("button", { name: "Create node type" }).click()
  await expect(dialog).toBeHidden()
}

async function defineLeadsType(page: Page, workspaceId: string) {
  await page.goto(`/w/${workspaceId}/admin/relationship-types`)
  await page.getByRole("button", { name: "New relationship type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill("Leads")
  await dialog.getByLabel("Forward label").fill("leads")
  await dialog.getByLabel("Inverse label").fill("led by")
  // Both endpoints open to any node type (Person is the only type in this workspace).
  await dialog.getByRole("group", { name: "Source types" }).getByLabel("Any type").check()
  await dialog.getByRole("group", { name: "Target types" }).getByLabel("Any type").check()
  await dialog.getByRole("button", { name: "Create relationship type" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText("Leads", { exact: true }).first()).toBeVisible()
}

async function createPerson(page: Page, workspaceId: string, displayName: string): Promise<string> {
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("button", { name: "New entity" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Type" }).click()
  await page.getByRole("option", { name: "Person" }).click()
  await dialog.getByLabel("Display name").fill(displayName)
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page).toHaveURL(/\/entities\/[0-9a-f-]{36}/)
  await expect(page.getByRole("heading", { name: displayName })).toBeVisible()
  return new URL(page.url()).pathname.split("/").pop()!
}

/** From an entity page: Connect -> search target -> pick the sentence -> Connect. */
async function connectFromEntityPage(page: Page, workspaceId: string, fromId: string, from: string, to: string, sentence: string) {
  await page.goto(`/w/${workspaceId}/entities/${fromId}`)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await pickTargetAndConnect(page, from, to, sentence)
}

async function pickTargetAndConnect(page: Page, from: string, to: string, sentence: string) {
  const dialog = page.getByRole("dialog", { name: `Connect ${from}` })
  await dialog.getByLabel("Connect to").fill(to)
  await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: new RegExp(to) }).click()
  await dialog.getByRole("radio", { name: sentence }).check()
  await dialog.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(dialog).toBeHidden()
}

test("archive cascades to relationships and restore brings them back; delete previews and removes the entity", async ({ browser }) => {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`
  const alice = await newUser(browser, `alice-m13-${stamp}`)
  const workspaceId = await createWorkspace(alice.page, `M1.3 ${stamp}`)
  await defineSimplePersonType(alice.page, workspaceId)
  await defineLeadsType(alice.page, workspaceId)
  const page = alice.page
  const ada = `Ada ${stamp}`
  const ben = `Ben ${stamp}`
  const cy = `Cy ${stamp}`
  const adaId = await createPerson(page, workspaceId, ada)
  const benId = await createPerson(page, workspaceId, ben)
  await createPerson(page, workspaceId, cy)
  await connectFromEntityPage(page, workspaceId, adaId, ada, ben, `${ada} leads ${ben}`)
  await connectFromEntityPage(page, workspaceId, adaId, ada, cy, `${ada} leads ${cy}`)

  // Archive: the dialog states the server's cascade count.
  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await page.getByRole("button", { name: "Archive", exact: true }).click()
  const archiveDialog = page.getByRole("alertdialog")
  await expect(archiveDialog.getByRole("heading", { name: `Archive ${ada} and its 2 relationships?` })).toBeVisible()
  await archiveDialog.getByRole("button", { name: "Archive", exact: true }).click()
  await expect(archiveDialog).toBeHidden()
  await expect(page.getByText("This entity is archived and read-only.", { exact: false })).toBeVisible()

  await page.goto(`/w/${workspaceId}/entities/${benId}`)
  await expect(page.getByRole("heading", { name: ben })).toBeVisible()
  await expect(page.getByRole("group", { name: "led by", exact: true })).toHaveCount(0)

  // Restore brings the relationships of its batch back.
  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toBeHidden()
  await page.goto(`/w/${workspaceId}/entities/${benId}`)
  await expect(page.getByRole("group", { name: "led by", exact: true }).getByRole("link", { name: ada, exact: true })).toBeVisible()

  // Delete: preview lists the relationships, Cancel has focus, the keyboard confirms.
  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  const deleteDialog = page.getByRole("alertdialog")
  await expect(deleteDialog.getByText(`leads ${ben}`, { exact: true })).toBeVisible()
  await expect(deleteDialog.getByText(`leads ${cy}`, { exact: true })).toBeVisible()
  await expect(deleteDialog.getByText("Evidence: none recorded")).toBeVisible()
  await expect(deleteDialog.getByRole("button", { name: "Cancel" })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(deleteDialog.getByRole("button", { name: "Delete entity and 2 relationships" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/entities$`))

  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible()
  await page.goto(`/w/${workspaceId}/entities/${benId}`)
  await expect(page.getByRole("heading", { name: ben })).toBeVisible()
  await expect(page.getByRole("group", { name: "led by", exact: true })).toHaveCount(0)

  await alice.context.close()
})
