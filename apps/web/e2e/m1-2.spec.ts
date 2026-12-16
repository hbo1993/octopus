import { expect, test, type Browser, type Page } from "@playwright/test"

// M1.2 ontology core (S01): explicit Save vs Save as draft, the money widget, and node type icons.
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

/** Admin: type "Initiative" with a required money property `budget` limited to CHF and EUR. */
async function defineInitiativeType(page: Page, workspaceId: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: "New node type" }).first().click()
  const typeDialog = page.getByRole("dialog")
  await typeDialog.getByLabel("Label", { exact: true }).fill("Initiative")
  await typeDialog.getByRole("button", { name: "Create node type" }).click()
  await expect(typeDialog).toBeHidden()

  const toggle = page.getByRole("button", { name: "Show properties of Initiative" })
  if (await toggle.isVisible()) await toggle.click()

  await page.getByRole("button", { name: "Add property to Initiative" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill("Budget")
  await dialog.getByRole("combobox", { name: "Data type" }).click()
  await page.getByRole("option", { name: "Money", exact: true }).click()
  for (const code of ["CHF", "EUR"]) {
    await dialog.getByLabel("Add currency").selectOption(code)
    await dialog.getByRole("button", { name: "Add", exact: true }).click()
  }
  await dialog.getByLabel("Required for complete").check()
  await dialog.getByRole("button", { name: "Add property" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("list", { name: "Properties of Initiative" }).getByText("Budget", { exact: true })).toBeVisible()
}

async function setTypeIcon(page: Page, workspaceId: string, typeLabel: string, iconName: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: `Edit ${typeLabel}` }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: /^Icon:/ }).click()
  await dialog.getByPlaceholder("Search icons").fill(iconName)
  await dialog.getByRole("option", { name: iconName, exact: true }).click()
  await dialog.getByRole("button", { name: "Save changes" }).click()
  await expect(dialog).toBeHidden()
}

test("active save needs required values; save as draft does not; icons show on lists, pages and the graph", async ({ browser }) => {
  const stamp = Date.now()
  const editor = await newUser(browser, `ed-${stamp}`)
  const viewer = await newUser(browser, `view-${stamp}`)
  const admin = await newUser(browser, `admin-${stamp}`)

  const workspaceId = await createWorkspace(admin.page, `M1.2 Ontology ${stamp}`)
  await defineInitiativeType(admin.page, workspaceId)
  await setTypeIcon(admin.page, workspaceId, "Initiative", "Briefcase")
  await addMember(admin.page, workspaceId, editor.email, "Editor")
  await addMember(admin.page, workspaceId, viewer.email, "Viewer")

  // Editor: Save without the required budget is rejected inline; the input is kept.
  const page = editor.page
  const name = `Synthetic Initiative ${stamp}`
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("button", { name: "New entity" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Type" }).click()
  await page.getByRole("option", { name: "Initiative" }).click()
  await dialog.getByLabel("Display name").fill(name)
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(dialog.getByText("Budget is required for an active record. Fill it in or save as draft.")).toBeVisible()
  await expect(dialog.getByLabel("Display name")).toHaveValue(name)

  // Save as draft creates it, flagged as a draft that still needs the budget.
  await dialog.getByRole("button", { name: "Save as draft", exact: true }).click()
  await expect(page).toHaveURL(/\/entities\/[0-9a-f-]{36}/)
  const entityUrl = page.url()
  const nodeId = new URL(entityUrl).pathname.split("/").pop()!
  await expect(page.getByRole("heading", { name })).toBeVisible()
  await expect(page.getByText("Draft", { exact: true })).toBeVisible()
  await expect(page.getByText("Incomplete: still needs Budget.")).toBeVisible()
  await expect(page.locator('header [data-icon="briefcase"]')).toBeVisible()

  // Filling the budget and saving makes it active: the draft badge and the banner clear.
  await page.getByRole("button", { name: "Edit" }).click()
  await page.getByRole("textbox", { name: "Budget" }).fill("1250000")
  await page.getByRole("combobox", { name: "Currency of Budget" }).selectOption("CHF")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible()
  await expect(page.getByText("1,250,000.00 CHF")).toBeVisible()
  await expect(page.getByText("Draft", { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Incomplete/)).toHaveCount(0)

  // The entity list shows the type icon.
  await page.goto(`/w/${workspaceId}/entities`)
  const row = page.getByRole("row", { name: new RegExp(name) })
  await expect(row.locator('[data-icon="briefcase"]')).toBeVisible()

  // Graph: the node's icon is drawn from the same-origin generated SVG (ruling R5: assert the request).
  const iconResponse = page.waitForResponse((r) => /\/graph-icons\/briefcase-(light|dark)\.svg$/.test(new URL(r.url()).pathname))
  await page.goto(`/w/${workspaceId}/graph?focus=${nodeId}`)
  expect((await iconResponse).status()).toBe(200)

  // Viewer: no create button, and a forced create is a 403 role check.
  await viewer.page.goto(`/w/${workspaceId}/entities`)
  await expect(viewer.page.getByRole("link", { name })).toBeVisible()
  await expect(viewer.page.getByRole("button", { name: "New entity" })).toHaveCount(0)
  const status = await viewer.page.evaluate(async (workspaceId) => {
    const me = await (await fetch("/api/v1/me", { credentials: "include" })).json()
    const res = await fetch(`/api/v1/workspaces/${workspaceId}/nodes`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-Octopus-CSRF": me.csrf_token },
      body: JSON.stringify({ node_type_key: "initiative", display_name: "Tampered", properties: {}, mode: "draft" }),
    })
    return res.status
  }, workspaceId)
  expect(status).toBe(403)

  await admin.context.close()
  await editor.context.close()
  await viewer.context.close()
})
