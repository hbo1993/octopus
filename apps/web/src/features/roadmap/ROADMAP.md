# Octopus roadmap

Octopus is available as a synthetic-data pilot. You can try the graph and Octopus AI in the DGE demo and explore Time travel with Project Atlas.

## Next

- **Broader workspace questions.** Extend open-ended questions to full evidence notes and show the relevant part of the graph with sources.
- **Opportunity and project follow-ups.** Ask what changed on a particular opportunity or project since your last sign-in, then draft a follow-up task from the answer.
- **More actions from chat.** Extend reviewed changes to more entity attributes, relationships, opportunities, and tasks, with a preview before changes are applied.
- **Claude pilot evaluation.** Run the live Anthropic evaluations on synthetic data and check answer quality, project modeling, grounding, latency, and cost.

## Done

- **Import a file to set up a workspace.** Upload a spreadsheet, Word, PowerPoint, PDF or text file of sales intelligence. Octopus proposes node types with typed properties, relationship types, groups and opportunity details, each with a passage from the file. An administrator reviews and applies the schema in one step. Octopus then matches people and organizations across the file and the graph, asks about near matches, and stages the records in reviewed batches of 20. Importing an updated file fills missing values without creating duplicates.
- **Roadmap updates.** Every change now includes an update here so users can see what shipped and what remains planned.
- **Project kickoff.** Review a model from a synthetic project brief, confirm missing types, and stage source-backed entities and relationships for approval.
- **Graph workspace.** Search and filter in place, inspect node attributes, click legend filters, expand, isolate, hide, and undo view changes. The graph keeps its view while you visit other workspace pages.
- **Groups and layout.** Define and rename reusable groups, lay them out vertically or horizontally, and order members by graph influence.
- **Opportunities and tasks.** Manage MEDPICC notes, champions, and economic buyers. See opportunity-specific badges and relationships on the graph, and assign tasks linked to graph entities.
- **Octopus AI.** Ask supported questions about relationships, opportunity details, tasks, entity attributes, and evidence metadata. Follow citations on the graph and return to your private chat history.
- **Natural chat with Claude opt-in.** In synthetic workspaces, Claude can combine bounded, read-only graph tools to answer varied questions; Octopus renders cited server-owned findings and keeps Internal Only data local with a clear provider label. Prior graph context is rechecked against current record status and classification before egress; graph questions cannot be answered with uncited model text. Greetings still route to chat when note-capture opt-in is enabled. The default-off control discloses chat-text and eligible Standard graph-context egress; note capture keeps its separate opt-in.
- **Reviewed changes from chat.** Draft supported entities, links, opportunities, and tasks from requests or meeting notes. Review the proposed changes before applying them.
- **Time travel.** Replay changes directly on the Graph page with the timeline docked below. Search, filter, group, and inspect historical records while keeping Octopus AI beside the graph.

## Later

- **Workspace collaboration.** Explore saved and shared graph views, live updates, and bulk import based on pilot feedback.
- **Engagement intelligence.** Build more proactive opportunity suggestions, periodic briefs, and handover tools.
- **Import follow-ups.** Undo a schema import as one step, map spreadsheet columns by hand, process long files in the background, and share an import with other members.
- **Real-data rollout.** Complete provider and deployment approvals, data retention and deletion controls, and security, accessibility, and performance checks before enabling real client data.
