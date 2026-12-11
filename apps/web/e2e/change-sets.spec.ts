import { expect, test, type APIResponse } from "@playwright/test"

import type { Workspace } from "../src/api/types"

async function read<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.status()} ${response.url()}`).toBeTruthy()
  return response.json() as Promise<T>
}

test("stages, edits, applies and undoes a proposal from the workspace", async ({ page, baseURL }) => {
  test.setTimeout(90_000)
  if (!baseURL) throw new Error("An Octopus web base URL is required")
  const stamp = Date.now()

  await page.goto("/")
  await page.waitForURL((url) => url.pathname === "/default/authorize")
  await page.locator('input[name="username"]').fill(`review-${stamp}`)
  await page.locator('input[type="submit"]').click()
  await page.waitForURL((url) => url.origin === new URL(baseURL).origin && !url.pathname.startsWith("/auth/"))

  const me = await read<{ csrf_token: string }>(await page.request.get("/api/v1/me"))
  const headers = { "X-Octopus-CSRF": me.csrf_token }
  const workspace = await read<Workspace>(await page.request.post("/api/v1/workspaces", {
    headers,
    data: { name: `Change Set demo ${stamp}`, data_flag: "synthetic" },
  }))
  const root = `/api/v1/workspaces/${workspace.id}`
  await read(await page.request.post(`${root}/node-types`, { headers, data: { label: "Person" } }))

  await page.goto(`/w/${workspace.id}/home`)
  const account = page.getByRole("button", { name: /^Account:/ })
  const workspaceNav = page.getByRole("navigation", { name: "Workspace" })
  for (const name of ["Change sets", "Members", "Audit log"]) {
    await expect(workspaceNav.getByRole("link", { name, exact: true })).toHaveCount(0)
  }
  await account.click()
  await page.getByRole("menuitem", { name: "Members", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${workspace.id}/admin/members$`))
  await account.click()
  await page.getByRole("menuitem", { name: "Audit log", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${workspace.id}/admin/audit$`))
  await account.click()
  await page.getByRole("menuitem", { name: "Change sets", exact: true }).click()
  await page.getByRole("button", { name: "Propose an entity" }).click()
  await page.getByLabel("Entity type").selectOption({ label: "Person" })
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Proposed coordinator")
  await page.getByRole("button", { name: "Stage for review" }).click()
  await expect(page.getByRole("heading", { name: "Add Proposed coordinator" })).toBeVisible()
  expect((await read<{ items: unknown[] }>(await page.request.get(`${root}/nodes`))).items).toHaveLength(0)

  await page.getByRole("button", { name: "Edit item" }).click()
  await page.getByRole("textbox", { name: "Proposed name" }).fill("Demo coordinator")
  await page.getByRole("button", { name: "Save edit" }).click()
  await expect(page.getByText("Demo coordinator", { exact: true })).toBeVisible()

  await page.getByRole("checkbox", { name: "Approve item 1" }).check()
  await page.getByRole("button", { name: "Apply 1 approved" }).click()
  const review = page.getByRole("region", { name: "Proposal review" })
  await expect(review.getByRole("button", { name: "Undo applied changes" })).toBeVisible()
  await review.getByRole("link", { name: /^Open entity/ }).click()
  await expect(page.getByRole("heading", { name: "Demo coordinator" })).toBeVisible()
  await page.goBack()

  await page.getByRole("button", { name: "Undo applied changes" }).click()
  await page.getByRole("button", { name: "Confirm undo" }).click()
  await expect(review.getByText("Undone", { exact: true })).toBeVisible()
  expect((await read<{ items: unknown[] }>(await page.request.get(`${root}/nodes`))).items).toHaveLength(0)
})
