import { describe, expect, it } from "vitest"

import { chatExamples } from "./examples"

const people = [
  { display_name: "Sam Rivera", type: { label: "Person" } },
  { display_name: "Unit8", type: { label: "Company" } },
]
const prompts = (focus: Parameters<typeof chatExamples>[1], canDraft = true) => chatExamples(people, focus, canDraft).map((s) => s.prompt)

describe("chatExamples", () => {
  it("names real records, never invented ones", () => {
    const examples = prompts(undefined)
    expect(examples).toContain("Summarize what we know about Sam Rivera")
    expect(examples).toContain("How is Sam Rivera connected to Unit8?")
    expect(examples).toContain("How many Person records are in the graph?")
    expect(examples).toContain("Add a planned meeting with Sam Rivera next week")
    expect(examples.join(" ")).not.toMatch(/Jane Doe|Education Ontology/)
  })

  it("uses the selected record when there is one, and offers no change to viewers", () => {
    const examples = chatExamples(people, { name: "Unit8", kind: "record" }, false)
    expect(examples[0]).toEqual({ label: "Summarize this record", prompt: "Summarize what we know about Unit8", kind: "summary" })
    expect(examples.some((e) => e.kind === "add")).toBe(false)
    // Workspace-wide counts are not offered while a record is in context.
    expect(examples.some((e) => e.kind === "count")).toBe(false)
  })

  it("follows the record's built-in kind, never its type name", () => {
    expect(prompts({ name: "Kick-off call", kind: "event" })).toEqual([
      "Summarize the event Kick-off call",
      "Who was involved in Kick-off call?",
      "What decisions or next steps are recorded for Kick-off call?",
      "Plan a follow-up to Kick-off call next week",
    ])
    expect(prompts({ name: "Platform renewal", kind: "opportunity" })[1]).toBe("Who are the key stakeholders for Platform renewal?")
    expect(prompts({ name: "Go-live", kind: "milestone" })[0]).toBe("What is the status of the milestone Go-live?")
    expect(prompts({ name: "Sam Rivera", kind: "record", hasEvents: true })).toContain("What happened recently with Sam Rivera?")
  })

  it("falls back to generic starters in an empty workspace", () => {
    expect(chatExamples([], undefined, true).map((s) => s.prompt)).toEqual(["What is in this workspace so far?", "Add a person to the graph"])
  })
})
