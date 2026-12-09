export type Distribution = "standard" | "internal_only"

export const DOWNGRADE_COPY =
  "New records will no longer default to Internal Only. Existing records keep their classification."

/** True when saving would change the default from Internal Only to Standard (needs `confirm: true`). */
export function isDowngrade(initial: Distribution | undefined, value: Distribution): boolean {
  return initial === "internal_only" && value === "standard"
}
