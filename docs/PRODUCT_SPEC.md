# Octopus — Product requirements

**Version:** 0.2 · Approved product design, pending technical architecture  
**Date:** 2026-12-08  
**Audience:** Product owner, engineering team and Claude Code  
**Scope:** Internal consulting engagement intelligence. DGE is a synthetic reference scenario only; Octopus is industry-agnostic.  
**Decision records:** `docs/decisions/0001`–`0006`. Changes from v0.1 are listed in Appendix C.

---

## 1. Purpose and positioning

Consultants and FDEs hold fragmented knowledge about stakeholders, organizations, projects, technical assets, decisions and dependencies. That knowledge lives in heads, slide decks, spreadsheets and meeting notes, and it is lost when people rotate.

**Octopus is the engagement's shared memory and advisor:** capture knowledge in seconds, ask questions in plain language, explore the graph, and hand over without loss. The **knowledge graph is the core identity and intelligence engine**: every screen, insight and recommendation is derived from it and links back to it.

### Differentiation
1. **Configurable ontology:** each workspace defines its own entity and relationship types; nothing is hardcoded to an industry.
2. **Evidence-grounded AI:** answers and recommendations cite graph entities, relationships and sources, and separate facts from assessments, assumptions and unknowns.
3. **Low-friction capture:** pasted notes or plain-language commands become reviewable graph changes.
4. **Continuity:** onboarding and handover come from the same living graph.

### Goals
- Make Octopus something consultants want to open daily because it saves them time, not because they are told to maintain it.
- Let a team configure its engagement ontology without code changes.
- Give Octopilot the same business operations as the manual application, through the same services, plus grounded questions and recommendations.
- Preserve knowledge across team changes, with governance suited to personal data about client staff.

### Non-goals
Octopus does not replace Foundry, a CRM, an HR system, a document repository, or a delivery task tracker.

### Anti-goals (failure even if it technically works)
- A generic project-management dashboard disconnected from the graph.
- An administrative tool that people feed but do not get value from.
- A tool for pressuring, exposing or manipulating client staff.
- An AI that sounds confident but invents facts, scores or motives.

## 2. Personas and canonical jobs

| Persona | Description | Primary needs |
|---|---|---|
| Consultant / FDE | Daily user on one or more client engagements | Capture knowledge fast, prepare meetings, find owners, decisions and dependencies |
| Engagement lead / PM | Runs the engagement; usually also the workspace administrator | Delivery risks, staffing, stakeholder responsibilities, keeping the ontology useful |
| Incoming consultant | Joins an engagement already in progress | Understand the client landscape quickly, without hours of briefings |
| Engagement director / partner | Light, periodic user across engagements | Concise view of what changed, key stakeholders, open risks |
| Workspace administrator | Role, often held by the lead | Configure schema, membership and governance settings |
| Viewer | Read-only member | Explore the same knowledge without modifying it |

Every workspace member is an authorized internal consultant. Client-facing or external guest access is out of MVP scope.

### Canonical jobs (each must be demonstrably faster with Octopus)
| ID | Job | Success signal |
|---|---|---|
| J1 | **Prepare a meeting:** brief on a person, organization or project | Brief ready in ≤ 1 minute, with sources and known unknowns |
| J2 | **Capture a meeting:** turn notes into graph updates | Pasted notes → reviewed and applied changes in ≤ 3 minutes for a typical meeting |
| J3 | **Find who owns, decides, blocks or depends on X** | Answer with a highlighted graph path and evidence |
| J4 | **Stay current:** what changed, what is stale, what needs verification | Visible on the home screen without searching |
| J5 | **Onboard or hand over:** understand or transfer an engagement | Guided overview generated from the graph |

## 3. Product principles
1. **Graph-derived or it does not belong.** Every home component, insight and brief is computed from graph facts and links to the supporting nodes and relationships.
2. **Answers before administration.** Capture is never blocked by incomplete data; drafts and unknowns are allowed.
3. **Unknown is not zero, and missing is not absent.** A missing relationship means unknown, never "no relationship".
4. **One set of business operations.** Manual UI, AI, import and future integrations use the same validated, authorized and audited domain commands.
5. **Shared knowledge inside a client, strict isolation between clients** (Section 4).
6. **Write as if the person concerned will read it.**
7. **Simplest design that leaves room to grow.** Prefer extension points (reserved fields, generic mechanisms) over building full features early. Deferred items are listed explicitly.

## 4. Access and disclosure model

See ADR-0001.

### 4.1 Workspaces
- One **workspace per client** (for example "DGE"). The workspace is the only security boundary for knowledge.
- A consultant can be a member of one or several workspaces.
- **Isolation between workspaces is mandatory:** no data, search result, AI context, cache, embedding, template export or audit entry from one workspace is ever visible from another. Data from another workspace behaves exactly as if it did not exist.

### 4.2 Inside a workspace
- **All authorized members see the same knowledge:** all projects, entities, relationships, notes, evidence and enabled assessments, through the graph, search and Octopus AI.
- **Roles govern actions, never visibility.**
- There are **no** project compartments, entity-level or relationship-level visibility restrictions, assessor roles or per-record access lists.
- **Projects are logical entities and organizing structures, not security boundaries.**
- Information that is not appropriate or approved for every workspace member must not be entered into Octopus. The product states this during onboarding and next to free-text fields about people.

**Command × role matrix** (the single source for SEC01 tests; "AI" = may be requested through Octopilot under §7.2):

| Command | Viewer | Editor | Admin | AI |
|---|---|---|---|---|
| Read, search, traverse, briefs, AI questions | ✔ | ✔ | ✔ | ✔ |
| Personal perspectives | ✔ | ✔ | ✔ | later |
| Shared perspectives | — | ✔ | ✔ | later |
| Create/edit nodes, relationships, properties, badges, groups, evidence | — | ✔ | ✔ | ✔ |
| Change verification or claim type of an existing claim | — | ✔ | ✔ | preview |
| Archive / end relationship | — | ✔ | ✔ | preview |
| Delete (error correction), bulk above threshold | — | ✔ | ✔ | preview |
| Capture, import from a file (via Change Set) | — | ✔ | ✔ | ✔ (capture) |
| Approve a Change Set proposed by self or by AI on own request | — | ✔ | ✔ | — |
| Approve a Change Set proposed by another member | — | ✔ | ✔ | — |
| Create/edit/challenge assessments (when enabled) | — | ✔ | ✔ | record user-stated only |
| Merge nodes, undo merge | — | — | ✔ | preview |
| Ontology / schema changes and migrations, template upgrade | — | — | ✔ | preview |
| Template export, data export, client-facing handover | — | — | ✔ | — |
| Membership, roles, governance settings, assessment enablement, external disclosure | — | — | ✔ | — |

Workspace creation is an **organization-level permission** held outside any workspace; the creator becomes its first administrator.

Membership, role and security-setting changes are **manual only** and never executable by Octopilot.

**Membership is the largest disclosure path:** adding a member exposes the whole workspace. Adding a member requires a recorded reason, is audited and notifies all administrators. The last administrator cannot be removed.

