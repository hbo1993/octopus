import { z } from "zod"

import { isUuid } from "@/features/workspaces/api"

/**
 * The graph view state an AI "show me X" action could set (plan M1.5 decision 8): the graph route's
 * URL search. "show me X" = `{ focus: X }`.
 * The toolbar, the keyboard and later AI actions all navigate with this object. Selection and
 * expansions stay session-local.
 */
export interface GraphSearch {
  focus?: string
  opportunity?: string
  depth?: 1 | 2
  citation?: string
  assistant?: true
  replayAt?: string
  replayItem?: string
}

/** Route `validateSearch`: keeps well-formed values only (a malformed or hand-edited URL never errors). */
export function parseGraphSearch(search: Record<string, unknown>): GraphSearch {
  const replayAt = typeof search.replayAt === "string" && z.iso.datetime({ offset: true }).safeParse(search.replayAt).success ? search.replayAt : undefined
  return {
    ...(typeof search.focus === "string" && isUuid(search.focus) ? { focus: search.focus } : {}),
    ...(typeof search.opportunity === "string" && isUuid(search.opportunity) ? { opportunity: search.opportunity } : {}),
    ...(search.depth === 2 || search.depth === "2" ? { depth: 2 as const } : {}),
    ...(search.assistant === true || search.assistant === "true" ? { assistant: true as const } : {}),
    ...(replayAt ? { replayAt } : {}),
    ...(replayAt && typeof search.replayItem === "string" && isUuid(search.replayItem) ? { replayItem: search.replayItem } : {}),
    ...(typeof search.citation === "string" && isUuid(search.citation) ? { citation: search.citation } : {}),
  }
}

