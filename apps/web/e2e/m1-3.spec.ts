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

async function defineNodeType(page: Page, workspaceId: string, label: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: "New node type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill(label)
  await dialog.getByRole("button", { name: "Create node type" }).click()
  await expect(dialog).toBeHidden()
}

async function addDateProperty(page: Page, workspaceId: string, typeLabel: string, label: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  const toggle = page.getByRole("button", { name: new RegExp(`^(Show|Hide) properties of ${typeLabel}$`) })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click()
  await page.getByRole("button", { name: `Add property to ${typeLabel}` }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill(label)
  await dialog.getByRole("combobox", { name: "Data type" }).click()
  await page.getByRole("option", { name: "Date", exact: true }).click()
  await dialog.getByRole("button", { name: "Add property" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("list", { name: `Properties of ${typeLabel}` }).getByText(label, { exact: true })).toBeVisible()
}

/** Admin: "Contributes to", Person -> Project only. */
async function defineContributesTo(page: Page, workspaceId: string) {
  await page.goto(`/w/${workspaceId}/admin/relationship-types`)
  await page.getByRole("button", { name: "New relationship type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill("Contributes to")
  await dialog.getByLabel("Forward label").fill("contributes to")
  await dialog.getByLabel("Inverse label").fill("has contributor")
  for (const [group, type] of [
    ["Source types", "Person"],
    ["Target types", "Project"],
  ] as const) {
    const fieldset = dialog.getByRole("group", { name: group })
    await fieldset.getByLabel("Any type").setChecked(false)
    await fieldset.getByLabel(type, { exact: true }).check()
  }
  await dialog.getByRole("button", { name: "Create relationship type" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText("Contributes to", { exact: true }).first()).toBeVisible()
}

/** Opens New entity and fills type, name and aliases; the caller presses Save. */
async function fillNewEntity(page: Page, workspaceId: string, typeLabel: string, displayName: string, aliases: string[] = []) {
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("button", { name: "New entity" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Type" }).click()
  await page.getByRole("option", { name: typeLabel, exact: true }).click()
  await dialog.getByLabel("Display name").fill(displayName)
  for (const alias of aliases) {
    await dialog.getByLabel("Add alias").fill(alias)
    await dialog.getByLabel("Add alias").press("Enter")
    await expect(dialog.getByRole("list", { name: "Aliases" }).getByRole("listitem", { name: alias })).toBeVisible()
  }
  return dialog
}

async function waitForEntityPage(page: Page, displayName: string): Promise<string> {
  await expect(page).toHaveURL(/\/entities\/[0-9a-f-]{36}/)
  await expect(page.getByRole("heading", { name: displayName, exact: true })).toBeVisible()
  return new URL(page.url()).pathname.split("/").pop()!
}

async function createEntity(page: Page, workspaceId: string, typeLabel: string, displayName: string, aliases: string[] = []) {
  const dialog = await fillNewEntity(page, workspaceId, typeLabel, displayName, aliases)
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  return waitForEntityPage(page, displayName)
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

test("M1.3: duplicate warning, Internal Only, archive cascade, delete preview, table view and viewer restrictions", async ({ browser }) => {
  test.setTimeout(120_000)
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`
  const admin = await newUser(browser, `admin13-${stamp}`)
  const editor = await newUser(browser, `editor13-${stamp}`)
  const viewer = await newUser(browser, `viewer13-${stamp}`)

  // Setup: the admin configures Person and Project (Project is an ordinary type, W03) and "contributes to".
  const workspaceId = await createWorkspace(admin.page, `M1.3 Entities ${stamp}`)
  await defineNodeType(admin.page, workspaceId, "Person")
  await defineNodeType(admin.page, workspaceId, "Project")
  await addDateProperty(admin.page, workspaceId, "Project", "Budget available until")
  await defineContributesTo(admin.page, workspaceId)
  await addMember(admin.page, workspaceId, editor.email, "Editor")
  await addMember(admin.page, workspaceId, viewer.email, "Viewer")

  const page = editor.page
  const projectName = "Education Ontology"
  const projectId = await createEntity(page, workspaceId, "Project", projectName)

  // Duplicate warning (G11): a case variant of an existing name is flagged with a link; Create anyway proceeds.
  const pmId = await createEntity(page, workspaceId, "Person", "Demo PM", ["D. PM"])
  await expect(page.getByText("D. PM", { exact: true })).toBeVisible()
  const dialog = await fillNewEntity(page, workspaceId, "Person", "demo pm")
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  const warning = dialog.getByRole("alert").filter({ hasText: "Possible duplicate" })
  await expect(warning).toBeVisible()
  const candidate = warning.getByRole("link", { name: "Demo PM (opens in new tab)", exact: true })
  await expect(candidate).toBeVisible()
  expect(await candidate.getAttribute("href")).toBe(`/w/${workspaceId}/entities/${pmId}`)
  await warning.getByRole("button", { name: "Create anyway" }).click()
  const dupId = await waitForEntityPage(page, "demo pm")
  expect(dupId).not.toBe(pmId)

  await page.goto(`/w/${workspaceId}/entities`)
  const list = page.getByRole("table", { name: "Entities" })
  await expect(list.getByRole("link", { name: "Demo PM", exact: true })).toBeVisible()
  await expect(list.getByRole("link", { name: "demo pm", exact: true })).toBeVisible()
  await expect(list.getByRole("link", { name: /^demo pm$/i })).toHaveCount(2)

  // Internal Only (ADR-0002): the editor marks Demo PM; the tag shows on the page and in the list.
  await page.goto(`/w/${workspaceId}/entities/${pmId}`)
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await page.getByLabel("Internal only", { exact: true }).check()
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible()
  await expect(page.locator('[data-slot="internal-only-tag"]')).toBeVisible()
  await page.goto(`/w/${workspaceId}/entities`)
  const pmRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Demo PM", exact: true }) })
  const dupRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "demo pm", exact: true }) })
  await expect(pmRow.locator('[data-slot="internal-only-tag"]')).toBeVisible()
  await expect(dupRow.locator('[data-slot="internal-only-tag"]')).toHaveCount(0)

  // Archive cascade (G01): the dialog states the server count; the project loses the relationship until restore.
  await connectFromEntityPage(page, workspaceId, pmId, "Demo PM", projectName, `Demo PM contributes to ${projectName}`)
  await page.goto(`/w/${workspaceId}/entities/${projectId}`)
  const contributors = page.getByRole("group", { name: "has contributor", exact: true })
  await expect(contributors.getByRole("link", { name: "Demo PM", exact: true })).toBeVisible()
  await page.goto(`/w/${workspaceId}/entities/${pmId}`)
  await page.getByRole("button", { name: "Archive", exact: true }).click()
  const archiveDialog = page.getByRole("alertdialog")
  await expect(archiveDialog.getByRole("heading", { name: "Archive Demo PM and its 1 relationship?" })).toBeVisible()
  await archiveDialog.getByRole("button", { name: "Archive", exact: true }).click()
  await expect(archiveDialog).toBeHidden()
  await page.goto(`/w/${workspaceId}/entities/${projectId}`)
  await expect(page.getByRole("heading", { name: projectName })).toBeVisible()
  await expect(contributors).toHaveCount(0)
  await page.goto(`/w/${workspaceId}/entities/${pmId}`)
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toBeHidden()
  await page.goto(`/w/${workspaceId}/entities/${projectId}`)
  await expect(contributors.getByRole("link", { name: "Demo PM", exact: true })).toBeVisible()

  // Delete (G01): the preview lists the duplicate's relationships and the button names the count.
  await connectFromEntityPage(page, workspaceId, dupId, "demo pm", projectName, `demo pm contributes to ${projectName}`)
  await page.goto(`/w/${workspaceId}/entities/${dupId}`)
  await page.getByRole("button", { name: "Delete", exact: true }).click()
  const deleteDialog = page.getByRole("alertdialog")
  await expect(deleteDialog.getByText(`contributes to ${projectName}`, { exact: true })).toBeVisible()
  await deleteDialog.getByRole("button", { name: "Delete entity and 1 relationship" }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/entities$`))
  await page.goto(`/w/${workspaceId}/entities/${dupId}`)
  await expect(page.getByRole("heading", { name: /not found/i })).toBeVisible()
  await page.goto(`/w/${workspaceId}/entities/${projectId}`)
  await expect(contributors.getByRole("link", { name: "Demo PM", exact: true })).toBeVisible()
  await expect(contributors.getByRole("link", { name: "demo pm", exact: true })).toHaveCount(0)

  // Table view: selecting type Project adds its property columns; a missing value reads Unknown.
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("combobox", { name: "Type", exact: true }).click()
  await page.getByRole("option", { name: "Project", exact: true }).click()
  const table = page.getByRole("table", { name: "Entities of type Project" })
  await expect(table.getByRole("columnheader", { name: "Budget available until" })).toBeVisible()
  const projectRow = table.getByRole("row").filter({ has: page.getByRole("link", { name: projectName, exact: true }) })
  await expect(projectRow.getByText("Unknown")).toBeVisible()

  // Viewer: same knowledge, no Archive, Delete or New entity; a forced delete is a 403 role check.
  const v = viewer.page
  await v.goto(`/w/${workspaceId}/entities`)
  await expect(v.getByRole("link", { name: "Demo PM", exact: true })).toBeVisible()
  await expect(v.getByRole("button", { name: "New entity" })).toHaveCount(0)
  await v.goto(`/w/${workspaceId}/entities/${pmId}`)
  await expect(v.getByRole("heading", { name: "Demo PM", exact: true })).toBeVisible()
  // The page header's own tag (Demo PM's relationship rows carry "Internal only (from a connected entity)" too).
  await expect(v.locator('header [data-slot="internal-only-tag"]')).toBeVisible()
  await expect(v.locator('header [data-slot="internal-only-tag"]')).toHaveText("⊘Internal only")
  await expect(v.getByRole("button", { name: "Archive", exact: true })).toHaveCount(0)
  await expect(v.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0)
  const forced = await v.evaluate(
    async ({ workspaceId, pmId }) => {
      const me = await (await fetch("/api/v1/me", { credentials: "include" })).json()
      const base = `/api/v1/workspaces/${workspaceId}/nodes/${pmId}`
      const impact = await (await fetch(`${base}/impact`, { credentials: "include" })).json()
      const node = await (await fetch(base, { credentials: "include" })).json()
      const res = await fetch(`${base}/delete`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-Octopus-CSRF": me.csrf_token, "If-Match": `"${node.version}"` },
        body: JSON.stringify({ confirm_fingerprint: impact.fingerprint }),
      })
      return { status: res.status, type: (await res.json()).type }
    },
    { workspaceId, pmId },
  )
  expect(forced).toEqual({ status: 403, type: "forbidden_action" })
  await v.goto(`/w/${workspaceId}/entities/${pmId}`)
  await expect(v.getByRole("heading", { name: "Demo PM", exact: true })).toBeVisible()

  await admin.context.close()
  await editor.context.close()
  await viewer.context.close()
})