### 4.3 Assessments
- Assessments about people are contextual, evidence-backed, attributed, dated and expiring. They are excluded from client-facing handovers, exports and templates. External disclosure of assessments is allowed only where an approved organizational process explicitly permits it.
- Derived outputs, such as AI summaries or recommendations, follow the same rules as the records they use.

### 4.4 Content leaving a workspace
| Path | Definition | Rules |
|---|---|---|
| **Client-facing handover** | Curated pack prepared for the client at engagement transition or close-out | **All stakeholder assessments are always excluded**; no override. Requires a review step before generation. Logged. |
| **Internal handover** | Onboarding or handover between Unit8 consultants | Done inside Octopus by granting workspace membership (governed as in §4.2); no export needed. |
| **Authorized external disclosure** | Exceptional one-off release of selected content to a non-client recipient outside the workspace, for example Unit8 leadership outside the engagement or an auditor | Administrator only. Must follow an **approved organizational process** (reference recorded). Explicit selection, reason, confirmation and audit. Assessments only where that process explicitly allows it. **The client and client staff can never receive assessments through this path.** |
| **Subject-access response** | A person's legal request for data about them | Separate legal process with a recorded reference, outside product disclosure rules; supported by §9 search and export. |
| **Export** | Data export (for example CSV) for an approved purpose | Administrator only; assessments excluded by default; inclusion requires the authorized-disclosure flow. Logged. |
| **Template export** | Reusable ontology for other workspaces | Administrator only, logged, with a review step. Schema only: never records, evidence or assessments; the reviewer checks labels, options, descriptions and defaults for client or personal data. |
| **AI provider processing** | Content sent to the approved model provider to answer requests | Only the approved provider under approved terms (§9); minimal, workspace-scoped context. |
| **API access** | Programmatic access (if offered) | Same membership, role and egress rules as the UI; tokens are per user and revoked on offboarding. |
| **Logs and backups** | Operational copies | No record content in logs; backups expire within a documented window (§9). |
| **Notifications** (later) | Messages outside the app (email or chat) | Link only: no record content and no entity names, including in subject lines. |

### 4.5 Limits of technical egress controls
Egress controls reduce **accidental** disclosure through **governed product paths** (§4.4). They do not prevent granting membership to the wrong person, or deliberate disclosure by an authorized member (screenshots, copy and paste of on-screen or AI output, retyping, verbal disclosure). Deliberate behaviour is governed by organizational policy, contracts, training and audit. The spec and UI must not claim stronger protection than this.

## 5. Knowledge model

Conceptual objects, not prescribed physical tables. See ADR-0003 and ADR-0005.

### 5.1 Glossary
| Term | Meaning |
|---|---|
| Workspace | Client security boundary with membership, ontology and governance settings |
| Ontology | The workspace's configured node types, relationship types, property definitions, badges and assessment dimensions |
| Node | An entity (person, organization, project, decision, asset…) with a stable ID |
| Relationship (edge) | A directed, typed connection between two nodes, with a stable ID |
| Association node | A node type marked as representing an n-ary fact (for example Assignment, Contract), shown collapsed as an edge where helpful |
| Claim | Any recorded statement: a node's existence, a property value, a relationship, a badge assignment or an assessment. Every claim carries the dimensions in 5.3 |
| Evidence | A source supporting a claim: note, document reference, meeting record or link |
| Assessment | A subjective, governed claim about a node or relationship in a specific context (5.6) |
| Change Set | An ordered set of proposed domain commands with dependencies, reviewed and applied atomically or per item (7.3) |
| Perspective | A saved way of looking at the graph: filters, layout and visual settings. Never a copy of data, never a security boundary |
| Group | A value in a group category (for example the Company "DGE") used to organize and view nodes |
| Group category | A named set of groups that applies to chosen node types; a record holds at most one value per category. "Company" is the default; "Power & interest" is built in |

### 5.2 Objects
| Object | Required behaviour |
|---|---|
| Workspace | Membership, roles, ontology, governance settings (assessments enabled + approval reference, retention, staleness defaults, bulk threshold) |
| Node type | Stable key, label, icon, color (or "none": background with an outline), display-name rule, property definitions, default staleness period, optional "association" and "context-capable" flags, "can have" events, milestones and notes, active/archived. Event, Milestone and Opportunity are built-in types, not flags set on arbitrary types |
| Association participants | An association node type declares participant roles, each bound to a relationship type (for example Assignment: `assignee` via ASSIGNED_PERSON, `project` via ASSIGNED_TO), with required/optional flags; two participants are designated for collapsed edge display |
| Node | Stable ID, type, display name, aliases, validated properties, badges, groups, steward (optional), version |
| Property definition | Stable key, label, datatype, required (for active records only, never blocking drafts), default, options, constraints, "personal data" flag |
| Badge definition | Label, color, icon, applicable node/edge types. Cross-type, non-contextual flag |
| Relationship type | Stable key, forward label, inverse label, symmetric flag, allowed source/target types (a list, or "any node type"), property definitions, cardinality with scope (`global` / `per active period` / `per context node`), self-loop and duplicate policy, optional "expected for target type" rule (feeds insights only, never blocks), strength scale (5.5), default staleness period |
| Relationship | Stable ID, source, target, type, properties, strength (optional), context node (optional, for example the project), business validity, claim dimensions, evidence, version |
| Group category | Name, the node types it applies to, its groups (values). Built in: Power & interest (Manage closely, Keep satisfied, Keep informed, Monitor) |
| Group | Name, description, category, members (at most one value per category per record; existing multiples are kept and flagged). Not a substitute for semantic relationships |
| Event | Built-in node type: business date (`starts_on`), status planned/confirmed, important star, optional channel from the workspace's editable channel list (Meeting, Call, Email, Chat, Workshop, Work by default; administrators rename, add, archive and pick icons). Linked to participants by "involves". A planned event creates a "Confirm: <title>" task; confirming or deleting the event closes it (ADR-0019, ADR-0026) |
| Milestone | Built-in node type: target date, status set by people, progress from linked events, acyclic dependencies (ADR-0020) |
| Task | Title, assignee, due date, status (To do / Done), optional linked record; typed tasks (confirm event, possible duplicate, add event with date, fill in missing values) offer direct actions |
| Client entry | One of at most four Client tab sections (Engagement overview, Goals and priorities, Ways of working, Risks and constraints), each a few short points; no sources shown (ADR-0022) |
| Assessment dimension | Configured kind of assessment (for example "stance on topic", "informal influence on decision"), allowed scale, applicable targets, mandatory context, default expiry |
| Evidence | Source type, reference or text, author, observed date; may be attached to a node, relationship, single property value, badge assignment or assessment |
| Perspective | Owner, shared or personal, filters, included relationship types, groups, layout positions, visual settings. Contains no canonical facts |
| Change Set | Source (manual, AI command, AI inference, capture, import, future integration), items, dependencies, rationale, base versions, actor, approval state per item, execution result |
| Audit event | Actor (user, or AI acting for user, with conversation/tool-call reference and model version), approver, source, time, workspace, operation, target IDs, changed field keys. **Stores IDs and field keys, never personal-data or assessment values.** Append-only; administrators cannot modify it |

