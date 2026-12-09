import { describe, expect, it } from "vitest"

import type { PropertyDef } from "@/api/types"

import cases from "../../../../../fixtures/validation/property_cases.json"
import { compileProperty, compileSchema } from "./compileSchema"

interface Case {
  datatype: string
  constraints: Record<string, unknown>
  options?: { key: string; label: string; order: number; deprecated: boolean }[]
  input: unknown
  valid: boolean
  code?: string
  existing?: unknown
  member_ids?: string[]
}

function def(c: Pick<Case, "datatype" | "constraints" | "options">, extra: Partial<PropertyDef> = {}): PropertyDef {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    key: "p",
    label: "P",
    description: null,
    datatype: c.datatype,
    required_for_complete: false,
    is_personal_data: false,
    distribution_default: "standard",
    default_value: null,
    is_temporal: false,
    options: c.options ?? [],
    constraints: c.constraints,
    display_order: 1,
    version: 1,
    ...extra,
  }
}

describe("compileSchema", () => {
  it("agrees with shared fixture cases", () => {
    const all = cases as unknown as Case[]
    expect(all.length).toBeGreaterThan(100)
    const disagreements: string[] = []
    for (const c of all) {
      const result = compileProperty(def(c), { existing: c.existing, memberIds: c.member_ids }).safeParse(c.input)
      if (result.success !== c.valid) disagreements.push(`${c.datatype} ${JSON.stringify(c.input).slice(0, 60)} expected valid=${c.valid}`)
    }
    expect(disagreements).toEqual([])
  })

  it("reports the server's code for the M1.2 datatypes, steps and precisions", () => {
    const m12 = new Set(["money", "date_range", "user_ref"])
    const subset = (cases as unknown as Case[]).filter(
      (c) => !c.valid && (m12.has(c.datatype) || c.code === "step_mismatch" || c.code === "precision_not_allowed"),
    )
    expect(subset.length).toBeGreaterThan(30)
    const mismatches: string[] = []
    for (const c of subset) {
      const result = compileProperty(def(c), { existing: c.existing, memberIds: c.member_ids }).safeParse(c.input)
      const codes = result.success ? [] : result.error.issues.map((i) => (i as { params?: { code?: string } }).params?.code)
      if (codes.length !== 1 || codes[0] !== c.code) mismatches.push(`${c.datatype} ${JSON.stringify(c.input).slice(0, 60)} want ${c.code} got ${codes.join(",")}`)
    }
    expect(mismatches).toEqual([])
  })

  it("checks user references against members only when the members are known", () => {
    const ref = def({ datatype: "user_ref", constraints: {} })
    const input = { state: "value", value: "55555555-5555-4555-8555-555555555555" }
    expect(compileProperty(ref).safeParse(input).success).toBe(true) // the server decides
    expect(compileProperty(ref, { memberIds: [] }).safeParse(input).success).toBe(false)
  })

  it("draft mode allows missing required properties; complete mode does not", () => {
    const required = def({ datatype: "short_text", constraints: {} }, { required_for_complete: true })
    expect(compileSchema([required], "draft").safeParse({}).success).toBe(true)
    expect(compileSchema([required], "complete").safeParse({}).success).toBe(false)
    expect(compileSchema([required], "complete").safeParse({ p: { state: "value", value: "x" } }).success).toBe(true)
    // server rule: Empty and Not applicable both answer a required property
    expect(compileSchema([required], "complete").safeParse({ p: { state: "empty" } }).success).toBe(true)
    expect(compileSchema([required], "complete").safeParse({ p: { state: "none" } }).success).toBe(true)
  })

  it("never coerces locale numbers", () => {
    const num = def({ datatype: "number", constraints: {} })
    expect(compileSchema([num], "draft").safeParse({ p: { state: "value", value: "1,5" } }).success).toBe(false)
  })
})
