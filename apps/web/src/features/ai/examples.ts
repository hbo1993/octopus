type ExampleRecord = { display_name: string; type: { label: string } }

/** What the selected record is, from built-in type flags only (never from type names, so any ontology works). */
export type ExampleFocus = {
  name: string
  kind: "event" | "milestone" | "opportunity" | "record"
  /** The record's type allows linked events (a timeline worth asking about). */
  hasEvents?: boolean
}

export type SuggestionKind = "summary" | "people" | "count" | "add" | "ask"
/** `label` is shown; `prompt` is what goes into the message box (it names the record, so the answer is grounded). */
export type Suggestion = { label: string; prompt: string; kind: SuggestionKind }

/**
 * Starter questions. With a selected record they follow what kind of record it is (an event, a milestone, an
 * opportunity or any other record); without one they name real records in this workspace, so every suggestion
 * works. Only questions Octopilot's read tools answer, and changes it can draft, are offered; viewers get no changes.
 */
export function chatExamples(records: readonly ExampleRecord[], focus: ExampleFocus | undefined, canDraft: boolean): Suggestion[] {
  if (focus) return focusExamples(focus, canDraft).slice(0, 4)
  const first = records[0]
  const other = records.find((record) => record.type.label !== first?.type.label)
  const examples: Suggestion[] = []
  if (first) examples.push(ask(`Summarize what we know about ${first.display_name}`, "summary"))
  if (other) examples.push(ask(`How is ${first!.display_name} connected to ${other.display_name}?`, "people"))
  if (first) examples.push(ask(`How many ${first.type.label} records are in the graph?`, "count"))
  else examples.push(ask("What is in this workspace so far?", "ask"))
  if (canDraft) examples.push(ask(first ? `Add a planned meeting with ${first.display_name} next week` : "Add a person to the graph", "add"))
  return examples.slice(0, 4)
}

function focusExamples({ name, kind, hasEvents }: ExampleFocus, canDraft: boolean): Suggestion[] {
  switch (kind) {
    case "event":
      return [
        { label: "Summarize this event", prompt: `Summarize the event ${name}`, kind: "summary" },
        { label: "Who was involved", prompt: `Who was involved in ${name}?`, kind: "people" },
        { label: "Decisions and next steps", prompt: `What decisions or next steps are recorded for ${name}?`, kind: "ask" },
        ...(canDraft ? [{ label: "Plan a follow-up", prompt: `Plan a follow-up to ${name} next week`, kind: "add" as const }] : []),
      ]
    case "opportunity":
      return [
        { label: "Summarize this opportunity", prompt: `Summarize the opportunity ${name}`, kind: "summary" },
        { label: "Key stakeholders", prompt: `Who are the key stakeholders for ${name}?`, kind: "people" },
        { label: "Gaps in MEDPICC", prompt: `Which MEDPICC elements are missing or weak for ${name}?`, kind: "ask" },
        ...(canDraft ? [{ label: "Plan a meeting", prompt: `Add a planned meeting about ${name} next week`, kind: "add" as const }] : []),
      ]
    case "milestone":
      return [
        { label: "Where this milestone stands", prompt: `What is the status of the milestone ${name}?`, kind: "summary" },
        { label: "Linked events and dependencies", prompt: `Which events and milestones is ${name} linked to?`, kind: "people" },
        { label: "Who owns it", prompt: `Who owns ${name}, and who is involved?`, kind: "people" },
      ]
    default:
      return [
        { label: "Summarize this record", prompt: `Summarize what we know about ${name}`, kind: "summary" },
        { label: "Explore its relationships", prompt: `Who does ${name} work with?`, kind: "people" },
        ...(hasEvents ? [{ label: "Recent activity", prompt: `What happened recently with ${name}?`, kind: "ask" as const }] : []),
        ...(canDraft ? [{ label: "Plan a meeting", prompt: `Add a planned meeting with ${name} next week`, kind: "add" as const }] : []),
      ]
  }
}

function ask(prompt: string, kind: SuggestionKind): Suggestion {
  return { label: prompt, prompt, kind }
}
