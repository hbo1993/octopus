export type Distribution = "standard" | "internal_only"

export const DOWNGRADE_COPY =
  "New records will no longer default to Internal Only. Existing records keep their classification."

/** Server limit for the downgrade reason (same as membership reasons). */
export const DOWNGRADE_REASON_MAX = 500

export const DOWNGRADE_REASON_MESSAGE = "A reason is required."

/** True when saving would change the default from Internal Only to Standard (needs `confirm: true` and a `reason`). */
export function isDowngrade(initial: Distribution | undefined, value: Distribution): boolean {
  return initial === "internal_only" && value === "standard"
}
