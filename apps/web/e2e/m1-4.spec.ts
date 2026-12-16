import { expect, test, type Browser, type Page } from "@playwright/test"

// M1.4 relationships and time. Synthetic users and names only (Appendix A labels).
// The mock IdP accepts any username; email becomes <username>@synthetic.test.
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

async function defineNodeType(page: Page, workspaceId: string, label: string, flags: { association?: boolean } = {}) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: "New node type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill(label)
  if (flags.association) await dialog.getByRole("checkbox", { name: "Association" }).check()
  await dialog.getByRole("button", { name: "Create node type" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("button", { name: `Edit ${label}`, exact: true })).toBeVisible()
}

/** The admin edits an existing type and flags it context-capable. */
async function flagContextCapable(page: Page, workspaceId: string, label: string) {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  await page.getByRole("button", { name: `Edit ${label}`, exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("checkbox", { name: "Context-capable" }).check()
  await dialog.getByRole("button", { name: "Save changes" }).click()
  await expect(dialog).toBeHidden()
}

type RelTypeSpec = {
  label: string
  forward: string
  inverse: string
  source: string
  target: string
  context?: string
  maxPerSource?: number
  scope?: string
}

async function defineRelationshipType(page: Page, workspaceId: string, spec: RelTypeSpec) {
  await page.goto(`/w/${workspaceId}/admin/relationship-types`)
  await page.getByRole("button", { name: "New relationship type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill(spec.label)
  await dialog.getByLabel("Forward label").fill(spec.forward)
  await dialog.getByLabel("Inverse label").fill(spec.inverse)
  for (const [group, type] of [
    ["Source types", spec.source],
    ["Target types", spec.target],
  ] as const) {
    const fieldset = dialog.getByRole("group", { name: group })
    await fieldset.getByLabel("Any type").setChecked(false)
    await fieldset.getByLabel(type, { exact: true }).check()
  }
  if (spec.context) await dialog.getByRole("group", { name: "Context types" }).getByLabel(spec.context, { exact: true }).check()
  if (spec.maxPerSource) await dialog.getByLabel("At most per source").fill(String(spec.maxPerSource))
  if (spec.scope) {
    await dialog.getByRole("combobox", { name: "Scope" }).click()
    await page.getByRole("option", { name: spec.scope, exact: true }).click()
  }
  await dialog.getByRole("button", { name: "Create relationship type" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(spec.label, { exact: true }).first()).toBeVisible()
}

async function addParticipantRole(page: Page, workspaceId: string, typeLabel: string, label: string, relType: string, slot: "End 1" | "End 2") {
  await page.goto(`/w/${workspaceId}/admin/node-types`)
  const toggle = page.getByRole("button", { name: new RegExp(`^(Show|Hide) properties of ${typeLabel}$`) })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click()
  await page.getByRole("button", { name: `Add participant role to ${typeLabel}` }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill(label)
  await dialog.getByLabel("Relationship type").selectOption({ label: relType })
  await dialog.getByRole("radio", { name: slot }).check()
  await dialog.getByRole("button", { name: "Add role" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("list", { name: `Participant roles of ${typeLabel}` }).getByText(label, { exact: true })).toBeVisible()
}

async function createEntity(page: Page, workspaceId: string, typeLabel: string, displayName: string): Promise<string> {
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("button", { name: "New entity" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("combobox", { name: "Type" }).click()
  await page.getByRole("option", { name: typeLabel, exact: true }).click()
  await dialog.getByLabel("Display name").fill(displayName)
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page).toHaveURL(/\/entities\/[0-9a-f-]{36}/)
  await expect(page.getByRole("heading", { name: displayName, exact: true })).toBeVisible()
  return new URL(page.url()).pathname.split("/").pop()!
}

type Connect = {
  from: string
  to: string
  sentence: string
  context?: { type: string; name: string }
  start?: { date: string; precision: "day" | "month" }
  end?: "open"
}

/** Opens Connect on the entity page and fills target, sentence, context and validity; the caller submits. */
async function fillConnect(page: Page, workspaceId: string, fromId: string, c: Connect) {
  await page.goto(`/w/${workspaceId}/entities/${fromId}`)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: `Connect ${c.from}` })
  await dialog.getByLabel("Connect to").fill(c.to)
  await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: new RegExp(`^${c.to} `) }).click()
  await dialog.getByRole("radio", { name: c.sentence, exact: true }).check()
  if (c.context) {
    await dialog.getByLabel(`Search ${c.context.type} entities`).fill(c.context.name)
    await dialog.getByRole("list", { name: "Context search results" }).getByRole("button", { name: new RegExp(`(^| )${c.context.name}$`) }).click()
  }
  if (c.start) {
    await dialog.getByLabel("Start of Validity").selectOption("date")
    await dialog.getByLabel("Start precision of Validity").selectOption(c.start.precision)
    await dialog.getByLabel("Start date of Validity").fill(c.start.date)
  }
  if (c.end) await dialog.getByLabel("End of Validity").selectOption(c.end)
  return dialog
}

async function connect(page: Page, workspaceId: string, fromId: string, c: Connect) {
  const dialog = await fillConnect(page, workspaceId, fromId, c)
  await dialog.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(dialog).toBeHidden()
}

test("M1.4: rules, validity and as-of, end vs delete, cardinality, associations and viewer restrictions", async ({ browser }) => {
  test.setTimeout(240_000)
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`
  const admin = await newUser(browser, `admin14-${stamp}`)
  const editor = await newUser(browser, `editor14-${stamp}`)
  const viewer = await newUser(browser, `viewer14-${stamp}`)

  // Ontology (S08, S07): Project is flagged context-capable; REPORTS_TO takes a Project context, at most 1 per
  // source per context node; Assignment is an association with two participant roles.
  const a = admin.page
  const workspaceId = await createWorkspace(a, `M1.4 Relationships ${stamp}`)
  await defineNodeType(a, workspaceId, "Person")
  await defineNodeType(a, workspaceId, "Project")
  await defineNodeType(a, workspaceId, "Assignment", { association: true })
  await flagContextCapable(a, workspaceId, "Project")
  await defineRelationshipType(a, workspaceId, { label: "Leads", forward: "leads", inverse: "led by", source: "Person", target: "Project" })
  await defineRelationshipType(a, workspaceId, {
    label: "Reports to",
    forward: "reports to",
    inverse: "manages",
    source: "Person",
    target: "Person",
    context: "Project",
    maxPerSource: 1,
    scope: "Per context node",
  })
  await defineRelationshipType(a, workspaceId, {
    label: "Assigned person",
    forward: "assignment of",
    inverse: "has assignment",
    source: "Assignment",
    target: "Person",
  })
  await defineRelationshipType(a, workspaceId, {
    label: "Assigned to",
    forward: "assigned to",
    inverse: "has assignment",
    source: "Assignment",
    target: "Project",
  })
  await addParticipantRole(a, workspaceId, "Assignment", "Assignee", "Assigned person", "End 1")
  await addParticipantRole(a, workspaceId, "Assignment", "Project", "Assigned to", "End 2")
  await addMember(a, workspaceId, editor.email, "Editor")
  await addMember(a, workspaceId, viewer.email, "Viewer")

  const page = editor.page
  const pmId = await createEntity(page, workspaceId, "Person", "Demo PM")
  const pmBId = await createEntity(page, workspaceId, "Person", "Demo Lead B")
  const fdeId = await createEntity(page, workspaceId, "Person", "Demo FDE A")
  const eduId = await createEntity(page, workspaceId, "Project", "Education Ontology")
  await createEntity(page, workspaceId, "Project", "Health Ontology")
  expect(pmBId).not.toBe(pmId)

  // Validity and as-of (G07): Demo PM leads Education Ontology from Mar 2026, open-ended.
  await connect(page, workspaceId, pmId, {
    from: "Demo PM",
    to: "Education Ontology",
    sentence: "Demo PM leads Education Ontology",
    start: { date: "2026-03-01", precision: "month" },
    end: "open",
  })
  await page.goto(`/w/${workspaceId}/entities/${pmId}`)
  const leads = page.getByRole("group", { name: "leads", exact: true })
  const eduRow = leads.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Education Ontology", exact: true }) })
  await expect(eduRow.getByText("Mar 2026 → open", { exact: true })).toBeVisible()

  const asOf = page.getByLabel("As of", { exact: true })
  await asOf.fill("2026-02-15")
  await expect(page.getByRole("status").filter({ hasText: "Viewing as of 15 Feb 2026" })).toBeVisible()
  await expect(page.getByText("No recorded relationship was valid on 15 Feb 2026.")).toBeVisible()
  await expect(leads).toHaveCount(0)
  await asOf.fill("2026-04-15")
  await expect(page.getByRole("status").filter({ hasText: "Viewing as of 15 Apr 2026" })).toBeVisible()
  await expect(eduRow.getByText("Mar 2026 → open", { exact: true })).toBeVisible()
  await expect(eduRow.getByText("Uncertain on this day")).toHaveCount(0)
  await page.getByRole("button", { name: "Clear", exact: true }).click()
  await expect(page.getByRole("status").filter({ hasText: "Viewing as of" })).toHaveCount(0)

  // End vs delete (G02): ending keeps the row with an Ended tag; delete (entered in error) removes it.
  await page.getByRole("button", { name: "End relationship with Education Ontology" }).click()
  const endDialog = page.getByRole("dialog", { name: "End relationship" })
  await endDialog.getByLabel("End precision").selectOption("day")
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000) // UTC: the server's "today" is the UTC day
  const endIso = yesterday.toISOString().slice(0, 10)
  // Same fixed month names as features/entities/dates.ts (Intl gives "Sept" in en-GB).
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  const endShown = `${yesterday.getUTCDate()} ${MONTHS[yesterday.getUTCMonth()]} ${yesterday.getUTCFullYear()}`
  await endDialog.getByLabel("End date").fill(endIso)
  await endDialog.getByRole("button", { name: "End relationship" }).click()
  await expect(endDialog).toBeHidden()
  await expect(eduRow.getByText(`Mar 2026 → ${endShown}`, { exact: true })).toBeVisible()
  await expect(eduRow.getByText("Ended", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "End relationship with Education Ontology" })).toHaveCount(0)

  await connect(page, workspaceId, pmId, { from: "Demo PM", to: "Health Ontology", sentence: "Demo PM leads Health Ontology" })
  await page.goto(`/w/${workspaceId}/entities/${pmId}`)
  await expect(leads.getByRole("link", { name: "Health Ontology", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Delete relationship with Health Ontology" }).click()
  const deleteDialog = page.getByRole("alertdialog", { name: "Delete relationship (entered in error)" })
  await expect(deleteDialog.getByText("If it was true but has stopped, end it instead so it stays in history.")).toBeVisible()
  await deleteDialog.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(deleteDialog).toBeHidden()
  await page.reload()
  await expect(leads.getByRole("link", { name: "Education Ontology", exact: true })).toBeVisible()
  await expect(leads.getByRole("link", { name: "Health Ontology", exact: true })).toHaveCount(0)

  // Cardinality (S08): one manager per person per project; the second one links to the existing relationship.
  await connect(page, workspaceId, fdeId, {
    from: "Demo FDE A",
    to: "Demo PM",
    sentence: "Demo FDE A reports to Demo PM",
    context: { type: "Project", name: "Education Ontology" },
  })
  await page.goto(`/w/${workspaceId}/entities/${fdeId}`)
  const reportsTo = page.getByRole("group", { name: "reports to", exact: true })
  const reportsRow = reportsTo.getByRole("listitem")
  await expect(reportsRow).toHaveCount(1)
  await expect(reportsRow.getByText("in Education Ontology")).toBeVisible()
  const firstReportId = (await reportsRow.getAttribute("id"))!.replace("relationship-", "")

  const second = await fillConnect(page, workspaceId, fdeId, {
    from: "Demo FDE A",
    to: "Demo Lead B",
    sentence: "Demo FDE A reports to Demo Lead B",
    context: { type: "Project", name: "Education Ontology" },
  })
  await second.getByRole("button", { name: "Connect", exact: true }).click()
  const violation = second.getByRole("alert").filter({ hasText: /At most 1 active relationship/ })
  await expect(violation).toBeVisible()
  const conflictLink = violation.getByRole("link", { name: "View the conflicting relationship" })
  await expect(conflictLink).toBeVisible()
  expect(await conflictLink.getAttribute("href")).toBe(`/w/${workspaceId}/entities/${fdeId}#relationship-${firstReportId}`)
  await second.getByRole("button", { name: "Cancel" }).click()
  await expect(second).toBeHidden()

  // Association (S07): no name given, so it is derived from the end 1 and end 2 participants.
  await page.goto(`/w/${workspaceId}/entities`)
  await page.getByRole("button", { name: "New entity" }).first().click()
  const create = page.getByRole("dialog")
  await create.getByRole("combobox", { name: "Type" }).click()
  await page.getByRole("option", { name: "Assignment", exact: true }).click()
  await create.getByLabel("Search Person entities for Assignee").fill("Demo FDE A")
  await create.getByRole("list", { name: "Assignee search results" }).getByRole("button", { name: /Demo FDE A/ }).click()
  await create.getByLabel("Search Project entities for Project").fill("Education Ontology")
  await create.getByRole("list", { name: "Project search results" }).getByRole("button", { name: /Education Ontology/ }).click()
  await create.getByRole("button", { name: "Save", exact: true }).click()
  const assignmentName = "Demo FDE A – Education Ontology"
  await expect(page).toHaveURL(/\/entities\/[0-9a-f-]{36}/)
  await expect(page.getByRole("heading", { name: assignmentName, exact: true })).toBeVisible()
  const assignmentId = new URL(page.url()).pathname.split("/").pop()!

  // Graph: with both participants in view the association is drawn as one collapsed edge; the toggle shows the node.
  await page.goto(`/w/${workspaceId}/graph?focus=${fdeId}&depth=2`)
  await expect(page.getByRole("application")).toHaveAttribute("aria-roledescription", "graph")
  const collapse = await page.evaluate(
    async ({ workspaceId, fdeId, assignmentId }) => {
      const res = await fetch(`/api/v1/workspaces/${workspaceId}/graph/neighbourhood?focus=${fdeId}&depth=2`, { credentials: "include" })
      const body = (await res.json()) as { nodes: { id: string; collapse: { source_id: string; target_id: string; edge_ids: string[] } | null }[] }
      return body.nodes.find((n) => n.id === assignmentId)?.collapse ?? null
    },
    { workspaceId, fdeId, assignmentId },
  )
  expect(collapse).not.toBeNull()
  expect(collapse!.source_id).toBe(fdeId)
  expect(collapse!.target_id).toBe(eduId)
  expect(collapse!.edge_ids).toHaveLength(2)
  const toggle = page.getByRole("button", { name: "Collapse associations" })
  await expect(toggle).toHaveAttribute("aria-pressed", "true")
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => page.evaluate((id) => window.__octopusCanvas?.snapshot().nodeIds.includes(id), assignmentId)).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__octopusCanvas?.snapshot().edgeIds))
    .toEqual(expect.arrayContaining(collapse!.edge_ids))

  // Viewer: same knowledge, no Connect, End, Edit or Delete; a forced end is a 403 role check.
  const v = viewer.page
  await v.goto(`/w/${workspaceId}/entities/${fdeId}`)
  await expect(v.getByRole("heading", { name: "Demo FDE A", exact: true })).toBeVisible()
  await expect(v.getByRole("group", { name: "reports to", exact: true }).getByText("in Education Ontology")).toBeVisible()
  await expect(v.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0)
  await expect(v.getByRole("button", { name: /^End relationship with/ })).toHaveCount(0)
  await expect(v.getByRole("button", { name: /^Edit relationship with/ })).toHaveCount(0)
  await expect(v.getByRole("button", { name: /^Delete relationship with/ })).toHaveCount(0)
  const forced = await v.evaluate(
    async ({ workspaceId, relId }) => {
      const me = await (await fetch("/api/v1/me", { credentials: "include" })).json()
      const base = `/api/v1/workspaces/${workspaceId}/relationships/${relId}`
      const rel = await (await fetch(base, { credentials: "include" })).json()
      const res = await fetch(`${base}/end`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-Octopus-CSRF": me.csrf_token, "If-Match": `"${rel.version}"` },
        body: JSON.stringify({ valid_to: { date: "2026-06-30", precision: "day" } }),
      })
      return { status: res.status, type: (await res.json()).type }
    },
    { workspaceId, relId: firstReportId },
  )
  expect(forced).toEqual({ status: 403, type: "forbidden_action" })
  await v.reload()
  await expect(v.getByRole("group", { name: "reports to", exact: true }).getByText("Unknown → open", { exact: true })).toBeVisible()

  await admin.context.close()
  await editor.context.close()
  await viewer.context.close()
})
