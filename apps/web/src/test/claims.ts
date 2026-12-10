import type { Claim } from "@/api/types"

/** A default synthetic claim (fact, unverified, manual, active, standard, never reconfirmed). */
export const CLAIM: Claim = {
  claim_type: "fact",
  origin: "manual",
  verification: "unverified",
  lifecycle: "active",
  distribution: "standard",
  asserted_by: "11111111-1111-4111-8111-111111111111",
  asserted_by_name: "Synthetic Editor",
  recorded_at: "2026-01-01T00:00:00Z",
  last_confirmed_at: null,
  evidence_count: 0,
}

export function claim(overrides: Partial<Claim> = {}): Claim {
  return { ...CLAIM, ...overrides }
}
