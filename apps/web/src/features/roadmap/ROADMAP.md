# Octopus roadmap

Octopus is available as a synthetic-data pilot. You can try the graph and Octopus AI in the DGE demo and explore Time travel with Project Atlas.

## Next

- **More things the agent can do.** Let Octopus AI read full evidence notes, recap what changed since your last sign-in, edit opportunity details, and prepare archive and delete changes behind an explicit confirmation.
- **Claude pilot evaluation.** Run live evaluations on synthetic data and check answer quality, grounding, latency, and cost.

## Done

- **One rule for every record.** Every record is treated the same, and roles still decide what each person can do. Open proposed changes should be reloaded before applying.
- **Import a file to set up a workspace.** Upload a spreadsheet, Word, PowerPoint, PDF or text file of sales intelligence. Octopus proposes node types with typed properties, relationship types, groups and opportunity details, each with a passage from the file. An administrator reviews and applies the schema in one step. Octopus then matches people and organizations across the file and the graph, asks about near matches, and stages the records in reviewed batches of 20. Importing an updated file fills missing values without creating duplicates.
- **Planned events.** An administrator can mark a node type as an event type; the demo has one called Event. Each event has a date and is planned or confirmed, and links to the people and organizations involved. Events start hidden on the graph; show them from the legend, and links to a planned event are dotted until it is confirmed. Creating a planned event adds a "Confirm: …" task for you, due the day after. Confirming the event closes the task, moving the date moves the due date, and closing the task doesn't confirm the event. The inspector lists each node's latest events, upcoming plans first. Octopus AI can prepare an event or its confirmation for you to review, and always calls a planned event a plan.
- **Who you are in a workspace.** The first time you open a workspace, Octopus asks which person represents you, so tasks created for you are assigned to you. Pick an existing record or create your own in the Unit8 group.
- **Power / interest.** An administrator can turn on power / interest for a node type. Each record of that type can then be marked Manage closely, Keep satisfied, Keep informed or Monitor, or left empty. Each value has its own badge on the node (a star, thumbs-up, megaphone or eye) and a toolbar button hides or shows all badges. The layout menu can group the graph by power / interest. Importing a workspace from a file proposes power / interest for people types only, and the demo's Person type has it on. Octopus AI can prepare the value for you to review.
- **Assessments for working with people.** The planned assessments can record how best to approach someone, what builds their trust, their working style and motives, personal details they shared, and hearsay marked as unverified. Sensitive personal data and leverage framing stay out. The reminder on notes about people says this.
- **Roadmap updates.** Every change now includes an update here so users can see what shipped and what remains planned.
- **Graph workspace.** Search and filter in place, inspect node attributes, click legend filters, expand, isolate, hide, and undo view changes. The graph keeps its view while you visit other workspace pages.
- **Groups and layout.** Define and rename reusable groups, lay them out vertically or horizontally, and order members by graph influence.
- **Opportunities and tasks.** Manage MEDPICC notes, champions, and economic buyers. See opportunity-specific badges and relationships on the graph, and assign tasks linked to graph entities.
- **One simple Octopus AI.** Octopus AI is now a single Claude agent that understands plain language. Ask a question and it can search, inspect, count, and connect records, tasks, and opportunities, combine several lookups in one turn, and answer with the sources linked right inside the sentences, so one click focuses the graph on the record behind a statement. Ask it to change the graph, or paste meeting notes, and it prepares the changes for you to review and apply with one click. It never changes the graph by itself. The panel remembers your recent conversation and your latest 50 turns return after a reload. The earlier opt-in checkboxes, separate note capture, and Start a project screen are gone, and this replaces fixed question patterns that missed natural wording.
- **Time travel.** Replay changes directly on the Graph page with the timeline docked below. Search, filter, group, and inspect historical records while keeping Octopus AI beside the graph. Today's recap now includes the changes recorded just before you open it, even when the server clock runs slightly behind the database.

## Later

- **Workspace collaboration.** Explore saved and shared graph views, live updates, and bulk import based on pilot feedback.
- **Engagement intelligence.** Build more proactive opportunity suggestions, periodic briefs, and handover tools.
- **Import follow-ups.** Undo a schema import as one step, map spreadsheet columns by hand, process long files in the background, and share an import with other members.
- **Real-data rollout.** Complete provider and deployment approvals, data retention and deletion controls, and security, accessibility, and performance checks before enabling real client data.