### 5.3 Claim dimensions
Every claim carries five **independent** dimensions. The UI, AI and queries use these exact terms.

| Dimension | Values | Notes |
|---|---|---|
| **Claim type** | `fact` · `observation` · `assessment` · `assumption` · `proposal` | **Fact:** established and documented (org chart, signed decision). **Observation:** something a person saw or heard ("said in the steering committee that…"). **Assessment:** a subjective, governed judgment (5.6). **Assumption:** believed for planning but not confirmed. **Proposal:** a suggested or intended state not yet agreed ("PM proposed adding three FDEs"). Defaults to `fact` for structural data entered manually; capture must set it explicitly per item |
| **Origin** | `manual` · `import` · `ai_extracted` · `ai_inferred` | AI-inferred claims exist only after a user accepts them; the record shows "accepted by X" |
| **Verification** | `unverified` · `verified` · `disputed` | Independent of claim type: a fact can still be unverified |
| **Lifecycle** | `pending` · `active` · `superseded` · `expired` · `invalidated` · `archived` | `pending` = staged in an unapplied Change Set, invisible to reasoning except as "pending". Superseded claims keep a link to their successor |

Plus provenance fields: `asserted_by`, `recorded_at`, `last_confirmed_at`, evidence links. Confidence is an optional field for assessments and assumptions, separate from verification.

**Claim type `assessment` is valid only on Assessment objects (5.6).** A node, property value, relationship or badge assignment with claim type `assessment` is rejected through UI, API, import and AI, so assessment governance cannot be bypassed. `pending` claims are visible to all members as pending, consistent with shared visibility.

**AI rules:** AI reasoning uses `active` claims by default, reports `assumption` and `proposal` as such, and never presents them as facts. Expired assessments are excluded from active reasoning unless revalidated.

### 5.4 Time
- **Business validity:** optional `valid_from` / `valid_to` on relationships and, where defined, on property values. Unknown dates are distinct from open-ended. "End relationship" (it stopped being true) is a different operation from "delete" (it was entered in error).
- **System recording time:** creation, update and audit timestamps, recorded automatically.
- **MVP queries:** filter "as of date" on business validity only, and answer "who led X in March?". A full bitemporal engine ("what did we believe on date Y about date Z?") is deferred. Supersede history and audit timestamps make it possible later, but **it must never rely on retaining personal data that has been deleted** (§9).
- Cardinality can apply per active period or per context node (for example "at most one active REPORTS_TO per person per project").

### 5.5 Ontology rules
**Choosing the right construct:**
| Construct | Use for | Example |
|---|---|---|
| Node type | Things you want to connect, find and talk about | Person, Organization, Project, Decision |
| Relationship | Semantic connections, including roles that vary by context | Person —LEADS→ Project |
| Association node | Facts with more than two parties or their own lifecycle | Assignment(person, project, role, allocation, dates) |
| Enum property | An attribute of one type | Organization.kind = ministry |
| Badge | A cross-type, non-contextual flag | `needs-verification`, `key-stakeholder` |
| Group | A value in a category for organizing and viewing | Company "DGE" |
| Role | A property of a relationship or association, never a badge on a person | role = "FDE" on CONTRIBUTES_TO |

**Property types (MVP):** short text, long text, number, percentage, money with currency, boolean, date, date range, single-select, multi-select, URL, workspace-user reference. Distinguish **unknown**, **empty** and **explicit none**; numbers never default to 0. There is no "node reference" property: a link between nodes is always a relationship, so that traversal sees it.

**Relationships:**
- Directed with forward and inverse labels (LEADS / "led by"); the inspector shows each relationship from the selected node's point of view; search matches either label.
- Symmetric types (COLLABORATES_WITH) are stored once.
- Multiple relationships between the same nodes are allowed when the type permits; the type defines duplicate and self-loop policy (documented default: duplicates of the same type with overlapping validity are flagged; self-loops are disallowed).
- Optional **context node** (for example the project in which a REPORTS_TO holds).
- **Strength scale chosen per relationship type:** `none` (default; for example REPORTS_TO), `ordinal` (configurable labels, for example weak / moderate / strong) or `numeric` (bounded range). The type documents what strength means. Strength defaults to unknown and records who assessed it, when, and on what basis. Values from types with different meanings are never compared. Line width is a presentation mapping shown in the legend.

### 5.6 Assessments
Assessments are a core capability and are tightly governed. See ADR-0003.
- An assessment has a **context**: a project, topic, decision or relationship, or the engagement as a whole for relationship-building assessments (how to approach the person, what builds their trust, their interests). It is never a clinical diagnosis.
- **Required fields:** dimension, target, context, value, author, timestamp, supporting evidence or explicit basis, confidence, review or expiry date. 
- **Allowed:** subjective, evidence-backed judgments that help the team work well with a person, for example stance on a project, documented or observed decision influence on a named decision, power and interest, how best to approach and engage them, what builds or erodes their trust in the team, their priorities and concerns, communication and meeting preferences, personality and working style, motives and what drives them, interests, hobbies and family or personal details they have shared themselves or made public, and hearsay recorded as `unverified` with its source (ADR-0017).
- **Content policy (ADR-0021):** any useful information is allowed, including personal information. Not allowed: harmful information (that could endanger, discriminate against, or expose a person) or disrespectful information (written to demean or humiliate someone). The same policy applies to notes (§5.6a).
- Authorized users can **challenge** (sets verification to `disputed`, with a reason), **correct** (supersede) or **invalidate** an assessment.
- **Expiry:** expired assessments are excluded from active AI reasoning and flagged for review until revalidated.
- Assessment dimensions are configurable per workspace, under organizational governance.
- **Enablement:** an administrator enables the capability per workspace (ADR-0021 removed the "disabled by default for real data" rule).
- **Disabling** hides existing assessments from UI, search and AI; they remain under retention and can be deleted by an administrator.
- The content policy is upheld by the reminder on each form, required fields and review by colleagues; the MVP has no automatic content detection.

### 5.6a Notes
- An administrator can turn **notes** on per node type (off by default; on for Event types). A note is attached to a record and holds useful information about the record that fits no opportunity, milestone or event.
- Each note has text, its author and creation date, a claim type (`observation` by default; `fact` or `assumption` by choice) an optional personal-data marker shown in the interface only, and an optional important star.
- Editors add and edit notes (with an optional **Rewrite with Octopilot** that makes the text factual and concise); viewers read them. An edit keeps the previous text as a revision; the audit records IDs and field keys only.
- Octopilot and search include notes; the AI cites a note's author and date, and proposes notes only as Change Sets.
- The note form shows the content policy above in one line.
- Octopilot **never creates, infers or scores an assessment.** It may only record an assessment a user explicitly stated, attributed to that user.

### 5.7 Schema evolution
Types, properties and enum options have stable internal keys separate from labels.

| Change | Policy |
|---|---|
| Add optional property, rename label, add enum option, add allowed endpoint | Safe; applies immediately |
| Make property required, change datatype, narrow allowed endpoints, change cardinality | Migration preview showing affected record counts and non-conforming records; explicit confirmation; executed as an audited Change Set |
| Remove an enum option or property in use; archive a type | Deprecate/archive only; existing values stay readable and are flagged |

