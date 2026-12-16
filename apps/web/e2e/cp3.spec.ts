import { expect, test, type Browser, type Page } from "@playwright/test"

import { clickGraphNode, openGraphRelationship } from "./graph-helpers"

// Synthetic users and names only. The mock IdP accepts any username; email becomes <username>@synthetic.test.
async function signIn(page: Page, username: string) {
  const appOrigin = new URL(process.env.OCTOPUS_WEB_URL ?? "http://localhost:5173").origin
  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === appOrigin && !url.pathname.startsWith("/auth/"))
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

async function setup(browser: Browser, label: string) {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`
  const alice = await newUser(browser, `alice-${label}-${stamp}`)
  const workspaceId = await createWorkspace(alice.page, `CP3 ${label} ${stamp}`)
  await defineSimplePersonType(alice.page, workspaceId)
  await defineLeadsType(alice.page, workspaceId)
  return { stamp, alice, workspaceId }
}

test("admin defines a relationship type; editor connects two entities from the entity page and sees it from both sides", async ({ browser }) => {
  const { stamp, alice, workspaceId } = await setup(browser, "types")
  const bob = await newUser(browser, `bob-types-${stamp}`)
  await addMember(alice.page, workspaceId, bob.email, "Editor")

  const page = bob.page
  const ada = `Ada ${stamp}`
  const ben = `Ben ${stamp}`
  const adaId = await createPerson(page, workspaceId, ada)
  const benId = await createPerson(page, workspaceId, ben)
  await connectFromEntityPage(page, workspaceId, adaId, ada, ben, `${ada} leads ${ben}`)

  // Forward side: grouped under the forward label.
  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  const forward = page.getByRole("group", { name: "leads", exact: true })
  await expect(forward.getByRole("link", { name: ben, exact: true })).toBeVisible()
  await expect(forward.getByRole("link", { name: `Open ${ben} in graph` })).toBeVisible()

  // Inverse side, from the other entity's point of view.
  await page.goto(`/w/${workspaceId}/entities/${benId}`)
  const inverse = page.getByRole("group", { name: "led by", exact: true })
  await expect(inverse.getByRole("link", { name: ada, exact: true })).toBeVisible()

  await alice.context.close()
  await bob.context.close()
})

test("graph opens focused, expands, and shows the relationship", async ({ browser }) => {
  const { stamp, alice, workspaceId } = await setup(browser, "graph")
  const page = alice.page
  const [ada, ben, cy] = [`Ada ${stamp}`, `Ben ${stamp}`, `Cy ${stamp}`]
  const adaId = await createPerson(page, workspaceId, ada)
  const benId = await createPerson(page, workspaceId, ben)
  const cyId = await createPerson(page, workspaceId, cy)
  await connectFromEntityPage(page, workspaceId, adaId, ada, ben, `${ada} leads ${ben}`)
  await connectFromEntityPage(page, workspaceId, benId, ben, cy, `${ben} leads ${cy}`)

  // Reach the graph through the entity page link.
  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await page.getByRole("link", { name: `Open ${ben} in graph` }).click()
  await expect(page).toHaveURL(new RegExp(`/graph\\?.*focus=${benId}`))

  await page.goto(`/w/${workspaceId}/graph?focus=${adaId}`)
  const canvas = page.getByRole("application")
  await expect(canvas).toHaveAttribute("aria-roledescription", "graph")
  // Regression: the canvas once collapsed to zero height.
  await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThan(100)

  await openGraphRelationship(page, `leads ${ben}`)
  await expect(page.getByRole("complementary", { name: `${ada} leads ${ben}`, exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Close inspector" }).click()
  await expect.poll(() => page.evaluate((id) => window.__octopusCanvas?.snapshot().nodeIds.includes(id), cyId)).toBe(false)

  // Wait for the initial layout to be recorded, then expand Ben.
  const key = `octopus.graph.positions:${workspaceId}:${adaId}`
  const read = () =>
    page.evaluate((k) => JSON.parse(window.sessionStorage.getItem(k) ?? "{}") as Record<string, { x: number; y: number }>, key)
  await expect.poll(async () => Object.keys(await read()).length).toBeGreaterThanOrEqual(2)
  const before = await read()

  await clickGraphNode(page, benId)
  await page.getByRole("button", { name: "Close inspector" }).click()
  await page.getByRole("button", { name: "Expand", exact: true }).click()
  await expect.poll(() => page.evaluate((id) => window.__octopusCanvas?.snapshot().nodeIds.includes(id), cyId)).toBe(true)
  await openGraphRelationship(page, `leads ${cy}`)
  await expect(page.getByRole("complementary", { name: `${ben} leads ${cy}`, exact: true })).toBeVisible()
  await expect.poll(async () => Object.keys(await read()).length).toBeGreaterThanOrEqual(3)

  // Expanding is incremental: existing nodes keep their positions.
  const after = await read()
  for (const id of [adaId, benId]) {
    expect(after[id].x).toBeCloseTo(before[id].x, 1)
    expect(after[id].y).toBeCloseTo(before[id].y, 1)
  }

  await alice.context.close()
})

test("expanding shows links between nodes that came from different neighbourhoods", async ({ browser }) => {
  test.setTimeout(60_000)
  const { stamp, alice, workspaceId } = await setup(browser, "edges")
  const page = alice.page
  const [ada, ben, cy, dee] = [`Ada ${stamp}`, `Ben ${stamp}`, `Cy ${stamp}`, `Dee ${stamp}`]
  const adaId = await createPerson(page, workspaceId, ada)
  const benId = await createPerson(page, workspaceId, ben)
  const cyId = await createPerson(page, workspaceId, cy)
  const deeId = await createPerson(page, workspaceId, dee)
  await connectFromEntityPage(page, workspaceId, adaId, ada, ben, `${ada} leads ${ben}`)
  await connectFromEntityPage(page, workspaceId, adaId, ada, dee, `${ada} leads ${dee}`)
  await connectFromEntityPage(page, workspaceId, benId, ben, cy, `${ben} leads ${cy}`)
  await connectFromEntityPage(page, workspaceId, deeId, dee, cy, `${dee} leads ${cy}`)

  // Focus Ada (Ben, Dee); expanding Ben brings Cy. Dee–Cy is in neither response but is real.
  await page.goto(`/w/${workspaceId}/graph?focus=${adaId}`)
  await expect(page.getByRole("application")).toBeVisible()
  await clickGraphNode(page, benId)
  await page.getByRole("button", { name: "Close inspector" }).click()
  await page.getByRole("button", { name: "Expand", exact: true }).click()
  await expect.poll(() => page.evaluate((id) => window.__octopusCanvas?.snapshot().nodeIds.includes(id), cyId)).toBe(true)
  await openGraphRelationship(page, `leads ${cy}`)
  await expect(page.getByRole("complementary", { name: `${ben} leads ${cy}`, exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Close inspector" }).click()
  await clickGraphNode(page, deeId)
  await openGraphRelationship(page, `leads ${cy}`)
  await expect(page.getByRole("complementary", { name: `${dee} leads ${cy}`, exact: true })).toBeVisible()

  await alice.context.close()
})

test("editor creates a relationship from the entity page using the keyboard", async ({ browser }) => {
  const { stamp, alice, workspaceId } = await setup(browser, "kbd")
  const page = alice.page
  const [ada, dee] = [`Ada ${stamp}`, `Dee ${stamp}`]
  const adaId = await createPerson(page, workspaceId, ada)
  await createPerson(page, workspaceId, dee)

  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await page.getByRole("button", { name: "Connect", exact: true }).press("Enter")
  await pickTargetAndConnect(page, ada, dee, `${ada} leads ${dee}`)

  await page.goto(`/w/${workspaceId}/graph?focus=${adaId}`)
  await expect(page.getByRole("application")).toBeVisible()
  await openGraphRelationship(page, `leads ${dee}`)
  await expect(page.getByRole("complementary", { name: `${ada} leads ${dee}`, exact: true })).toBeVisible()

  await alice.context.close()
})

test("viewer sees the graph but no connect affordance", async ({ browser }) => {
  const { stamp, alice, workspaceId } = await setup(browser, "viewer")
  const viewer = await newUser(browser, `viewer-graph-${stamp}`)
  const [ada, ben] = [`Ada ${stamp}`, `Ben ${stamp}`]
  const adaId = await createPerson(alice.page, workspaceId, ada)
  const benId = await createPerson(alice.page, workspaceId, ben)
  await connectFromEntityPage(alice.page, workspaceId, adaId, ada, ben, `${ada} leads ${ben}`)
  await addMember(alice.page, workspaceId, viewer.email, "Viewer")

  const page = viewer.page
  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await expect(page.getByRole("link", { name: ben, exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0)

  await page.goto(`/w/${workspaceId}/graph?focus=${benId}`)
  const canvas = page.getByRole("application")
  await expect(canvas).toBeVisible()
  const connect = page.getByRole("button", { name: "Connect…" })
  await expect(connect).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Drag to connect" })).toHaveCount(0)

  await openGraphRelationship(page, `led by ${ada}`)
  await expect(page.getByRole("complementary", { name: `${ada} leads ${ben}`, exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Close inspector" }).click()

  // Keyboard C does nothing for a viewer.
  await canvas.focus()
  await page.keyboard.press("c")
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await alice.context.close()
  await viewer.context.close()
})

test("foreign relationship and neighbourhood URLs are not found", async ({ browser }) => {
  const { stamp, alice, workspaceId } = await setup(browser, "foreign")
  const mallory = await newUser(browser, `mallory-graph-${stamp}`)
  const [ada, ben] = [`Ada ${stamp}`, `Ben ${stamp}`]
  const adaId = await createPerson(alice.page, workspaceId, ada)
  await createPerson(alice.page, workspaceId, ben)
  await connectFromEntityPage(alice.page, workspaceId, adaId, ada, ben, `${ada} leads ${ben}`)

  const page = mallory.page
  await page.goto(`/w/${workspaceId}/graph?focus=${adaId}`)
  await expect(page.getByText(/not found/i).first()).toBeVisible()
  await expect(page.getByText(ada)).toHaveCount(0)
  await expect(page.getByText(ben)).toHaveCount(0)

  await page.goto(`/w/${workspaceId}/entities/${adaId}`)
  await expect(page.getByText(/not found/i).first()).toBeVisible()
  await expect(page.getByText(ben)).toHaveCount(0)

  const statuses = await page.evaluate(
    async ({ workspaceId, adaId }) => {
      const base = `/api/v1/workspaces/${workspaceId}`
      const get = async (path: string) => (await fetch(`${base}${path}`, { credentials: "include" })).status
      return [
        await get(`/graph/neighbourhood?focus=${adaId}&depth=1`),
        await get(`/graph/edges?ids=${adaId}`),
        await get(`/nodes/${adaId}/relationships`),
        await get(`/relationship-types`),
      ]
    },
    { workspaceId, adaId },
  )
  expect(statuses).toEqual([404, 404, 404, 404])

  await alice.context.close()
  await mallory.context.close()
})
