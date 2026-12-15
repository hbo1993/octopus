# Octopus roadmap

Octopus is available as a synthetic-data pilot. You can try the graph and Octopus AI in the DGE demo and explore Time travel with Project Atlas.

## Next

- **More things the agent can do.** Let Octopus AI read full evidence notes, recap what changed since your last sign-in, edit opportunity details, and prepare archive and delete changes behind an explicit confirmation.
- **Claude pilot evaluation.** Run live evaluations on synthetic data and check answer quality, grounding, latency, and cost.

## Done

- **No more Internal Only.** The Internal Only label and its settings are gone from the whole product: entities, relationships, evidence, attributes, types, imports, and Octopus AI. Every record is treated the same, and roles still decide what each person can do. This removes a setting that complicated every screen and kept Octopus AI from using what you recorded. Existing records keep their content; their old Internal Only marks were deleted for good. Open proposed changes should be reloaded before applying.
- **Import a file to set up a workspace.** Upload a spreadsheet, Word, PowerPoint, PDF or text file of sales intelligence. Octopus proposes node types with typed properties, relationship types, groups and opportunity details, each with a passage from the file. An administrator reviews and applies the schema in one step. Octopus then matches people and organizations across the file and the graph, asks about near matches, and stages the records in reviewed batches of 20. Importing an updated file fills missing values without creating duplicates.
- **Roadmap updates.** Every change now includes an update here so users can see what shipped and what remains planned.
- **Graph workspace.** Search and filter in place, inspect node attributes, click legend filters, expand, isolate, hide, and undo view changes. The graph keeps its view while you visit other workspace pages.
- **Groups and layout.** Define and rename reusable groups, lay them out vertically or horizontally, and order members by graph influence.
- **Opportunities and tasks.** Manage MEDPICC notes, champions, and economic buyers. See opportunity-specific badges and relationships on the graph, and assign tasks linked to graph entities.
- **One simple Octopus AI.** Octopus AI is now a single Claude agent that understands plain language. Ask a question and it can search, inspect, count, and connect records, tasks, and opportunities, combine several lookups in one turn, and answer with the sources linked right inside the sentences, so one click focuses the graph on the record behind a statement. Ask it to change the graph, or paste meeting notes, and it prepares the changes for you to review and apply with one click. It never changes the graph by itself. The panel remembers your recent conversation and your latest 50 turns return after a reload. The earlier opt-in checkboxes, separate note capture, and Start a project screen are gone, and this replaces fixed question patterns that missed natural wording.
- **Time travel.** Replay changes directly on the Graph page with the timeline docked below. Search, filter, group, and inspect historical records while keeping Octopus AI beside the graph.

## Later

- **Workspace collaboration.** Explore saved and shared graph views, live updates, and bulk import based on pilot feedback.
- **Engagement intelligence.** Build more proactive opportunity suggestions, periodic briefs, and handover tools.
- **Import follow-ups.** Undo a schema import as one step, map spreadsheet columns by hand, process long files in the background, and share an import with other members.
- **Real-data rollout.** Complete provider and deployment approvals, data retention and deletion controls, and security, accessibility, and performance checks before enabling real client data.