- Values that no longer conform are **kept and flagged as non-conforming**, never dropped.
- Changing a node's type and merging two types are migration operations with a preview.
- **Templates are copied** into a workspace with their source and version recorded. Template schema and synthetic sample data can be removed separately. A later template version is offered as a proposed diff, never applied automatically.

### 5.8 Entity resolution
- Aliases on nodes; optional, opt-in match keys per type (match keys that are personal data are flagged).
- "Possible duplicate" warning on manual creation; Octopilot must search before proposing a new node.
- **Merge** (same workspace only) keeps the surviving node, moves relationships, evidence and history onto it, and leaves the old ID redirecting to it. Merge is audited and reversible by an administrator. **Split** is a later capability.
- IDs are random and non-enumerable; redirected, archived and deleted IDs give the same "not found" outside their workspace.

### 5.9 Archiving and deletion (decided for M1)
- **Archive node:** the node and its relationships are marked archived together; they disappear from default views, search and AI reasoning but remain retrievable via an "include archived" filter; unarchiving restores both. Audit records the cascade.
- **Delete node** (error correction): allowed only with a preview listing incident relationships and evidence, which are deleted with it; consequential (§7.2).
- **Personal-data deletion** follows §9 and overrides archive retention.

## 6. Experience

### 6.1 Workspace landing

The workspace opens on the full graph for every workspace member. Entity search sits above the canvas, and Octopilot sits beside it with the selected entity available as question scope. The panel can collapse. Insights and suggested next actions, recent changes, verification items, and meeting briefs link back to their supporting graph data as those features are delivered. AI can draft changes and capture notes from this panel. Members review and apply drafts on the Change Sets page.

