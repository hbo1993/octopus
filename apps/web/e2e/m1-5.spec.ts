import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Browser, type Page } from "@playwright/test"

// M1.5 graph canvas: explore, expand, keyboard model, path view, connect by mouse and by keyboard, the relationship
// inspector, viewer restrictions, isolation and axe. Synthetic users and names only (Appendix A labels).
// The mock IdP accepts any username; email becomes <username>@synthetic.test.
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

type RelTypeSpec = { label: string; forward: string; inverse?: string; source: string; target?: string; symmetric?: boolean }

async function defineRelationshipType(page: Page, workspaceId: string, spec: RelTypeSpec) {
  await page.goto(`/w/${workspaceId}/admin/relationship-types`)
  await page.getByRole("button", { name: "New relationship type" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Label", { exact: true }).fill(spec.label)
  if (spec.symmetric) await dialog.getByRole("checkbox", { name: /^Symmetric/ }).check()
  await dialog.getByLabel("Forward label").fill(spec.forward)
  if (spec.inverse) await dialog.getByLabel("Inverse label").fill(spec.inverse)
  const groups: [string, string][] = spec.symmetric
    ? [["Allowed types", spec.source]]
    : [
        ["Source types", spec.source],
        ["Target types", spec.target!],
      ]
  for (const [group, type] of groups) {
    const fieldset = dialog.getByRole("group", { name: group })
    await fieldset.getByLabel("Any type").setChecked(false)
    await fieldset.getByLabel(type, { exact: true }).check()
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

/** From an entity page: Connect -> search target -> pick the sentence -> Connect. */
async function connect(page: Page, workspaceId: string, fromId: string, from: string, to: string, sentence: string) {
  await page.goto(`/w/${workspaceId}/entities/${fromId}`)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: `Connect ${from}` })
  await dialog.getByLabel("Connect to").fill(to)
  await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: new RegExp(`^${to} `) }).click()
  await dialog.getByRole("radio", { name: sentence, exact: true }).check()
  await dialog.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(dialog).toBeHidden()
}

/** The relationship id of the only row under `label` on an entity page (rows carry id="relationship-<id>"). */
async function relationshipId(page: Page, workspaceId: string, nodeId: string, label: string): Promise<string> {
  await page.goto(`/w/${workspaceId}/entities/${nodeId}`)
  const row = page.getByRole("group", { name: label, exact: true }).getByRole("listitem")
  await expect(row).toHaveCount(1)
  return (await row.getAttribute("id"))!.replace("relationship-", "")
}

type Point = { x: number; y: number }
type Snapshot = { nodeIds: string[]; edgeIds: string[]; selection: string[]; activeId: string | null; highlighted: string[]; dimmed: boolean; zoom: number; connectTarget: string | null }
type CanvasHook = { snapshot(): Snapshot; screenPositionOf(id: string): Point | null; nodePositions(): Record<string, Point> }

// The dev-only canvas hook (UI_DESIGN §4.2): Playwright runs against the dev server, never the app build.
// The canvas registers it on mount, so each read waits for it first. (Evaluated in the page: no closures.)
type HookWindow = { __octopusCanvas?: CanvasHook }
async function withHook<T>(page: Page, read: (arg: string) => T, arg = ""): Promise<T> {
  await page.waitForFunction(() => Boolean((window as unknown as HookWindow).__octopusCanvas))
  return page.evaluate(read, arg)
}
const snapshot = (page: Page) => withHook(page, () => (window as unknown as HookWindow).__octopusCanvas!.snapshot())
const nodePositions = (page: Page) => withHook(page, () => (window as unknown as HookWindow).__octopusCanvas!.nodePositions())
const screenPositionOf = (page: Page, id: string) =>
  withHook(page, (nodeId) => (window as unknown as HookWindow).__octopusCanvas!.screenPositionOf(nodeId), id)

function expectSamePositions(before: Record<string, Point>, after: Record<string, Point>, ids: string[]) {
  for (const id of ids) {
    expect(after[id], id).toBeDefined()
    expect(after[id].x).toBeCloseTo(before[id].x, 1)
    expect(after[id].y).toBeCloseTo(before[id].y, 1)
  }
}

/** What has keyboard focus: tag, input type, and its name (label text for inputs, text otherwise). */
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    const input = el instanceof HTMLInputElement ? el : null
    return {
      tag: el?.tagName.toLowerCase() ?? "",
      type: input?.type ?? "",
      checked: input?.checked ?? false,
      name: (input ? (input.closest("label")?.textContent ?? "") : (el?.getAttribute("aria-label") ?? el?.textContent ?? "")).trim(),
    }
  })

