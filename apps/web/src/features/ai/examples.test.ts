import { describe, expect, it } from "vitest"

import { chatExamples } from "./examples"

const people = [
  { display_name: "Sam Rivera", type: { label: "Person" } },
  { display_name: "Unit8", type: { label: "Company" } },
]

describe("chatExamples", () => {
  it("names real records, never invented ones", () => {
    const examples = chatExamples(people, undefined, true)
    expect(examples).toContain("Summarize what we know about Sam Rivera")
    expect(examples).toContain("How is Sam Rivera connected to Unit8?")
    expect(examples).toContain("How many Person records are in the graph?")
    expect(examples).toContain("Add a planned meeting with Sam Rivera next week")
    expect(examples.join(" ")).not.toMatch(/Jane Doe|Education Ontology/)
  })

  it("uses the selected record when there is one, and offers no change to viewers", () => {
    const examples = chatExamples(people, "Unit8", false)
    expect(examples[0]).toBe("Summarize what we know about Unit8")
    expect(examples.some((e) => e.startsWith("Add"))).toBe(false)
  })

  it("falls back to generic starters in an empty workspace", () => {
    expect(chatExamples([], undefined, true)).toEqual(["What is in this workspace so far?", "Add a person to the graph"])
  })
})
