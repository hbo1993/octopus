import type { components } from "@/api/schema"

export type MilestoneStatus = components["schemas"]["MilestoneRow"]["milestone_status"]

/** People set the status; linked events never change it. Text and a tone, never colour alone. */
export const MILESTONE_STATUSES: readonly { key: MilestoneStatus; label: string; tone: string }[] = [
  { key: "not_started", label: "Not started", tone: "bg-muted text-muted-foreground" },
  { key: "in_progress", label: "In progress", tone: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200" },
  { key: "at_risk", label: "At risk", tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" },
  { key: "achieved", label: "Achieved", tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" },
]

export function milestoneStatusLabel(status: MilestoneStatus): string {
  return MILESTONE_STATUSES.find((s) => s.key === status)?.label ?? status
}

export function milestoneStatusTone(status: MilestoneStatus): string {
  return MILESTONE_STATUSES.find((s) => s.key === status)?.tone ?? ""
}