/** Press Tab until the focused element matches (keyboard only); fails after `max` presses. */
async function tabUntil(page: Page, match: (f: Awaited<ReturnType<typeof focused>>) => boolean, max = 25) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab")
    if (match(await focused(page))) return
  }
  throw new Error("focus never reached the expected element")
}

/** In a radio group that has focus: Space checks the current radio; arrows move and check until the sentence is chosen. */
async function chooseRadioByKeyboard(page: Page, sentence: string, max = 8) {
  await page.keyboard.press("Space")
  for (let i = 0; i < max; i++) {
    const f = await focused(page)
    if (f.type === "radio" && f.checked && f.name === sentence) return
    await page.keyboard.press("ArrowDown")
  }
  throw new Error(`radio "${sentence}" not reached`)
}

async function setTheme(page: Page, theme: "Light" | "Dark") {
  await page.getByRole("button", { name: /^Account: / }).click()
  await page.getByRole("menuitemradio", { name: theme, exact: true }).click()
  await expect(page.locator("html")).toHaveClass(theme === "Dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/)
  // Choosing closes the menu; scan only once it (and the aria-hidden it puts on the page) is gone.
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(page.locator("[data-aria-hidden]")).toHaveCount(0)
}

async function expectNoSeriousAxeViolations(page: Page) {
  // Every rule runs. The Cytoscape surface is a <canvas> axe cannot see into; its DOM alternative is the accessible
  // list (open during the scan), so nothing is excluded.
  const results = await new AxeBuilder({ page }).analyze()
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")
  expect(serious.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 300)} ${n.failureSummary ?? ""}`) }))).toEqual([])
}

test("M1.5: explore, expand, keyboard, path view, connect by mouse and keyboard, inspector, viewer, isolation and axe", async ({ browser }) => {
  test.setTimeout(300_000)
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`
  const admin = await newUser(browser, `admin15-${stamp}`)
  const editor = await newUser(browser, `editor15-${stamp}`)
  const viewer = await newUser(browser, `viewer15-${stamp}`)

  const a = admin.page
  const workspaceId = await createWorkspace(a, `M1.5 Graph canvas ${stamp}`)
  await test.step("admin defines the ontology", async () => {
    await defineNodeType(a, workspaceId, "Person")
    await defineNodeType(a, workspaceId, "Project")
    await defineNodeType(a, workspaceId, "Assignment", { association: true })
    await defineRelationshipType(a, workspaceId, { label: "Leads", forward: "leads", inverse: "led by", source: "Person", target: "Project" })
    await defineRelationshipType(a, workspaceId, { label: "Reports to", forward: "reports to", inverse: "manages", source: "Person", target: "Person" })
    await defineRelationshipType(a, workspaceId, { label: "Collaborates with", forward: "collaborates with", source: "Person", symmetric: true })
    await defineRelationshipType(a, workspaceId, { label: "Assigned person", forward: "assignment of", inverse: "has assignment", source: "Assignment", target: "Person" })
    await defineRelationshipType(a, workspaceId, { label: "Assigned to", forward: "assigned to", inverse: "has assignment", source: "Assignment", target: "Project" })
    await addParticipantRole(a, workspaceId, "Assignment", "Assignee", "Assigned person", "End 1")
    await addParticipantRole(a, workspaceId, "Assignment", "Project", "Assigned to", "End 2")
    await addMember(a, workspaceId, editor.email, "Editor")
    await addMember(a, workspaceId, viewer.email, "Viewer")
  })

  const page = editor.page
  const fdeId = await createEntity(page, workspaceId, "Person", "Demo FDE A")
  const pmId = await createEntity(page, workspaceId, "Person", "Demo PM")
  const directorId = await createEntity(page, workspaceId, "Person", "Demo Director")
  const eduId = await createEntity(page, workspaceId, "Project", "Education Ontology")
  await connect(page, workspaceId, fdeId, "Demo FDE A", "Demo PM", "Demo FDE A reports to Demo PM")
  await connect(page, workspaceId, pmId, "Demo PM", "Education Ontology", "Demo PM leads Education Ontology")
  const reportsId = await relationshipId(page, workspaceId, fdeId, "reports to")
  const leadsId = await relationshipId(page, workspaceId, pmId, "leads")

  const canvas = page.getByRole("application")
  const live = page.getByTestId("graph-live")
  const list = page.getByRole("list", { name: "Entities in view" })
  const listButton = page.getByRole("button", { name: "List", exact: true })
  const positionsKey = `octopus.graph.positions:${workspaceId}:${fdeId}`
  const stored = () =>
    page.evaluate((k) => JSON.parse(window.sessionStorage.getItem(k) ?? "{}") as Record<string, Point>, positionsKey)

  await test.step("explore and expand with the mouse", async () => {
    await page.goto(`/w/${workspaceId}/entities/${fdeId}`)
    await page.getByRole("link", { name: "Open in graph", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/graph\\?.*focus=${fdeId}`))
    await expect(canvas).toHaveAttribute("aria-roledescription", "graph")
    await expect.poll(async () => (await snapshot(page)).nodeIds.sort()).toEqual([fdeId, pmId].sort())

    const depth = page.getByRole("group", { name: "Depth" })
    await depth.getByRole("button", { name: "Depth 2", exact: true }).click()
    await expect(page).toHaveURL(/depth=2/)
    await expect.poll(async () => (await snapshot(page)).nodeIds).toContain(eduId)
    await depth.getByRole("button", { name: "Depth 1", exact: true }).click()
    await expect(page).not.toHaveURL(/depth=2/)
    await expect.poll(async () => (await snapshot(page)).nodeIds).not.toContain(eduId)

    await expect.poll(async () => Object.keys(await stored()).length).toBeGreaterThanOrEqual(2)
    const before = await stored()
    await listButton.click()
    await list.getByRole("button", { name: "Demo PM", exact: true }).first().click()
    await page.getByRole("button", { name: "Expand", exact: true }).click()
    await expect(list.getByRole("button", { name: "Education Ontology", exact: true }).first()).toBeVisible()
    await expect(list.getByRole("button", { name: "Demo PM leads Education Ontology", exact: true })).toBeVisible()
    await expect.poll(async () => Object.keys(await stored())).toContain(eduId)
    expectSamePositions(before, await stored(), [fdeId, pmId])
  })

  await test.step("keyboard model", async () => {
    // Make the live region say something else first, so the Tab-in announcement is observable.
    await list.getByRole("button", { name: "Demo FDE A", exact: true }).first().click()
    await page.getByRole("button", { name: "Expand", exact: true }).click()
    await expect(live).toHaveText("Demo FDE A: neighbours already shown")
    // The List toggle is the last toolbar control; the scrollable legend is the next tab stop, then the canvas.
    await listButton.focus()
    await page.keyboard.press("Tab")
    await expect(page.getByRole("complementary", { name: "Legend", exact: true })).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(canvas).toBeFocused()
    await expect(live).toHaveText("Demo FDE A, Person, 1 relationship in view, selected")
    // No stray tab stops inside the canvas: Tab leaves the widget, Shift+Tab comes back and announces again.
    await page.keyboard.press("Tab")
    expect(await canvas.evaluate((el) => el.contains(document.activeElement))).toBe(false)
    await page.keyboard.press("Shift+Tab")
    await expect(canvas).toBeFocused()
    await expect(live).toHaveText("Demo FDE A, Person, 1 relationship in view, selected")

    await page.keyboard.press("]")
    await expect(live).toHaveText("reports to Demo PM, 1 of 1")
    // Enter on a relationship moves to its other end; Enter on an entity opens the inspector.
    await page.keyboard.press("Enter")
    await expect(live).toHaveText("Demo PM, Person, 2 relationships in view, selected")
    await page.keyboard.press("Enter")
    const inspector = page.getByRole("complementary", { name: "Demo PM", exact: true })
    await expect(inspector).toBeVisible()
    await expect(inspector.getByRole("heading", { name: "Demo PM", exact: true })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(inspector).toHaveCount(0)
    await expect(canvas).toBeFocused()

    await page.keyboard.press("Shift+E")
    await expect(live).toHaveText("Collapsed Demo PM. 2 entities in view.")
    await expect(list.getByRole("button", { name: "Education Ontology", exact: true })).toHaveCount(0)
    await page.keyboard.press("e")
    await expect(live).toHaveText("Expanded Demo PM. 3 entities in view.")
    await expect(list.getByRole("button", { name: "Education Ontology", exact: true }).first()).toBeVisible()

    await page.keyboard.press("+")
    await expect.poll(async () => (await snapshot(page)).zoom).toBeGreaterThan(0)
    const zoomed = (await snapshot(page)).zoom
    await page.keyboard.press("0")
    await expect.poll(async () => (await snapshot(page)).zoom).not.toBeCloseTo(zoomed, 3)

    await page.keyboard.press("Alt+L")
    await expect(list).toHaveCount(0)
    await page.keyboard.press("Alt+L")
    await expect(list).toBeVisible()

    // Arrows move the active entity (spatial order depends on the layout, so try each direction).
    const start = (await live.textContent()) ?? ""
    let moved = false
    for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) {
      await page.keyboard.press(key)
      const text = (await live.textContent()) ?? ""
      if (text !== start && /^(Demo FDE A|Education Ontology), /.test(text)) {
        moved = true
        break
      }
    }
    expect(moved).toBe(true)

    // F refocuses the graph on the active entity.
    await list.getByRole("button", { name: "Education Ontology", exact: true }).first().click()
    await canvas.focus()
    await page.keyboard.press("f")
    await expect(page).toHaveURL(new RegExp(`focus=${eduId}`))
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Education Ontology")
  })

  await test.step("connect by keyboard", async () => {
    await page.goto(`/w/${workspaceId}/graph?focus=${directorId}`)
    await expect(canvas).toBeVisible()
    await page.keyboard.press("Alt+L")
    await list.getByRole("button", { name: "Demo Director", exact: true }).first().click()
    await canvas.focus()
    await page.keyboard.press("c")
    const dialog = page.getByRole("dialog", { name: "Connect Demo Director" })
    await expect(dialog.getByLabel("Connect to")).toBeFocused()
    await page.keyboard.type("Demo FDE A")
    await expect(dialog.getByRole("list", { name: "Search results" }).getByRole("button")).toHaveCount(1)
    await page.keyboard.press("Tab")
    expect((await focused(page)).name).toContain("Demo FDE A")
    await page.keyboard.press("Enter")
    await expect(dialog.getByRole("radiogroup")).toBeVisible()
    await tabUntil(page, (f) => f.type === "radio")
    await chooseRadioByKeyboard(page, "Demo Director collaborates with Demo FDE A")
    await tabUntil(page, (f) => f.tag === "button" && f.name === "Connect")
    await page.keyboard.press("Enter")
    await expect(dialog).toBeHidden()
    await expect(list.getByRole("button", { name: "Demo Director collaborates with Demo FDE A", exact: true })).toBeVisible()
  })

  const pathsRegion = page.getByRole("region", { name: "Paths" })
  const mainSentence = "Demo FDE A → reports to → Demo PM → leads → Education Ontology"
  await test.step("path view from the keyboard", async () => {
    await page.goto(`/w/${workspaceId}/graph?focus=${fdeId}`)
    await expect(canvas).toBeVisible()
    await page.keyboard.press("Alt+L")
    await list.getByRole("button", { name: "Demo FDE A", exact: true }).first().click()
    await canvas.focus()
    await page.keyboard.press("p")
    const dialog = page.getByRole("dialog", { name: "Find a connection from Demo FDE A to…" })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel("Other entity")).toBeFocused()
    await page.keyboard.type("Education Ontology")
    await expect(dialog.getByRole("list", { name: "Search results" }).getByRole("button")).toHaveCount(1)
    await page.keyboard.press("Tab")
    expect((await focused(page)).name).toContain("Education Ontology")
    await page.keyboard.press("Enter")
    await expect(dialog).toBeHidden()

    await expect(pathsRegion.getByRole("heading", { name: "Paths from Demo FDE A to Education Ontology", exact: true })).toBeVisible()
    await expect(pathsRegion.getByText(mainSentence, { exact: true })).toBeVisible()
    await expect(live).toHaveText("1 path between Demo FDE A and Education Ontology. The shortest has 2 steps.")
    await expect.poll(async () => (await snapshot(page)).highlighted).toEqual(expect.arrayContaining([reportsId, leadsId, fdeId, pmId, eduId]))
    // Demo Director (connected by keyboard above) is in view but not on the path: it is dimmed, not highlighted.
    expect((await snapshot(page)).dimmed).toBe(true)
    expect((await snapshot(page)).highlighted).not.toContain(directorId)
    expect(new URL(page.url()).searchParams.get("path")).toBe(`${fdeId},${eduId}`)

    await page.reload()
    await expect(pathsRegion.getByText(mainSentence, { exact: true })).toBeVisible()
    // Esc first clears the selection, then (with nothing selected) removes the path.
    await canvas.focus()
    await page.keyboard.press("Escape")
    await expect(live).toHaveText("Selection cleared")
    await page.keyboard.press("Escape")
    await expect(pathsRegion).toHaveCount(0)
    await expect(page).not.toHaveURL(/path=/)
    await expect.poll(async () => (await snapshot(page)).dimmed).toBe(false)
  })

  let assignmentId = ""
  await test.step("a path through a collapsed association is highlighted", async () => {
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
    await expect(page.getByRole("heading", { name: "Demo FDE A – Education Ontology", exact: true })).toBeVisible()
    assignmentId = new URL(page.url()).pathname.split("/").pop()!

    await page.goto(`/w/${workspaceId}/graph?focus=${fdeId}&path=${fdeId},${eduId}`)
    await expect(pathsRegion.getByText(mainSentence, { exact: true })).toBeVisible()
    await expect(
      pathsRegion.getByText("Demo FDE A → has assignment → Demo FDE A – Education Ontology → assigned to → Education Ontology", { exact: true }),
    ).toBeVisible()
    // Both participants are in view, so the association is drawn as one edge (its id is the association node's id).
    await expect.poll(async () => (await snapshot(page)).edgeIds).toContain(assignmentId)
    const snap = await snapshot(page)
    expect(snap.nodeIds).not.toContain(assignmentId)
    expect(snap.highlighted).toEqual(expect.arrayContaining([assignmentId, reportsId, leadsId]))
    expect(snap.dimmed).toBe(true)
  })

  await test.step("connect by mouse (drag to connect)", async () => {
    await page.goto(`/w/${workspaceId}/graph?focus=${fdeId}`)
    await expect(canvas).toBeVisible()
    await expect.poll(async () => (await snapshot(page)).nodeIds).toEqual(expect.arrayContaining([fdeId, pmId, directorId, assignmentId]))
    await page.getByRole("button", { name: "Fit", exact: true }).click()
    await expect.poll(async () => Object.keys(await nodePositions(page)).length).toBeGreaterThanOrEqual(4)
    const before = await nodePositions(page)

    const dragMode = page.getByRole("button", { name: "Drag to connect", exact: true })
    await dragMode.click()
    await expect(dragMode).toHaveAttribute("aria-pressed", "true")
    // Wait for the fit animation (200 ms) to settle before reading viewport coordinates.
    // Two successive readings 300 ms apart (longer than the animation) must agree. expect.poll makes its
    // first call at once, so that call only records a reading.
    let previous: Point | null = null
    await expect
      .poll(
        async () => {
          const now = (await screenPositionOf(page, pmId))!
          const settled = previous !== null && Math.abs(now.x - previous.x) < 0.5 && Math.abs(now.y - previous.y) < 0.5
          previous = now
          return settled
        },
        { intervals: [300], timeout: 10_000 },
      )
      .toBe(true)
    const from = previous!
    const to = (await screenPositionOf(page, directorId))!
    const box = (await canvas.boundingBox())!
    for (const p of [from, to]) {
      expect(p.x).toBeGreaterThan(box.x)
      expect(p.x).toBeLessThan(box.x + box.width)
      expect(p.y).toBeGreaterThan(box.y)
      expect(p.y).toBeLessThan(box.y + box.height)
    }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 })
    await page.mouse.move(to.x, to.y, { steps: 12 })
    // Release only once edgehandles has accepted the director as the target (`eh-target`, reported as the
    // snapshot's connectTarget), instead of sleeping for a guessed hover delay.
    await page.mouse.move(to.x + 1, to.y + 1)
    await expect.poll(async () => (await snapshot(page)).connectTarget).toBe(directorId)
    await page.mouse.up()

    const dialog = page.getByRole("dialog", { name: "Connect Demo PM" })
    await expect(dialog.getByText("Connecting to Demo Director", { exact: true })).toBeVisible()
    // Only sentences the ontology allows between two people: Reports to (both ways) and Collaborates with; never Leads.
    await expect(dialog.getByRole("radio")).toHaveCount(3)
    await expect(dialog.getByRole("radio", { name: "Demo PM reports to Demo Director", exact: true })).toBeVisible()
    await expect(dialog.getByRole("radio", { name: "Demo PM manages Demo Director", exact: true })).toBeVisible()
    await expect(dialog.getByRole("radio", { name: "Demo PM collaborates with Demo Director", exact: true })).toBeVisible()
    await expect(dialog.getByRole("radio", { name: /leads|led by/ })).toHaveCount(0)
    await dialog.getByRole("radio", { name: "Demo PM reports to Demo Director", exact: true }).check()
    await dialog.getByRole("button", { name: "Connect", exact: true }).click()
    await expect(dialog).toBeHidden()
    await dragMode.click()

    await page.keyboard.press("Alt+L")
    await expect(list.getByRole("button", { name: "Demo PM reports to Demo Director", exact: true })).toBeVisible()
    expectSamePositions(before, await nodePositions(page), [fdeId, pmId, directorId, assignmentId])
  })

  await test.step("relationship inspector: end a relationship", async () => {
    const before = await nodePositions(page)
    const edgesBefore = (await snapshot(page)).edgeIds
    await list.getByRole("button", { name: "Relationship details: Demo PM reports to Demo Director", exact: true }).click()
    const panel = page.getByRole("complementary", { name: "Demo PM reports to Demo Director", exact: true })
    await expect(panel).toBeVisible()
    await expect(panel.getByText("Unknown → open", { exact: true })).toBeVisible()
    const endedEdge = (await snapshot(page)).selection[0]
    expect(edgesBefore).toContain(endedEdge)

    await panel.getByRole("button", { name: "End relationship", exact: true }).click()
    const endDialog = page.getByRole("dialog", { name: "End relationship" })
    await endDialog.getByLabel("End precision").selectOption("day")
    // Yesterday (UTC, the server's day): a past end leaves the current graph at once.
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    await endDialog.getByLabel("End date").fill(yesterday.toISOString().slice(0, 10))
    await endDialog.getByRole("button", { name: "End relationship" }).click()
    await expect(endDialog).toBeHidden()
    await expect(panel).toHaveCount(0)
    await expect(live).toHaveText("Relationship ended. The graph shows current relationships only.")
    await expect(list.getByRole("button", { name: "Demo PM reports to Demo Director", exact: true })).toHaveCount(0)
    await expect.poll(async () => (await snapshot(page)).edgeIds).not.toContain(endedEdge)
    expectSamePositions(before, await nodePositions(page), [fdeId, pmId, directorId, assignmentId])
  })

  await test.step("axe: graph page with list, inspector and path panel, light and dark", async () => {
    await page.goto(`/w/${workspaceId}/graph?focus=${fdeId}&path=${fdeId},${eduId}`)
    await expect(pathsRegion.getByText(mainSentence, { exact: true })).toBeVisible()
    await page.keyboard.press("Alt+L")
    await list.getByRole("button", { name: "Relationship details: Demo FDE A reports to Demo PM", exact: true }).click()
    await expect(page.getByRole("complementary", { name: "Demo FDE A reports to Demo PM", exact: true }).getByText("Unknown → open", { exact: true })).toBeVisible()
    await setTheme(page, "Light")
    await expectNoSeriousAxeViolations(page)
    await setTheme(page, "Dark")
    await expect(pathsRegion).toBeVisible()
    await expect(list).toBeVisible()
    await expectNoSeriousAxeViolations(page)
    await setTheme(page, "Light")
  })

  await test.step("viewer: graph, path view and inspector; no write affordances; forced create, end and delete are 403", async () => {
    const v = viewer.page
    await v.goto(`/w/${workspaceId}/graph?focus=${fdeId}&path=${fdeId},${eduId}`)
    await expect(v.getByRole("region", { name: "Paths" }).getByText(mainSentence, { exact: true })).toBeVisible()
    await expect.poll(async () => (await snapshot(v)).highlighted).toEqual(expect.arrayContaining([reportsId, leadsId]))
    const connectButton = v.getByRole("button", { name: "Connect…", exact: true })
    await expect(connectButton).toHaveAttribute("aria-disabled", "true")
    await expect(v.getByRole("button", { name: "Drag to connect", exact: true })).toHaveCount(0)
    await v.keyboard.press("Alt+L")
    const vList = v.getByRole("list", { name: "Entities in view" })
    await vList.getByRole("button", { name: "Relationship details: Demo FDE A reports to Demo PM", exact: true }).click()
    const panel = v.getByRole("complementary", { name: "Demo FDE A reports to Demo PM", exact: true })
    await expect(panel.getByText("Unknown → open", { exact: true })).toBeVisible()
    for (const name of ["Edit", "End relationship", "Delete"]) await expect(panel.getByRole("button", { name, exact: true })).toHaveCount(0)
    await vList.getByRole("button", { name: "Details for Demo PM", exact: true }).click()
    const nodePanel = v.getByRole("complementary", { name: "Demo PM", exact: true })
    await expect(nodePanel).toBeVisible()
    await expect(nodePanel.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0)

    const forced = await v.evaluate(
      async ({ workspaceId, from, to }) => {
        const me = await (await fetch("/api/v1/me", { credentials: "include" })).json()
        const base = `/api/v1/workspaces/${workspaceId}`
        const types = (await (await fetch(`${base}/relationship-types`, { credentials: "include" })).json()) as { key: string; label: string }[]
        const key = types.find((t) => t.label === "Collaborates with")!.key
        const res = await fetch(`${base}/relationships`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", "X-Octopus-CSRF": me.csrf_token },
          body: JSON.stringify({ relationship_type_key: key, source_id: from, target_id: to }),
        })
        return { status: res.status, type: (await res.json()).type }
      },
      { workspaceId, from: pmId, to: directorId },
    )
    expect(forced).toEqual({ status: 403, type: "forbidden_action" })

    // Forced end and delete of an existing relationship, with its current version: both 403, nothing changes.
    const forcedWrites = await v.evaluate(
      async ({ workspaceId, relId }) => {
        const me = await (await fetch("/api/v1/me", { credentials: "include" })).json()
        const url = `/api/v1/workspaces/${workspaceId}/relationships/${relId}`
        const read = async () => (await (await fetch(url, { credentials: "include" })).json()) as { version: number; valid_to: unknown }
        const before = await read()
        const write = async (suffix: string, body: unknown) => {
          const res = await fetch(`${url}/${suffix}`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json", "X-Octopus-CSRF": me.csrf_token, "If-Match": `"${before.version}"` },
            body: JSON.stringify(body),
          })
          return { status: res.status, type: (await res.json()).type }
        }
        const end = await write("end", { valid_to: { date: "2026-01-31", precision: "day" } })
        const del = await write("delete", { confirm: true })
        const after = await read()
        return { end, del, unchanged: after.version === before.version && JSON.stringify(after.valid_to) === JSON.stringify(before.valid_to) }
      },
      { workspaceId, relId: reportsId },
    )
    expect(forcedWrites).toEqual({ end: { status: 403, type: "forbidden_action" }, del: { status: 403, type: "forbidden_action" }, unchanged: true })
  })

  await test.step("isolation: a foreign path end is indistinguishable from a missing one", async () => {
    // Another workspace with one entity; the admin is a member of both, which must still not bridge them.
    await a.goto("/workspaces")
    const foreignWs = await createWorkspace(a, `M1.5 Foreign ${stamp}`)
    await defineNodeType(a, foreignWs, "Person")
    const foreignId = await createEntity(a, foreignWs, "Person", "Demo Foreign Person")
    const bodies = await a.evaluate(
      async ({ workspaceId, fdeId, foreignId }) => {
        const get = async (to: string) => {
          const res = await fetch(`/api/v1/workspaces/${workspaceId}/graph/paths?from_id=${fdeId}&to_id=${to}`, { credentials: "include" })
          return { status: res.status, body: await res.text() }
        }
        return [await get(foreignId), await get(crypto.randomUUID())]
      },
      { workspaceId, fdeId, foreignId },
    )
    expect(bodies[0].status).toBe(404)
    expect(bodies[0]).toEqual(bodies[1])

    await page.goto(`/w/${workspaceId}/graph?focus=${fdeId}&path=${fdeId},${foreignId}`)
    // Plain text in the panel; the page live region announces it once.
    await expect(pathsRegion.getByText("Not found", { exact: true })).toBeVisible()
    await expect(pathsRegion.getByText("One of these entities doesn't exist, or it isn't available to you.", { exact: true })).toBeVisible()
    await expect(live).toHaveText("One of these entities doesn't exist, or it isn't available to you.")
    await expect(page.getByText("Demo Foreign Person")).toHaveCount(0)
    // The graph itself stays usable.
    await expect(canvas).toBeVisible()
    await expect.poll(async () => (await snapshot(page)).nodeIds).toContain(pmId)
  })

  await admin.context.close()
  await editor.context.close()
  await viewer.context.close()
})
