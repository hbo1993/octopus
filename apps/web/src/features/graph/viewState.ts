import { z } from "zod"

import { isUuid } from "@/features/workspaces/api"

/**
 * The graph view state an AI "show me X" action could set (plan M1.5 decision 8): the graph route's
 * URL search. "show me X" = `{ focus: X }`; "how are A and B connected" = `{ focus: A, path: "A,B" }`.
 * The toolbar, the keyboard and later AI actions all navigate with this object. Selection and
 * expansions stay session-local.
 */
export interface GraphSearch {
  focus?: string
  opportunity?: string
  depth?: 1 | 2
  /** `<idA>,<idB>` (UI_DESIGN §2.1): two different entity ids. */
  path?: string
  asOf?: string
  citation?: string
  assistant?: true
  replayAt?: string
  replayItem?: string
}

/** Route `validateSearch`: keeps well-formed values only (a malformed or hand-edited URL never errors). */
export function parseGraphSearch(search: Record<string, unknown>): GraphSearch {
  const replayAt = typeof search.replayAt === "string" && z.iso.datetime({ offset: true }).safeParse(search.replayAt).success ? search.replayAt : undefined
  const path = typeof search.path === "string" ? parsePath(search.path) : undefined
  return {
    ...(typeof search.focus === "string" && isUuid(search.focus) ? { focus: search.focus } : {}),
    ...(typeof search.opportunity === "string" && isUuid(search.opportunity) ? { opportunity: search.opportunity } : {}),
    ...(search.depth === 2 || search.depth === "2" ? { depth: 2 as const } : {}),
    ...(path ? { path: pathParam(...path) } : {}),
    ...(path && typeof search.asOf === "string" && z.iso.date().safeParse(search.asOf).success ? { asOf: search.asOf } : {}),
    ...(search.assistant === true || search.assistant === "true" ? { assistant: true as const } : {}),
    ...(replayAt ? { replayAt } : {}),
    ...(replayAt && typeof search.replayItem === "string" && isUuid(search.replayItem) ? { replayItem: search.replayItem } : {}),
    ...(typeof search.citation === "string" && isUuid(search.citation) ? { citation: search.citation } : {}),
  }
}

export function pathParam(a: string, b: string): string {
  return `${a},${b}`
}

/** `[from, to]` for a well-formed `path` value: exactly two UUIDs that differ; otherwise undefined. */
export function parsePath(value?: string): [string, string] | undefined {
  if (typeof value !== "string") return undefined
  const parts = value.split(",")
  if (parts.length !== 2) return undefined
  const [a, b] = parts
  if (!isUuid(a) || !isUuid(b) || a.toLowerCase() === b.toLowerCase()) return undefined
  return [a, b]
}
