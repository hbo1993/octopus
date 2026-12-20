import { QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"

import { setCsrfToken } from "@/api/client"
import type { RelationshipType } from "@/api/types"
import { useSetNodeArchived, useUpdateNode } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { groupKeys, useCreateGroup, useUpdateGroup, useUpdateGroupCategory } from "@/features/groups/api"
import { useSetRelationshipTypeArchived, useUpdateRelationshipType } from "@/features/ontology/api"
import { useCreateRelationship, useSetRelationshipArchived } from "@/features/relationships/api"
import { relationshipKeys } from "@/features/relationships/keys"
import { createTestQueryClient, jsonResponse } from "@/test/utils"

const WS = "33333333-3333-4333-8333-333333333333"
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const node = { id: A, version: 1 }
const relType = { id: "77777777-7777-4777-8777-777777777771", version: 1 } as RelationshipType

/** Run one mutation and return the query keys it invalidated. */
async function invalidatedBy<T>(useHook: () => { mutateAsync: (vars: T) => Promise<unknown> }, vars: T) {
  setCsrfToken("csrf-synthetic-token")
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ id: A, version: 2 })))
  const queryClient = createTestQueryClient()
  const spy = vi.spyOn(queryClient, "invalidateQueries")
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const { result } = renderHook(useHook, { wrapper })
  await act(async () => {
    await result.current.mutateAsync(vars)
  })
  return spy.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey))
}

const graph = JSON.stringify(graphKeys.all(WS))
const relationships = JSON.stringify(relationshipKeys.all(WS))

describe("cross-feature cache invalidation", () => {
  it.each([
    ["create relationship", () => useCreateRelationship(WS), { relationship_type_key: "leads", source_id: A, target_id: B }],
    ["archive relationship", () => useSetRelationshipArchived(WS), { relationship: node, archive: true, nodeIds: [A, B] }],
    ["restore relationship", () => useSetRelationshipArchived(WS), { relationship: node, archive: false, nodeIds: [A, B] }],
  ] as const)("%s refreshes graph views", async (_name, hook, vars) => {
    const keys = await invalidatedBy(hook as never, vars)
    expect(keys).toContain(graph)
  })

  it.each([
    ["rename entity", () => useUpdateNode(WS), { node, body: { display_name: "Renamed" } }],
    ["archive entity", () => useSetNodeArchived(WS), { node, archive: true }],
    ["restore entity", () => useSetNodeArchived(WS), { node, archive: false }],
    ["update relationship type", () => useUpdateRelationshipType(WS), { relationshipType: relType, body: { label: "X" } }],
    ["archive relationship type", () => useSetRelationshipTypeArchived(WS), { relationshipType: relType, archive: true }],
    ["restore relationship type", () => useSetRelationshipTypeArchived(WS), { relationshipType: relType, archive: false }],
  ] as const)("%s refreshes relationship lists and graph views", async (_name, hook, vars) => {
    const keys = await invalidatedBy(hook as never, vars)
    expect(keys).toContain(relationships)
    expect(keys).toContain(graph)
  })

  it.each([
    ["add a group value", () => useCreateGroup(WS), { name: "DGE", orientation: "vertical", category_id: A }, false],
    ["rename a group value", () => useUpdateGroup(WS), { group: node, body: { name: "DGE", orientation: "vertical" } }, true],
    ["change a category's types", () => useUpdateGroupCategory(WS), { category: node, body: { node_type_ids: [B] } }, true],
  ] as const)("%s refreshes group categories", async (_name, hook, vars, refreshesGraph) => {
    const keys = await invalidatedBy(hook as never, vars)
    expect(keys).toContain(JSON.stringify(groupKeys.categories(WS)))
    expect(keys).toContain(JSON.stringify(groupKeys.values(WS)))
    expect(keys.includes(graph)).toBe(refreshesGraph)
  })
})
