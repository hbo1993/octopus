import type { RelationshipType } from "@/api/types"

export type CardinalityScope = RelationshipType["cardinality_scope"]
export type DuplicatePolicy = RelationshipType["duplicate_policy"]

/** Display copy only; the server decides validity and the loosening order. */
export const SCOPE_OPTIONS: { value: CardinalityScope; label: string }[] = [
  { value: "global", label: "Overall (default)" },
  { value: "per_active_period", label: "Per active period" },
  { value: "per_context_node", label: "Per context node" },
]

export const DUPLICATE_OPTIONS: { value: DuplicatePolicy; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "flag_overlapping", label: "Flag overlapping (default)" },
  { value: "reject_overlapping", label: "Reject overlapping" },
]

export const MAX_PER_LIMIT = 1000

/**
 * Loosening orders, mirroring SCOPE_LOOSENING_ORDER and DUPLICATE_POLICY_LOOSENING_ORDER in
 * apps/api/octopus/modules/ontology/commands.py. Only used to disable choices the server would
 * reject with tightening_requires_migration; the server still decides.
 */
export const SCOPE_LOOSENING_ORDER: readonly CardinalityScope[] = ["global", "per_active_period", "per_context_node"]
export const DUPLICATE_POLICY_LOOSENING_ORDER: readonly DuplicatePolicy[] = ["reject_overlapping", "flag_overlapping", "allow"]

/** True when moving from `current` to `wanted` would narrow the rule. */
export function tightens<T>(order: readonly T[], current: T, wanted: T): boolean {
  return order.indexOf(wanted) < order.indexOf(current)
}

export const LOOSEN_ONLY_HINT = "Existing rules can be loosened, not tightened."

export function scopeLabel(value: CardinalityScope) {
  return SCOPE_OPTIONS.find((o) => o.value === value)?.label ?? value
}

export function duplicateLabel(value: DuplicatePolicy) {
  return DUPLICATE_OPTIONS.find((o) => o.value === value)?.label ?? value
}

/** One-line summary of a relationship type's rules for read-only lists. */
export function ruleSummary(rt: RelationshipType): string[] {
  const parts: string[] = []
  if (rt.context_types) parts.push(`Context: ${rt.context_types.map((t) => t.label).join(" or ")}`)
  if (rt.max_per_source !== null) parts.push(`At most ${rt.max_per_source} per source`)
  if (rt.max_per_target !== null) parts.push(`At most ${rt.max_per_target} per target`)
  if (rt.max_per_source !== null || rt.max_per_target !== null || rt.cardinality_scope !== "global")
    parts.push(`Scope: ${scopeLabel(rt.cardinality_scope)}`)
  parts.push(`Duplicates: ${duplicateLabel(rt.duplicate_policy)}`)
  return parts
}
