type ExampleRecord = { display_name: string; type: { label: string } }

/** Example questions built from records that exist in this workspace, so every suggestion works. */
export function chatExamples(records: readonly ExampleRecord[], focusName: string | undefined, canDraft: boolean): string[] {
  const first = records[0]
  const other = records.find((record) => record.type.label !== first?.type.label)
  const examples: string[] = []
  if (focusName) examples.push(`Summarize what we know about ${focusName}`, `Who does ${focusName} work with most closely?`)
  else if (first) examples.push(`Summarize what we know about ${first.display_name}`)
  if (other && !focusName) examples.push(`How is ${first!.display_name} connected to ${other.display_name}?`)
  if (first) examples.push(`List every ${first.type.label} in the graph`)
  else examples.push("What is in this workspace so far?")
  if (canDraft) {
    const target = focusName ?? first?.display_name
    examples.push(target ? `Add a planned meeting with ${target} next week` : "Import a file to build the graph")
  }
  return examples.slice(0, 4)
}
