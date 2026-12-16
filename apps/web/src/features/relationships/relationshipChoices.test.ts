import { describe, expect, it } from "vitest"

import type { RelationshipType } from "@/api/types"

import { relationshipChoices } from "./relationshipChoices"

const PERSON = "t-person"
const PROJECT = "t-project"
const ref = (id: string) => ({ id, key: id, label: id })

function rt(key: string, extra: Partial<RelationshipType> = {}): RelationshipType {
  return {
    id: `id-${key}`,
    key,
    label: key,
    description: null,
    color: null,
    forward_label: `${key} fwd`,
    inverse_label: `${key} inv`,
    is_symmetric: false,
    allow_self_loop: false, is_acyclic: false, is_ownership: false,
    context_types: null,
    max_per_source: null,
    max_per_target: null,
    cardinality_scope: "global",
    duplicate_policy: "flag_overlapping",
    source_types: null,
    target_types: null,
    archived_at: null,
    version: 1,
    ...extra,
  }
}

const person = { nodeTypeId: PERSON, id: "p1", name: "Demo PM" }
const project = { nodeTypeId: PROJECT, id: "j1", name: "Education Ontology" }

describe("relationshipChoices", () => {
  it("offers both directions and only allowed types", () => {
    const leads = rt("leads", { forward_label: "leads", inverse_label: "is led by", source_types: [ref(PERSON)], target_types: [ref(PROJECT)] })
    const owns = rt("owns", { source_types: [ref(PROJECT)], target_types: [ref(PERSON)] })
    const orgOnly = rt("org_only", { source_types: [ref("t-org")], target_types: [ref("t-org")] })
    const any = rt("related_to", { forward_label: "relates to", inverse_label: "is related from" })

    const choices = relationshipChoices(person, project, [leads, owns, orgOnly, any])

    expect(choices.map((c) => `${c.typeKey}:${c.direction}`)).toEqual(["leads:forward", "owns:inverse", "related_to:forward", "related_to:inverse"])
    const first = choices[0]
    expect(first.sentence).toEqual({ subject: "Demo PM", verb: "leads", object: "Education Ontology" })
    expect([first.sourceId, first.targetId]).toEqual(["p1", "j1"])
    const inverse = choices[1]
    expect([inverse.sourceId, inverse.targetId]).toEqual(["j1", "p1"])
    expect(inverse.sentence.subject).toBe("Demo PM")
  })

  it("inverse entry uses the inverse label from the from-node's point of view", () => {
    const leads = rt("leads", { forward_label: "leads", inverse_label: "is led by", source_types: [ref(PERSON)], target_types: [ref(PROJECT)] })
    const [c] = relationshipChoices(project, person, [leads])
    expect(c).toMatchObject({ direction: "inverse", sentence: { subject: "Education Ontology", verb: "is led by", object: "Demo PM" }, sourceId: "p1", targetId: "j1" })
  })

  it("excludes self-loops unless the type allows them", () => {
    const strict = rt("a")
    const loop = rt("b", { allow_self_loop: true })
    const keys = relationshipChoices(person, person, [strict, loop]).map((c) => c.typeKey)
    expect(keys).toEqual(["b", "b"])
    expect(relationshipChoices(person, { ...person, id: "p2" }, [strict])).toHaveLength(2)
  })

  it("lists symmetric types once and skips archived types", () => {
    const sym = rt("collaborates", { is_symmetric: true, forward_label: "works with", inverse_label: "works with", source_types: [ref(PERSON)], target_types: [ref(PERSON)] })
    const old = rt("old", { archived_at: "2026-01-01T00:00:00Z" })
    const choices = relationshipChoices(person, { nodeTypeId: PERSON, id: "p2", name: "Other" }, [sym, old])
    expect(choices).toHaveLength(1)
    expect(choices[0]).toMatchObject({ typeKey: "collaborates", direction: "forward" })
  })

  it("swaps ids for an inconsistent symmetric type so the posted direction is allowed", () => {
    const odd = rt("odd", { is_symmetric: true, source_types: [ref(PERSON)], target_types: [ref(PROJECT)] })
    const choices = relationshipChoices(project, person, [odd])
    expect(choices).toHaveLength(1)
    expect([choices[0].sourceId, choices[0].targetId]).toEqual(["p1", "j1"])
    const straight = relationshipChoices(person, project, [odd])
    expect([straight[0].sourceId, straight[0].targetId]).toEqual(["p1", "j1"])
  })

  it("works with type ids only", () => {
    const [c] = relationshipChoices({ nodeTypeId: PERSON }, { nodeTypeId: PROJECT }, [rt("x", { source_types: [ref(PERSON)], target_types: [ref(PROJECT)] })])
    expect(c.sourceId).toBe("")
  })
})
