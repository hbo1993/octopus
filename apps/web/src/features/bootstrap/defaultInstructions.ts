/** Default modelling instructions for a Claude import. They fill the form; users edit them before each import. */
export const DEFAULT_IMPORT_INSTRUCTIONS = `How to model this client

Built-in types
Octopus has built-in types with their own features. Always use them; never create another type for the same thing.
- "Event": anything that happens on a date (meeting, workshop, visit, call, email, contract signature, go-live). Events have a date, a status (planned or confirmed), an optional channel from the workspace's list (by default Meeting, Call, Email, Chat, Workshop) and an optional "important" star. On the graph an event with a channel shows as its icon on the line between the people involved; the others are hidden until shown. A planned event gets a "Confirm" task.
- "Milestone": a goal with a target date (for example "Pilot live by March"). Milestones have a target date, an owner and a status: not started, in progress, at risk or achieved.
- "Opportunity": a potential sale, extension or new piece of work. Opportunities have MEDPICC fields: metrics, economic buyer, decision criteria, decision process, paper process, identified pain, champion and competition. Add "Stage" and "Value" as ordinary properties when the document gives them.
So do not create types such as Meeting, Workshop, Visit, Goal, Objective, Deal or Pursuit: use Event, Milestone or Opportunity.
Notes and client entries are not types at all:
- Notes are attached to a record, such as a person. Never create a Note, Comment or Remark type.
- Client entries hold information about the engagement as a whole (see the last section).

People
- Every individual involved (client staff, partners, contractors, our own team) is a record of node type "Person". Do not create other node types for people (no "Employee", "Contact" or "Stakeholder").
- Person has at least these properties: "Job title" (shown under the name on the graph), "Start date" (date) and "LinkedIn profile" (URL). Fill a value only when the document states it. The employing company is a group (see Companies), not a property.
- Person has notes switched on.
- Power & interest (Manage closely, Keep satisfied, Keep informed, Monitor) applies to Person. Never set it from the document: people set it later from evidence.

Companies
- Each company (for example Unit8, Capgemini) is a value of the "Company" group. Put each person in the company that employs them; a person has one company. Do not create node types for companies, teams or groups.

Platforms and tools
- Do not create records for platforms or tools (for example Databricks, Foundry). Reflect them in the person's job title, such as "Foundry administrator" or "Head of Platform".

Hierarchy
- When the document states who reports to whom, link the report to the manager with "reports to" (inverse: "leads"). Only link people this way.

Events
- Name each event after what happened, factually and briefly. Set its date when stated. Mark it confirmed if the text says it happened, planned if it is upcoming. Link it to the people involved with "involves". Star it as important only when the document says it was key (a decision, a signature, a turning point).
- A meeting, call, email, chat or workshop on a given day is an event with that channel, linked to everyone who took part; do not create an Interaction type.
- An ongoing collaboration with no date ("works closely with", "works with every day") is not an event: link the people with a "collaborates with" relationship (symmetric).
- Do not create a relationship type per action ("sends contract", "signs contract", "proposes changes"); record those actions as events.

Milestones
- Set the target date when stated, link the milestone to its owner with "has owner", and link events that move it forward with "contributes to".

Opportunities
- Record the opportunity's name, and its stage and value when stated. Link the people involved, using the MEDPICC roles (economic buyer, champion) when the document names them.

Notes
- Useful information about a person that is not a property (how to approach them, what they care about, working style, interests, what was said in a meeting) is a note on that person. Keep each note factual and short. Star it as important only when the document marks it as key.

Client and project information
- The engagement or project as a whole is not a record. Do not create node types for projects, engagements or workstreams.
- Everything about the engagement as a whole goes into client entries, filed under four sections only: "Engagement overview" (context, scope, status), "Goals and priorities" (objectives, sponsor priorities, success), "Ways of working" (rules of engagement, governance, communication) and "Risks and constraints". Keep only the important points, one short plain sentence each, so a reader quickly understands what the project is about and how people work; details about a person or record belong to that record.`

export const MAX_INSTRUCTIONS = 8000