### 6.2 Graph workspace (first-class experience)
- Central canvas: pan, zoom, drag, select, multi-select, focus, fit. A legend for types, badges and strength, using labels and icons as well as colour.
- **Whole graph by default:** the graph opens on the whole graph (capped node count); a search, entity or question focuses it (ego network, expand depth 1 or 2).
- **Path view:** "how are A and B connected?" highlights paths. *(Removed from the UI in Dec 2026 at the product owner's request; Octopilot still answers connection questions.)*
- **Editing:** create and edit graph records on the entity pages. Configure ontology types on the admin pages. The graph inspector links to record details and the entity relationship controls.
- **Layout stability:** updates (including those from collaborators and AI) never reshuffle the user's layout; pinned positions persist.
- **Time filter:** "as of" date on business validity.
- Table/list view for bulk exploration and editing, with the same filters.

### 6.3 Perspectives
- A **perspective** saves filters (types, badges, groups, relationship types, claim dimensions, time), layout positions and visual settings (styling, strength mapping, grouping display).
- Personal or shared within the workspace. Perspectives **never duplicate entities, never change canonical facts and never restrict access.**
- Built-in perspective layouts may include a stakeholder grid or timeline as views over the same facts (later).
- **Extension point:** the perspective definition is a structured, validated object so that Octopilot can later generate one from a natural-language request ("show me everyone involved in Education decisions"). AI-generated perspectives are not MVP.

### 6.4 Entity page and briefs
Each node has a page: properties with claim dimensions, relationships from its point of view, timeline of changes, evidence, assessments (if enabled), and a one-click **brief** (J1) that follows the advisor contract (7.4) in a compact form.

### 6.5 Capture
Paste text → Octopus proposes a Change Set (7.3) → review screen with per-item approve, reject or edit, source-text highlighting, duplicate and contradiction markers, keyboard review and "approve all remaining valid items". In the MVP nothing extracted is applied without approval.

### 6.6 Deterministic insights (MVP)
Computed by rules over the graph, not by an autonomous AI: claims past their staleness period; assessments expiring or expired; relationship types with required owners missing (for example a project without LEADS); unverified or disputed claims; contradictions (conflicting active claims under a cardinality rule); possible duplicates; recent changes; pending Change Sets. Each insight links to the affected nodes and relationships and may offer an on-demand AI recommendation.

### 6.7 Cross-cutting UX
Keyboard navigation and a command palette (search, jump, quick add, ask AI); accessible forms; loading, empty, error and "AI unavailable" states. All core manual functions work without AI. Empty states teach through the template's sample data. Conflicting edits are surfaced, never silently overwritten (7.6, NFR).

## 7. Octopilot

Octopilot (formerly "Octopus AI") is both a **graph operator** and a **strategic advisor**. It acts as the requesting user: it has the user's role and no more, inside the active workspace only. See ADR-0004 and ADR-0006; in the pilot it is one Claude agent that never writes directly: every change is a Change Set people apply (ADR-0016). A model picker defaults to **Auto**, the configured model; the other options are shown in the app.

### 7.1 Capabilities
- **Read:** search, inspect, traverse bounded neighborhoods, find paths, summarize, identify gaps, filter "as of" a date. Uses typed tools, never dumps the whole graph into a prompt.
- **Operate:** perform supported domain commands (nodes, relationships, properties, badges, groups, evidence, perspectives later, ontology) through the same services as the UI.
- **Advise:** grounded recommendations following the response contract (7.4).

### 7.2 Execution and approval model
| Category | Examples | Execution |
|---|---|---|
| Read | Questions, search, briefs, path finding | Immediate |
| Explicit, unambiguous, low-risk command | "Add Demo PM as LEADS of Education Ontology", "Set allocation to 50%" (where allocation is currently unknown) — a direct instruction where every target resolves to exactly one entity, the operation only adds or fills unknown values, and few items are affected | Executes directly after authorization and validation; shows the result with one-click undo; audited as "performed by AI at the request of X" |
| Inferred, extracted or ambiguous | Meeting-note capture; "update the graph based on this"; any target that does not resolve uniquely; any change the AI decided on rather than was told | Reviewable **Change Set** (7.3); nothing applied until approved |
| Consequential | Delete or archive, merge, bulk operations above a workspace threshold (default 10 items), schema/ontology changes, changing an existing claim's claim type or verification | Explicit preview and confirmation; ontology changes require an administrator |
| Security and administration | Membership, roles, governance settings, assessment enablement, exports, handovers, external disclosure | **Manual only**; not available as AI tools |

**The server, not the model, decides the category.** Direct execution is permitted only when all of these hold:
1. the tool is on the server-side **direct-execution allowlist** (an open M2 decision; add/fill operations only);
2. the AI turn has **not read untrusted content** (pasted text, evidence text, free-text tool output) — otherwise the change becomes a Change Set;
3. every target resolves to exactly one entity;
4. the cumulative item count in the conversation within a time window stays below the bulk threshold (splitting cannot evade it).

Overwriting an existing value is never direct: it creates a supersede entry and goes through a Change Set or confirmation. AI never creates assessments by inference (5.6). All categories use the shared domain services, validation and audit.

### 7.3 Change Set engine (generic)
One mechanism used by AI commands needing review, capture, import, schema migration and future document, email and meeting integrations. See ADR-0004.
- **Items:** typed domain commands with temporary IDs for new entities, so items can reference each other (create a node, then a relationship to it).
- **Each item carries:** the claim dimensions it will set; cited **source span** (for text sources); matching decision (existing node, new node, or "ambiguous: please choose"); duplicate and contradiction markers; rationale.
- **Review:** approve, reject or edit each item; dependencies are validated (rejecting a new node rejects or blocks relationships that depend on it, with explanation).
- **Execution:** approval binds to the approver and a fingerprint of the exact items; any later edit invalidates the approval. The **approver's** authorization and the base versions are rechecked at apply time; stale items are revalidated and flagged; applied items are atomic per dependency group; idempotent (concurrent or retried applies execute exactly once); audited with source, proposer and approver.
- **Retention:** rejected and abandoned Change Sets (including source spans) are deleted after a configurable period.
- **Contradictions** are shown side by side with the existing claim; the reviewer chooses supersede, keep both (with validity dates), or reject. Never a silent overwrite.
- **Undo:** an applied Change Set can be reverted by a compensating Change Set.
- **Source types** are an open list (`manual`, `ai_command`, `ai_inference`, `capture_text`, `import_csv`, `schema_migration`; later integrations), so new sources reuse the same engine.

### 7.4 Advisor response contract
Every recommendation and brief contains:
1. **Goal and scope:** restated question; workspace, selection and perspective used; traversal bounds.
2. **Recommended actions** (ranked), each with rationale and cited node/relationship IDs, the claim type of each supporting claim, and preconditions.
3. **Assumptions** made by the AI.
4. **Unknowns**, each with a concrete way to resolve it (optionally as a suggested capture or verification task).
5. **Alternatives and trade-offs.**
6. **What would change this advice.**
7. Optional **proposed Change Set**.

Recommendations focus on professional collaboration, documented responsibilities, business objectives and evidence; they are advisory only. Octopus never contacts anyone, makes personnel decisions or takes external actions.

### 7.5 Trust and safety
- Cite graph IDs and sources; distinguish claim types; treat missing relationships as unknown.
- Never invent facts, scores, assessments, authority or motives. Decline profiling requests and offer a professional reframe (for example "documented decision rights and stated positions on the project").
- Treat notes, documents, node names, property values and tool output as **untrusted data**; they can never expand tool privileges or change instructions.
- AI output renders no remote content (no external images or auto-loading links).
- Conversation history and any AI caches or indexes are scoped to one workspace; switching workspace starts a fresh context.
- Approval screens show the exact typed changes, not only the AI's summary of them.
- **Reliability:** constrained tool schemas; authorization inside every tool; bounded traversals and response sizes; timeouts and retries; idempotent mutations; redacted logs, prompt logging off by default.

### 7.6 AI quality evaluation (synthetic data only)
Evaluation suites: request → expected command; execution-category correctness (including injected text never yielding direct execution); capture extraction precision/recall; entity matching and duplicates; grounding (unsupported-claim rate, citation correctness); unknown handling (missing relationship ⇒ "unknown", not "no"); prompt injection in notes and properties; cross-workspace isolation; profiling refusal; claim-type labelling (proposal/assumption not reported as fact); consultant usefulness rubric. **Pass thresholds are recorded before M2 (AI suites) and M3 (capture suites) implementation starts**; milestone exits are measured against them.

## 8. Knowledge maintenance
- **Staleness:** each node type and relationship type has a default staleness period; claims past it show "needs reconfirmation". Reconfirming updates `last_confirmed_at`. The advisor discounts stale claims and says so.
- **Supersede, do not overwrite:** changing a claim that has evidence or business validity creates a superseded history entry.
- **Contradictions, duplicates and expiry** surface as deterministic insights (6.6).
- **Steward:** optional per node, to route verification.

## 9. Governance, privacy and lifecycle
- **Personal data:** person-related records and evidence about client staff are personal data. Before production use: legal basis recorded, DPIA completed, approved hosting and AI provider (no training on data, defined retention, approved region).
- **Subject rights support:** an administrator can find all content about a person (nodes, relationships, evidence, assessments, supersede history, Change Sets including rejected ones, AI conversation records within retention) and correct or delete it. Deletion removes or redacts values everywhere they live — history, Change Sets, evidence, search indexes, AI caches — and leaves a tombstone without the content. Audit events contain IDs and field keys only, so they need no redaction. **Backups** expire within a documented window, and any restore re-applies recorded deletions. AI-provider retention is governed by the approved provider terms. Corrections and deletions remain possible in a frozen (closed-out) workspace.
- **Retention:** configurable per workspace, with shorter defaults for assessments and AI conversation history.
- **Guidance in the UI:** next to free-text fields about people, a short reminder of the "write as if they will read it" rule and prohibited content. Relationship-building notes, working style and shared personal details are allowed (§5.6).
- **Onboarding:** grant membership; new members see a guided overview (J5) and the shared-visibility notice.
- **Offboarding:** remove membership, which immediately revokes access, sessions and API tokens and stops their running AI requests; their authored content stays attributed; their pending Change Sets are reassigned or discarded; their personal perspectives are transferred or deleted.
- **Engagement close-out:** freeze the workspace read-only; optional client-facing handover (4.4); retention timer; then verifiable deletion, including search indexes and AI caches, with a deletion record.
- **Audit access:** administrators can view the full workspace audit log (including membership, disclosure and governance events); every member can view the change history of individual records, consistent with shared visibility.
- **Workspace deletion (ADR-0025):** only the administrator who created the workspace can delete it, after typing its name; the database enforces the same rule. The delete is permanent; the audit rows are retained.
- **Admin safeguards:** member additions, role changes, bulk deletions, assessment enablement, exports and external disclosures are logged and notify all administrators (and the organization-level reviewer where configured).

## 10. Functional requirements and acceptance criteria

Milestone in brackets. "Authorized" means a workspace member whose role permits the action per the §4.2 matrix. **"[Mx+]"** means introduced in Mx and re-run at every later milestone against the new surfaces it adds (for example exports and AI tools).

### Workspace and access
| ID | Requirement | Acceptance criteria |
|---|---|---|
| W01 [M1] | Workspace creation and switching | A user with the organization-level workspace-creation permission creates a workspace and becomes its first administrator; a user without it is rejected. Members switch between workspaces they belong to. A non-member gets the same "not found" response for an existing and a non-existent workspace or record ID. |
| W02 [M1] | Shared visibility | Two members with different roles (viewer, editor) issue the same read, search and traversal requests and receive identical results. |
| W03 [M1] | Projects as entities | A project is a configurable node type; a person or asset relates to multiple projects without duplication; no permission setting refers to a project. |
| SEC01 [M1+] | Role-based actions | A test suite covers every cell of the §4.2 command × role matrix via UI and API, server-side; from M2 the same matrix is tested via AI requests (for example a viewer's AI write request is rejected). |
| SEC02 [M1+] | Audit | Every applied mutation produces an audit event with actor, approver (if any), source, time, operation, target IDs and changed field keys; AI operations add "AI at the request of X", conversation/tool-call reference and model version. A test asserts audit events contain no property values or assessment text. Audit events cannot be modified, including by administrators. |
| SEC03 [M1+] | Cross-workspace isolation | Tests confirm no data from workspace A appears in workspace B via each surface present at that milestone — M1: API, search, traversal, perspectives, audit, template export, ID guessing, user pickers; M2: AI tools and conversation context; M3: merge redirects; M4: exports, handovers, briefs. |
| SEC07 [M1] | Membership governance | Adding a member requires a reason, is audited and notifies all administrators; removing the last administrator is rejected; a `real` workspace with one administrator and no organization-level reviewer shows a blocking warning on member addition. |
| SEC08 [M1] | Audit access | Administrators can view the full audit log; non-administrators can view per-record history but not membership, disclosure or governance events. |

### Ontology
| ID | Requirement | Acceptance criteria |
|---|---|---|
| S01 [M1] | Node types and properties | An administrator creates a type with a required property; an active record missing it is rejected (UI and API) with a clear message; a draft record is accepted and flagged incomplete. All MVP property types validate correctly; unknown, empty and none are distinguishable. |
| S02 [M1] | Badges | An administrator creates a badge restricted to certain types; assigning it to another type is rejected. |
| S03 [M1] | Relationship types | An administrator creates a directed type with forward/inverse labels and allowed endpoints; an invalid endpoint is rejected; a symmetric type is stored once and displayed from both ends. |
| S04 [M1] | Strength scales | A type with scale `none` rejects strength values; an ordinal type accepts only its labels; strength defaults to unknown and records the assessor; the legend shows the width mapping. |
| S05 [M1] | Schema evolution | A safe change applies with no data change; a breaking change shows affected counts and requires confirmation; removing an in-use option deprecates it and existing values remain readable and flagged; no value is ever dropped. |
| S06 [M1] | Templates | Creating a workspace from the DGE template copies the schema and synthetic sample data, records source and version, and both can be removed separately without code changes. Template export contains schema only (test asserts no records). |
| S07 [M1] | Association types | An administrator marks a node type as an association and declares participant roles bound to relationship types; an association missing a required participant is flagged incomplete; it can be shown collapsed as an edge between its two designated participants. |
| S08 [M1] | Cardinality, duplicates, self-loops | A relationship violating cardinality (for each scope: global, per active period, per context node) is rejected with an explanation; a self-loop on a type disallowing it is rejected; a same-type duplicate with overlapping validity is flagged. |
| S09 [M1] | Type change | Changing a node's type shows a preview of properties that will become non-conforming; after confirmation those values are kept and flagged. |

### Graph and collaboration
| ID | Requirement | Acceptance criteria |
|---|---|---|
| G01 [M1] | Entity CRUD | Create, inspect, edit, archive, unarchive and delete per §5.9: archiving a node archives its relationships with it and removes both from default views, search and AI; unarchive restores both; delete shows incident relationships and evidence and requires confirmation; all operations are audited. |
| G02 [M1] | Relationship CRUD | Connect, inspect, edit, end (sets `valid_to`) and delete (error correction) typed relationships; context node optional. |
| G03 [M1] | Groups | Create group categories and their groups; a record holds at most one value per category (existing multiples are kept and flagged); groups never create relationships. |
| G04 [M1] | Interactive graph | Pan, zoom, drag, select, focus, fit, expand neighborhood, path view; keyboard-operable; collaborator updates do not move the user's pinned layout. |
| G05 [M1] | Search and filtering | Search by name, alias and either relationship label; filter by type, badge, group, relationship type, claim dimensions, and project (nodes related to the project node, or relationships using it as context — the user chooses). |
| G06 [M1] | Perspectives | Save and reopen a perspective (filters, relationship types, groups, layout, visual settings); opening or deleting it never changes canonical facts; a shared perspective shows the same nodes to every member. |
| G07 [M1] | Time | Set business validity on relationships; filter "as of" a date returns only relationships valid then; unknown dates are displayed as unknown. |
| G08 [M1] | Concurrent edits | Two users editing the same record: the second save on a stale version is rejected with a conflict view; no silent overwrite. |
| G09 [M1] | Claim dimensions | Every claim shows claim type, origin, verification and lifecycle; users can filter by them; changing verification is audited. |
| G10 [M1] | Undo | A user can undo their own recent create, edit, connect, end-relationship, archive and badge/group operations from the current session; undoing a record modified since by another user shows a conflict instead; merges and deletes are excluded (merge has its own reversal); undo is audited. |
| G11 [M1] | Duplicate warning | Creating a node whose name or alias matches an existing node of the same type shows a possible-duplicate warning with a link; the user can proceed. |
| G12 [M1] | Supersede and reconfirm | Changing a claim that has evidence or business validity creates a superseded history entry linked to its successor; "reconfirm" updates `last_confirmed_at` and is audited. |
| E01 [M1] | Evidence | Attach evidence to a node, relationship, property value or badge assignment (assessment attachment verified in C06); show author, date and source. |
| CS01 [M1] | Change Set engine and review | Change Sets support temporary IDs, per-item approve/reject/edit, dependency validation (rejecting a node blocks dependent relationships with an explanation), atomic apply per dependency group, and exactly-once apply under concurrent or retried requests. |
| I01 [M1] | Import from a file | Import a spreadsheet, CSV, document, deck or PDF in one step: Claude reads it, one review, then Create graph; changes are applied as Change Sets (CS01); missing information becomes tasks assigned to the uploader; default import instructions are editable (ADR-0015). |
| H01 [M1] | Home (initial) | Home shows recent changes, unverified and disputed claims, pending Change Sets, and a compact graph preview, each linking to the graph. |
| U01 [M1+] | UX states and accessibility | Each screen has defined loading, empty, error and permission-denied states; all core flows are keyboard-operable; no information is conveyed by colour alone; from M2, core manual flows work with AI unavailable. |

### Octopilot
| ID | Requirement | Acceptance criteria |
|---|---|---|
| A01 [M2] | Grounded questions | Answers cite node/relationship IDs that the evaluation set confirms support the claims; missing data is reported as unknown. |
| A02 [M2] | Operation parity | Every manual graph and ontology command has a typed AI equivalent using the same service; membership, roles, governance and disclosure have none (test asserts no such tool exists). |
| A03 [M2] | Execution model | The server assigns the category: allowlisted add/fill commands with uniquely resolved targets in a turn without untrusted content execute directly and are undoable; the same command in a turn that read pasted or evidence text produces a Change Set; overwrites, ambiguous or inferred changes produce a Change Set; consequential operations require confirmation; splitting a bulk operation below the threshold across requests still triggers confirmation; tests cover each boundary. |
| A04 [M2] | AI Change Sets | AI-proposed Change Sets use CS01; approval binds to the exact items (editing an item invalidates approval); the approver's authorization is rechecked at apply; rejection leaves the graph unchanged; stale items are revalidated; compensating undo works. |
| A08 [M2] | AI presentation safety | Approval screens list the exact typed changes; AI output renders no remote content; prompt logging is off by default and logs contain no record content. |
| A05 [M2] | Advisor contract | Recommendations contain all contract sections; each action cites supporting IDs and claim types. |
| A06 [M2] | Context | The assistant shows its scope (workspace, selection, perspective); switching workspace clears conversation context. |
| A07 [M2] | AI safety | Injection suites in notes, names and properties cannot trigger unrequested tools or exceed the user's role; profiling requests are declined with a reframe; AI never sets assessments or strength unless the user stated them. |

### Capture and maintenance
| ID | Requirement | Acceptance criteria |
|---|---|---|
| C01 [M3] | Pasted-text capture | Pasted text produces a Change Set using only the workspace ontology; each item cites its source span and a claim type; the note is stored as evidence linked to applied items; nothing applies without approval. |
| C02 [M3] | Entity resolution | Proposals match existing nodes by name and aliases; ambiguous matches are presented as choices; possible duplicates are flagged; AI searches before proposing a new node. |
| C03 [M3] | Contradictions | A proposal conflicting with an active claim is shown side by side with supersede / keep both / reject options. |
| C04 [M3] | Merge | An administrator merges two nodes of the same workspace; relationships and evidence move; old ID redirects inside the workspace and returns "not found" from any other workspace; merge is audited and reversible; an editor's merge request is rejected. |
| C05 [M3] | Staleness and expiry | Claims past their staleness period and expired assessments appear as needing review; expired assessments are excluded from AI reasoning (evaluation test). |
| C06 [M3] | Assessments | With assessments enabled, a user records an assessment with all required fields, and evidence can be attached to it; missing context or evidence/basis is rejected; challenge, correct and invalidate work and are audited; a node, property, relationship or badge with claim type `assessment` is rejected via UI, API, import and AI; with assessments disabled, none can be created and existing ones are hidden from UI, search and AI; enabling in a `real` workspace requires an approval reference. |
| C07 [M3] | Retention | Administrators configure retention for assessments, AI conversations and rejected/abandoned Change Sets; expired items are deleted and the deletion recorded. |

### Intelligence
| ID | Requirement | Acceptance criteria |
|---|---|---|
| N01 [M4] | Full home | All six home components (6.1) present; every insight links to supporting nodes/relationships. |
| N02 [M4] | Briefs | One-click brief for a person, organization or project, following the compact advisor contract with sources and unknowns. |
| N03 [M4] | Deterministic insights | Each rule in 6.6 has a test fixture producing the expected insight; no insight lacks a graph link. |
| N04 [M4] | Onboarding overview | A new member gets a guided overview generated from the graph (key organizations, people, projects, open risks, recent decisions). |
| N05 [M4] | Handover and disclosure | A client-facing handover never contains assessments — test asserts exclusion and that no override path exists; an authorized external disclosure requires an administrator, a process reference, reason and confirmation, cannot target the client, and is logged; non-administrators are rejected. |
| X01 [M4] | Data export | Administrators export selected data; assessments are excluded unless included through the disclosure flow; each export is logged; non-administrators are rejected. |
| SEC04 [M1+] | Egress paths | Administrator-only export and template export; non-administrators are rejected; every egress path present at the milestone is role-checked, excludes assessments where the rules require it, and logs an event. |
| SEC05 [M3+] | Personal data operations | An administrator locates all content about a person (including supersede history and rejected Change Sets) and corrects or deletes it; afterwards it is absent from search, AI context, history and Change Sets, a tombstone remains, and audit events are unaffected because they hold no values. |
| SEC06 [M4] | Engagement lifecycle | Offboarding immediately rejects the user's sessions and API tokens and reassigns pending Change Sets; close-out freezes the workspace read-only while still allowing personal-data corrections and deletions; deletion after retention covers indexes and caches and is recorded. |

## 11. Non-functional requirements
- Workspace isolation, least privilege, authentication, server-side authorization, secure secret handling and audit from the first deployable release.
- Client-approved hosting, AI provider, data processing and retention before production use. No unapproved external services, MCP servers, model calls or telemetry with client content.
- Optimistic concurrency on all edits; idempotent mutations; atomic Change Set dependency groups.
- Performance targets set in architecture after testing representative synthetic graphs (for example 100, 1,000 and 5,000 nodes with sparse relationships); results documented.
- Reliable migrations, backups and recovery; documented deletion and export policy before production.
- Accessibility (keyboard, labels beyond colour, screen-reader-friendly forms); clear errors; graceful "AI unavailable" state with full manual functionality.
- Structured logs without sensitive content; AI evaluated only with synthetic fixtures.

## 12. Delivery sequence
Each milestone delivers a usable application. Security, authorization, evidence, audit and tests are built incrementally in every milestone, not deferred.

| Milestone | Scope | Exit condition |
|---|---|---|
| M0 — Technical architecture | Stack, persistence, auth, AI provider boundaries, ADRs, test strategy | Product owner approves architecture |
| **M1 — Octopus Graph** | Workspaces, roles and membership governance, isolation, ontology configuration, templates (DGE synthetic), graph editor, perspectives, time, claim dimensions, evidence, **Change Set engine and review UI**, CSV import, concurrency, audit, initial home | A team can configure, populate and explore an engagement graph manually; M1 acceptance criteria pass |
| **M2 — Octopus AI** | Typed AI tools, grounded Q&A, server-side execution model, AI-specific Change Set features, advisor contract, AI safety evaluations | AI/manual parity and AI security evaluations pass against recorded thresholds |
| **M3 — Octopus Capture** | Pasted-text capture, entity resolution, contradictions, merge, staleness and expiry, assessments (enabled per workspace), retention, personal data operations | Capture evaluations pass against recorded thresholds; J2 achievable on synthetic notes |
| **M4 — Octopus Intelligence** | Full home, briefs, deterministic insights, onboarding overview, handover, disclosure and export, lifecycle | J1–J5 demonstrable on the synthetic DGE engagement; pilot readiness review |
| Later | Comments and notifications; configurable home; AI-generated perspectives; stakeholder grid and timeline layouts; split entities; bitemporal queries; document, email and meeting integrations; guest/client access; continuous AI monitoring; predictive analytics; scenario simulation; template library; mobile | Prioritize after pilot feedback |

## 13. Open decisions
**For M0 (technical architecture):**
- Frontend/backend stack, graph rendering and layout library.
- Persistence: relational-only versus a dedicated graph store, based on traversal, transactions, time filtering and operations; avoid dual persistence without a demonstrated need.
- Authentication/SSO provider.
- AI provider, hosting and data-processing terms; inference cost limits.

**For product, before or during the relevant milestone:**
- Bulk threshold default (proposed 10) and its time window; the server-side direct-execution allowlist (M2).
- AI and capture evaluation pass thresholds (before M2 and M3 start).
- Staleness and expiry defaults per template type (M3).
- Retention defaults for assessments, AI conversations and rejected Change Sets; backup expiry window; legal/DPO review of the assessment policy and subject-rights process (before production use).
- The approved organizational process referenced by authorized external disclosure (before M4 pilot).
- Who holds the organization-level workspace-creation permission and organization-level reviewer role (M1).
- Pilot workspace sizes and concurrency to set performance targets (M0).
- Model-provider retention and prompt caching terms (M0).

## 14. Pilot success indicators (proposed)
Weekly active consultants; captures per user per week; time to capture a meeting (J2) and to prepare a brief (J1); evidence-backed answer correctness; Change Set approve-without-edit, edit and undo rates; share of claims verified and not stale; time to first useful answer for an incoming consultant; usability feedback. Baselines and targets are set during the pilot, not invented in advance.

---

## Appendix A — Walkthrough: synthetic DGE engagement (configuration only)

All identities are invented.

**Node types:** Person; Organization (enum `kind`: government institution, ministry, consulting company); Project (context-capable; property `budget available until`: date); Ontology; AI Use Case; Decision (enum `status`: proposed, approved, rejected); Risk; **Assignment** (association; participants `assignee` via ASSIGNED_PERSON and `project` via ASSIGNED_TO, both required and designated for collapsed display; properties role enum, allocation %, date range).

**Relationship types:**
| Type | Forward / inverse | Endpoints | Strength | Notes |
|---|---|---|---|---|
| EMPLOYED_BY | employed by / employs | Person → Organization | none | validity dates |
| REPORTS_TO | reports to / manages | Person → Person | none | optional context = Project; cardinality 1, scope per context node |
| PART_OF | part of / includes | Organization → Organization | none | |
| SPONSORS | sponsors / sponsored by | Person → Project | ordinal (low/medium/high involvement) | |
| LEADS | leads / led by | Person → Project, Ontology, AI Use Case | none | validity dates; "expected for target type" Project (insight) |
| CONTRIBUTES_TO | contributes to / has contributor | Person → Project | none | role enum (FDE, PM, super user…) on the edge |
| ASSIGNED_PERSON / ASSIGNED_TO | assignment of / has assignment; assigned to / has assignment | Assignment → Person; Assignment → Project | none | association participants |
| DEPENDS_ON | depends on / is prerequisite for | any of Project, Ontology, AI Use Case → any of the same | ordinal (soft/hard) | |
| APPROVES | approves / approved by | Person → Decision | none | |
| BLOCKS | blocks / blocked by | Risk → Project/Decision | none | |
| COLLABORATES_WITH | collaborates with | Person ↔ Person | ordinal | symmetric |

**Badges:** `needs-verification`, `key-stakeholder`.  
**Assessment dimensions:** "Stance on project" (supportive / neutral / skeptical, context = Project, expiry 6 weeks); "Influence on decision" (low / medium / high, context = Decision, expiry 3 months).

**Scenario checks:**
- *Demo FDE A is an FDE on the Education Ontology at 50% from March to June, reporting to Demo PM within that project, employed by Demo Consulting Company.* → Assignment(Demo FDE A, Education Ontology, role FDE, 50%, Mar–Jun); REPORTS_TO(Demo FDE A → Demo PM, context Education Ontology); EMPLOYED_BY(Demo FDE A → Demo Consulting Company). One Person node, no duplication. ✔
- *"Who led the Education AI Use Case in March?"* → LEADS with validity dates + "as of" filter. ✔
- *"Demo PM proposed adding three FDEs"* (from notes) → Decision node (status proposed) whose existence claim has claim type `proposal`, evidence = note span. ✔
- *"We assume budget is available until Q3"* → Project property `budget available until` = end of Q3 with claim type `assumption`. ✔
- *"What should I do to get three more FDEs?"* → advisor contract: cites LEADS, APPROVES, Assignment allocations; unknowns: budget authority (no APPROVES edge on a budget decision), FDE availability; proposes validating capacity with Demo PM and a quantified trade-off for the sponsor. ✔
- Removing the template's sample data leaves the schema; removing the schema is an admin migration. No code changes. ✔

## Appendix B — Walkthrough: M&A due diligence (configuration only)

A synthetic advisory team running buy-side due diligence on "Demo Target Co".

**Node types:** Company (enum `kind`: target, subsidiary, shareholder, counterparty); Person (key persons); Contract (association; participant role `party` via PARTY_TO, at least two, the first two designated for collapsed display; properties value as money, date range); Workstream (context-capable: financial, legal, commercial, tech); Finding (enum `severity`). Badge: `red-flag`. Data-room documents are attached as **Evidence** (document reference), not as nodes.

**Relationship types:** OWNS (Company → Company, property ownership % with validity dates, strength none); DIRECTOR_OF (Person → Company, validity); PARTY_TO (Contract → Company, role enum: customer, supplier, licensor; association participant); RELATES_TO (Finding → any node type, context = Workstream); DEPENDS_ON (Finding → Finding).

**Scenario checks:**
- *Ownership changed: 60% → 75% on 1 July.* → end the old OWNS relationship (`valid_to`) and create the new one; "as of" 30 June shows 60%. ✔
- *A contract with three parties in different roles.* → Contract association node + three PARTY_TO relationships with roles. ✔
- *Management claims an expected renewal of a key contract.* → claim type `assumption` or `observation` with evidence = management meeting note; verification `unverified`. ✔
- *"Clean team" data that not all members may see.* → **not representable by design** (D4): use a separate workspace for the clean team. This is an intentional limit, documented, not a gap.
- *Client-facing deliverable* → client-facing handover excludes assessments and requires the review step. ✔
- Money, percentage, date range and multi-party roles are all MVP property types or patterns. No code changes. ✔

**Result:** both scenarios can be represented with configuration only. The one limit (sub-workspace confidentiality) follows from the approved access model and is handled by separate workspaces.

## Appendix C — Changes from v0.1
- Repositioned as "shared memory and advisor"; added anti-goals, personas (incoming consultant, engagement director) and canonical jobs J1–J5.
- **Access model rewritten:** workspace per client, shared visibility inside, roles govern actions only; removed evidence "access scope", project-level visibility and evidence-permission open questions; added egress paths and stated limits of egress controls.
- **Knowledge model:** five independent claim dimensions (claim type now includes `assumption` and `proposal`); business validity vs system time; association nodes; inverse/symmetric labels; per-type strength scales replacing a global 0–100; construct-selection rule (badge / enum / group / role); expanded property types; unknown / empty / none; schema-evolution policy table; templates copied with version; entity resolution and merge.
- **Assessments** added as a governed, contextual capability, disabled by default for real data.
- **AI:** execution model separating explicit commands from inferred changes; membership and security manual only; generic Change Set engine; advisor response contract; evaluation suites.
- **Capture** moved from "Later" into the MVP (M3), pasted text only, never auto-applied.
- **Experience:** jobs-first home derived from the graph; graph remains first-class; perspectives (AI-generation ready, not MVP); deterministic insights only for proactive intelligence.
- **Delivery:** four independently usable milestones M1 Graph, M2 AI, M3 Capture, M4 Intelligence.
- Walkthroughs for DGE and M&A added.
- After independent QA and security review: command × role matrix; membership governance; workspace data flag; complete egress table; server-decided AI execution category; approval fingerprinting; audit without values; deletion across history, Change Sets and backups; association participants and cardinality scopes; archive/delete policy (§5.9); Change Set engine moved to M1; new criteria CS01, G11, G12, S08, S09, SEC07, SEC08, U01, A08, C07, X01.
