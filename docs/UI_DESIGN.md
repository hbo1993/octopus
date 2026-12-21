# Octopus — UI and frontend design

**Status:** Accepted (product owner, 2026-12-08), with Phase 2 approval refinements
**Date:** 2026-12-08
**Inputs:** `PRODUCT_SPEC.md` v0.2 (approved), ADR-0001…0006, `ARCHITECTURE.md` §1a (canonical conventions, which this document follows), §5.3, §7 and §10 (proposed). Revised after lead review (decisions recorded in §10).
**Scope:** Experience, information architecture, screens, frontend architecture, graph library spike, accessibility, performance, testing, milestone mapping. Design only; no application code. All examples use the synthetic DGE scenario ("Demo PM", "Education Ontology"). Nothing here is DGE-specific: every type, label, colour and icon shown comes from workspace ontology data.

---

The pilot opens on the full graph. Search focuses a named entity or alias without leaving the canvas. Octopilot (formerly "Octopus AI") is a collapsible right panel with a model picker (Auto by default) with in-place links to graph citations. The graph inspectors show record details and link to entity pages for editing. The screen sketches below also cover later features.

## 1. Experience principles and visual direction

### 1.1 Principles
1. **The graph is home.** Every list item, insight, citation and brief line resolves to nodes or relationships and opens them on the canvas in one click or keystroke (`G` from anywhere opens the graph focused on the current context).
2. **Answers before administration.** Capture and editing never block on completeness. Drafts are saved and flagged "incomplete". Required fields only block when a record becomes active.
3. **Calm density.** Consultants scan a lot of information. Use a tight 4 px spacing grid, 13–14 px body text, quiet chrome and strong hierarchy. Show metadata on demand, not by default.
4. **Truthful by construction.** Unknown is shown as "Unknown", never as 0, blank or a missing edge. Pending, assumption and proposal states are always shown with a text label.
5. **Keyboard first, pointer friendly.** Every action can be reached from the command palette (⌘K / Ctrl+K). Every drag has a single-pointer alternative (WCAG 2.5.7).
6. **Never move the user's things.** Layout, selection, scroll position, open panels and draft edits survive live updates, AI actions and refetches.
7. **AI is a colleague in a side panel, not a takeover.** All core manual flows work with AI disabled or unavailable.

### 1.2 Visual direction
- **Character:** "ink on paper". Neutral warm-grey surfaces, one deep ink-teal accent (the product identity), and node colours taken from the ontology. Chrome stays monochrome so ontology colours carry meaning on the canvas.
- **Typography:** Inter (variable, with tabular numerals for counts, dates and percentages) for UI. JetBrains Mono for IDs, typed change payloads and keyboard hints. Fonts are **self-hosted** in the bundle: no font CDN or other third-party request (CLAUDE.md, external services). Scale: 12 / 13 / 14 / 16 / 20 / 24 px, with only two weights (450 and 600).
- **Colour tokens** (CSS variables mapped to Tailwind, one set per theme):

| Token group | Examples | Notes |
|---|---|---|
| Surface | `--bg`, `--surface-1/2/3`, `--border-subtle`, `--border-strong` | Warm greys. Dark theme uses deep blue-grey, not pure black |
| Text | `--fg`, `--fg-muted`, `--fg-faint` | Every text and background pair is ≥ 4.5:1. `--fg-faint` is only for non-essential text at ≥ 3:1 |
| Accent | `--accent`, `--accent-fg`, `--focus-ring` | Focus ring is 2 px, ≥ 3:1 against adjacent colours (WCAG 2.4.13 as a stretch goal) |
| Semantic | `--ok`, `--warn`, `--danger`, `--info` | Always paired with an icon and text |
| Claim | `--claim-pending`, `--claim-disputed` | Used with a glyph and label, never alone |
| Ontology palette | `--onto-1 … --onto-16` | A curated set of 16 hues, each tuned for light and dark (≥ 3:1 against the canvas). Type and badge editors pick from this palette (see Issues §I-7) |

- **Light and dark** themes come from the same tokens. The default follows the OS setting and can be toggled with `⌘⇧L`. The canvas restyles from the tokens without re-running layout.
- **Motion:** 120–180 ms ease-out for panels and highlights. No bouncing or spring physics on the canvas. Live-update arrivals get a single 600 ms halo. `prefers-reduced-motion` turns animation into instant changes. Layout never animates on its own; it animates only when the user explicitly runs a layout.

- **Page frame (as built, Dec 2026):** every workspace tab uses `Page` and `PageHeader` (`src/components/layout/Page.tsx`): one 24 px / 600 title, an optional count and one-line description, actions on the right, one width (`max-w-6xl`, or `max-w-4xl` for settings pages). Colour is reserved for data (node types, badges, statuses); chrome such as toolbar and page icons stays monochrome. Single-choice values in the inspector use `InlineChoice`: the value as text with a small edit button that opens the choices. Buttons and labels are sentence case (13 px, 600); the graph toolbar uses borderless buttons in groups, with a muted fill for the pressed state; colour fills are kept for primary actions.

**As built, Dec 2026 refresh (supersedes the colours above where they differ):** app background #F7F8FA, canvas #FAFBFC with a 20px dot grid, surfaces #FFFFFF / #F4F5F7, text #18181B / #626B79, borders #E6E8EC / #D4D8E0, indigo accent #4F46E5 (hover #4338CA, soft #EEF2FF); tokens in `apps/web/src/index.css`. Inter for UI text (brand faces only on the wordmark); page titles 20px/600, panel titles 15px/600, controls 13px/500. Buttons 7px radius (pills only for tags and statuses), menus and popovers 11–12px with `shadow-menu`, floating canvas controls use `.float-surface`. Graph: 48px header, one row with search, Time travel and Ask Octopilot; a floating toolbar top-left (Filters popover, icon tools with tooltips); Legend bottom-left; zoom bottom-right.

### 1.3 Showing claim dimensions without noise
Claim dimensions use one shared component, **ClaimMarks**, in two densities.

- **Compact (lists, canvas, table cells):** shows marks only for *notable* values, as glyph + short label (the label hides at narrow widths but stays in the accessible name):

| Dimension | Notable values shown compactly | Glyph + label |
|---|---|---|
| Claim type | observation, assumption, proposal, assessment | `◔ Obs` · `◇ Assumption` · `◈ Proposal` · `◎ Assessment` (fact shows nothing) |
| Verification | verified, disputed | `✓ Verified` · `⚠ Disputed` (unverified shows nothing compactly but is counted in filters and home) |
| Lifecycle | pending, superseded, expired, invalidated, archived | Dashed outline + `Pending` text. Other values show a text tag |
| Origin | ai_extracted, ai_inferred | `✦ AI` with "accepted by X" in the tooltip |
| Staleness (derived, M3) | past staleness period | `↻ Reconfirm` |

- **Full (inspector claim row, opened with `i` or a click):** shows all four dimensions as labelled fields, plus provenance (`asserted_by`, `recorded_at`, `last_confirmed_at`), evidence count and confidence (assessments and assumptions only). This satisfies G09 ("every claim shows…") without filling every row with five chips.

## 2. Information architecture and routes

### 2.1 Routes (TanStack Router, typed search params)
```text
/workspaces                      workspace picker (members' workspaces only)
/workspaces/new                  create workspace (org-level permission)
/w/:workspaceId/home             jobs-first home
/w/:workspaceId/graph            ?focus=<nodeId>&depth=1|2&p=<perspectiveId>&asOf=YYYY-MM-DD
                                 &sel=n:<id>,r:<id>&view=canvas|table&path=<idA>,<idB>
                                 &f=<encoded filter state>
/w/:workspaceId/entities/:nodeId               entity page  (#brief opens the brief tab)
/w/:workspaceId/relationships/:relId           redirects to /graph?sel=r:<id>&focus=<source>
/w/:workspaceId/groups[/:groupId]              group management (editors and admins; read-only for viewers)
/w/:workspaceId/ontology/{types|relationships|badges|assessments|templates}[/:key]
/w/:workspaceId/changes                        Change Set inbox (pending, applied, rejected)
/w/:workspaceId/changes/:changeSetId           review screen
/w/:workspaceId/capture                        paste notes (M3)
/w/:workspaceId/import                         import from a file (one step, ADR-0015)
/w/:workspaceId/perspectives
/w/:workspaceId/admin/{members|roles|governance|audit}
```
- The workspace ID is in every URL. Changing it **clears the whole TanStack Query cache, the Zustand stores (except theme), the undo stack and the AI conversation** (A06, SEC03).
- A non-member workspace or a foreign or unknown record ID shows the **same** "Not found" page with the same copy and timing. It never says "no access" (W01).
- Graph URLs are shareable within a workspace. They encode the view, never facts.

### 2.2 Global shell
```text
┌────────────────────────────────────────────────────────────────────────────────────┐
│ ◉ Octopus  [DGE ▾]               ⌕ Search or command…  ⌘K        ⇅ 3 pending  ✦ AI  ◐ ⓤ │
├──────┬─────────────────────────────────────────────────────────────┬───────────────┤
│ ⌂ Home│                                                             │ Octopilot     │
│ ◎ Graph│                     route outlet                            │ (collapsible, │
│ ⇅ Changes│                                                           │  ⌘J)          │
│ ✚ Capture│                                                           │               │
│ ▤ Perspectives│                                                      │               │
│ ◫ Groups│                                                            │               │
│ ⛭ Ontology│                                                          │               │
│ ⚙ Admin │                                                            │               │
└──────┴─────────────────────────────────────────────────────────────┴───────────────┘
```
- **Workspace switcher** (`⌘⇧W`) lists only the user's workspaces. There is no data-flag tag: every workspace is treated the same way (ADR-0023). "Create workspace" appears only for holders of the org-level permission.
- **Command palette** (`⌘K`, cmdk; M1 slice M1.10) has these sections: Jump to (nodes by name or alias, perspectives, routes), Search relationships (either label), Actions (context-aware: "Connect selected…", "Expand", "Archive…"), Quick add (§3g), and Ask AI ("Ask: …" with the typed text; hidden when AI is unavailable). Results show type icon, type label, ClaimMarks and the "led by Demo PM" context line.
- **Pending Change Set indicator** (`⇅ 3 pending`) counts pending Change Sets in the workspace, with the user's own ones first. It updates over SSE. This is an in-app derived count, not a notification system (notifications are "Later" in the spec).
- **Nav rail** collapses to icons. Ontology and Admin are visible to all roles. Non-admins can read the ontology; Admin shows a permission-denied page for non-admins (§3j).
- **Shared-visibility banner** appears once per new member: "Everyone in this workspace sees everything here, including assessments when enabled. Don't enter anything not appropriate for every member." It must be acknowledged before the first edit.

### 2.3 Common states
Every data region uses `<QueryBoundary>` with five explicit slots:

| State | Pattern |
|---|---|
| Loading | Skeletons shaped like the content. Canvas shows a faint node skeleton and "Loading neighborhood…" after 300 ms |
| Empty | Teaches the next step. In a template workspace it offers "Explore sample data" and "Remove sample data" (admin) |
| Error | Plain message, Problem Details `type` mapped to copy, Retry, and the request ID in small mono text. No record content is logged to the console |
| Permission denied (action) | Viewers see the same data. Edit affordances render **disabled with a reason** ("Editors and admins can connect nodes") in primary places and are omitted from context menus. A server `403 forbidden_action` shows a toast and reverts the optimistic change |
| AI unavailable | AI panel shows "Octopilot is unavailable. Everything else works." with a Retry. AI entry points are hidden in the palette and Home; capture review of existing Change Sets still works |
| Access removed | When the server closes the SSE stream because membership was removed or the session revoked (ARCHITECTURE §1a), or a request returns `401` or a `404` for the workspace itself (not just a record): a full-page state "You no longer have access to this workspace" with [Go to my workspaces]. The client immediately clears the workspace's query cache, stores, undo stack, AI conversation and session-stored canvas state. Unsaved drafts are discarded, and the page says so. A plain network drop instead shows a "Reconnecting…" banner with backoff |
| Frozen workspace (M4) | Read-only banner. Edit controls disabled with "Workspace closed out". Personal-data corrections stay available to admins |

## 3. Screens

### 3a. Jobs-first Home
```text
┌ Home · DGE ───────────────────────────────────────────────────────────────────────┐
│ ✦ Ask Octopus…  "Who decides on the Education Ontology budget?"     [Scope: Workspace]│ (1)
├───────────────────────────────────────┬───────────────────────────────────────────┤
│ Needs attention              (4)       │ Graph preview · "Education steering" ▾     │ (3)
│  ⚠ 2 disputed claims        →          │   ○─────●─────○                            │
│  ◇ 5 unverified LEADS       →          │    \   Demo PM  \                          │
│  ⇅ 3 pending Change Sets    →          │     ○ Education Ontology ○                 │
│  ↻ 7 stale claims (M3)      →          │                       [Open graph  G]      │
│  ⚑ Project without LEADS (M4 insight) │                                            │
├───────────────────────────────────────┼───────────────────────────────────────────┤
│ Since your last visit (Tue 14:02)  (2) │ Prepare a meeting                    (5)   │
│  + Demo FDE A ─CONTRIBUTES_TO→ Edu Ont │  [Pick person / org / project ⌕]  Brief ↵  │
│  ✎ Decision "Add 3 FDEs" status       │  Recent: Demo PM · Demo Ministry           │
│  ✦ AI added allocation 50% (by you)   │                                            │
├───────────────────────────────────────┴───────────────────────────────────────────┤
│ Quick capture  [Paste meeting notes…                                 ] [Capture ⌘↵] (6)│
│                or type "Demo PM leads Education Ontology"                           │
└────────────────────────────────────────────────────────────────────────────────────┘
```
- Numbers refer to the six spec §6.1 components. Every row opens `/graph?focus=…&sel=…` with the relevant elements highlighted. Aggregate rows ("5 unverified LEADS") open the **table view** with that filter applied and a "Show on canvas" toggle.
- "Since your last visit" uses a per-user `last_seen_at` (server-side), grouped by actor and source (manual, AI, import, capture).
- **M1 subset (H01):** graph preview, recent changes, unverified and disputed claims, pending Change Sets, plus a quick-add box that uses the deterministic grammar (§3g, slice M1.10). **M2** adds the AI entry. **M3** adds paste capture, contradictions and duplicates. Stale and expiring items reach Home in slice M3.2, when staleness and expiry exist. **M4 (N01)** adds deterministic insights with on-demand "Recommend ✦", meeting preparation briefs and the onboarding overview card for new members (N04).
- States: an empty workspace shows a starter (import a document, load the demo, or add records manually). AI unavailable hides (1) and leaves the other components intact. An insight with no graph link is a bug and is never rendered (N03).

### 3b. Graph workspace
```text
┌ Graph ─────────────────────────────────────────────────────────────────────────────┐
│ [Perspective: Unsaved ▾] [Filters (3) ▾] [As of: today ▾] [Layout: Organic ▾] [Path ⇢] │
│ [Depth 1|2]  [Canvas | Table]  [⤢ Fit] [⌖ Focus]  [⇲ Pin all] [↶ Undo ▾] 5 updates ●│
├────────────┬──────────────────────────────────────────────────────┬──────────────────┤
│ Legend     │                                                      │ Inspector        │
│ ● Person   │        ◆ Demo Ministry                               │ (3c)             │
│ ■ Project  │          │ part of                                   │                  │
│ ◆ Org      │        ◆ Demo Agency ─employs→ ● Demo PM            │                  │
│ ▲ Decision │                                  │ leads             │                  │
│ ⬡ Assignment (collapsed as edge)              ▼                   │                  │
│ ── strength: SPONSORS low│med│high           ■ Education Ontology  │                  │
│ ┄┄ pending  ⚠ disputed          ╎ (pending) contributes│                  │
│ Badges: ★ key-stakeholder                    ● Demo FDE A          │                  │
├────────────┴──────────────────────────────────────────────────────┴──────────────────┤
│ Accessible list (toggle ⌥L): focused node · neighbors grouped by relationship label     │
└────────────────────────────────────────────────────────────────────────────────────┘
```
**Encodings (all from ontology data):**
- Node: the type's icon inside a shape keyed to the type, the type's colour (or **No color**: the graph background with an outline, the default for Event types), the display name label, and up to two badge glyphs.
- Events: an event with two participants is one line with a hexagon at its midpoint holding the channel icon (or the type icon), filled with the type colour; an event with three or more participants is a small hub node. Event link labels are never shown. The **Merge events** toolbar toggle (on by default) merges events between the same records with the same channel into one marker with a count bubble; the inspector steps through them, latest first. The legend's Event menu shows events with a channel (default), important only, all, or none. Right-click one or several selected records for **Add event…** (ADR-0026).
- Edge: forward label shown on hover, on selection or at high zoom. Arrowheads show direction; symmetric edges have none. Width = strength mapping **per relationship type**, with a legend entry per type. Unknown strength draws the base width with no fill marker, never width 0. Strengths from different types are never put on one shared scale.
- Pending elements use a dashed outline and a "Pending" tag. Superseded and ended relationships are hidden unless "include history" is on or `asOf` falls inside their validity. Archived elements are hidden unless "include archived" is on.
- Association nodes (`association` flag) render collapsed as an edge between their two designated participants, with a ⬡ midpoint glyph. Selecting the glyph inspects the association node. "Expand associations" shows them as nodes.
  - **M1.4 as built.** The graph page collapses an association when the server's `collapse` reference is set (exactly one active participant in each display slot), both participants are in view and it is not the focused node; its two participant edges are then dropped and one ⬡ edge is drawn (`toCanvasElements`). The toolbar toggle has the fixed label **"Collapse associations"** with `aria-pressed="true"` while collapsed (product-owner ruling, M1.4 Task 4); pressing it shows associations as nodes. It appears only when something would collapse. The accessible list always lists the association node with its participant relationships. Persisting the toggle in URL state is M1.10.

**Behaviour:**
- **Whole graph by default.** Opening `/graph` with no focus shows the whole graph, capped at a visible node count. An entity, perspective, path or question opens an ego network (depth 1 by default). Expanding beyond 300 visible nodes shows "Showing 300 of 812 — refine filters or switch to Table". (CP3 has no filter UI yet, so it shows one notice at a time: "Showing 300 of N — narrow the depth or open the entity table". N reads "2000+" at the server's counting bound.)
- **Focus and expand:** `F` focuses (re-centres the ego network), `E` expands depth +1 from the selection, `⇧E` collapses. Expansion places new nodes around their parent using a local layout constrained to free space. **Existing positions never move.**
- **Drag to connect:** drag from a node's connect handle (shown on hover or focus) to a target. On drop, a **type picker** lists only relationship types whose allowed source and target include the two node types, offering both directions. Each entry reads "Demo PM **leads** Education Ontology", and inverse-direction entries read "Education Ontology **led by** Demo PM". Invalid targets dim while dragging. Cardinality and duplicate rules are checked on submit; a violation shows the server explanation inline, with links to the conflicting relationship. **Single-pointer alternative:** `C` or "Connect…" opens a target search, then the same picker.
- **Inline creation:** double-click empty canvas or press `N` → type picker → name → an optional "connect to selection" step. A possible-duplicate warning (G11) appears inline with a link and "Create anyway".
  - **M1.3 (built in the New entity dialog).** Save sends the create command; when the server answers 409 `possible_duplicate`, the dialog keeps the input and shows an alert "Possible duplicate" with "An active entity of this type already has this name or one of these aliases. Open it to check, or create this one anyway.", one link per candidate (opens in a new tab; "(alias “…”)" when the match was an alias) and a "Create anyway" button that resends with `acknowledge_duplicates=true`. Matching is by exact normalised name key (case and spacing), same type, active entities only; fuzzy matching arrives with M1.10 search. The dialog also offers aliases.
- **Multi-select:** ⇧-click, lasso (`⇧`-drag), `Space` toggles on the keyboard. With several elements selected, the inspector switches to a bulk panel: add badge, add to group, archive (preview), open in table. Above the bulk threshold, confirmation shows exact counts.
- **Path view (`P`) — removed Dec 2026 (pilot feedback); the backend `/graph/paths` endpoint stays for Octopilot:** pick A and B (or use the two selected nodes), set max length ≤ 4 and relationship-type filters. Up to k paths are highlighted; other elements dim to 25% with a non-colour dim pattern. A side list shows each path as a readable sentence: "Demo FDE A → reports to → Demo PM → leads → Education Ontology".
  - **M1.5 as built.** Entry points: `P` or the toolbar **Path** button (`aria-keyshortcuts="P"`). With two entities selected it searches between them (first selected = A); with one, the dialog **"Find a connection from <A> to…"** searches entities by name ("Shows up to 3 of the shortest connections of at most 4 steps, over current relationships."). The result is written to the URL as `path=<A>,<B>`, so a reload or a shared link restores it. The **Paths** panel (`role="region"`) is titled "Paths from <A> to <B>" and lists each path with its step count and its sentence read along the walk (the inverse label when walking against the direction; one label for symmetric types), each with **Show only this path**. All paths are highlighted and everything else dims. The heading names both ends even when they are not in view and nothing is found (their summaries are read separately). An empty result reads "No connection found within 4 steps."; a search cut short (a hub reached but not walked through, or a search bound hit) reads "No connection found within the search limits. The search hit its limits, so a connection may still exist." (never "not connected"); a cut-short result that found paths adds "The search hit its limits, so other connections may exist." in the panel and in the announcement. A foreign or deleted end shows "Not found" ("One of these entities doesn't exist, or it isn't available to you."), an archived end shows "Archived entity" ("One of these entities is archived. Archived entities aren't searched."), while the graph stays usable. The panel's status text is plain; the page live region is the single announcement channel and says, for example, "1 path between <A> and <B>. The shortest has 2 steps." **Clear path**, `Esc` inside the panel (focus returns to the canvas, as for the inspectors), or `Esc` on the canvas with nothing selected, removes it. `F` (focus on another entity) drops the path; the depth toggle keeps it. Path entities outside the view join it while the path is shown, placed incrementally (existing nodes never move), and are offered before other parts so the 300-node cap never hides them. An association on a path is an ordinary hop; when it is drawn collapsed, its ⬡ edge is the highlighted element. Not built yet: the max-length and relationship-type controls and path as-of (M1.10); the UI always asks for up to 3 paths of length ≤ 4 (the server already takes both parameters).
- **As-of filter:** a date picker with presets. The banner "Viewing as of 15 Mar 2026" stays visible while it is active. Relationships with unknown validity are shown with an "Unknown dates" mark and included by default ("include unknown-validity" toggle), never silently dropped.
  - **M1.4 as built (entity page only).** The entity page's Relationships section has an **As of** date input. While a day is set, a banner reads "Viewing as of 15 Feb 2026" with a **Clear** button, "Show archived" is hidden (as-of covers active relationships only), and the list shows only relationships valid on that day; an empty result reads "No recorded relationship was valid on 15 Feb 2026." Rows whose dates are unknown or too coarse to decide get the tag **"Uncertain on this day"** (with the screen-reader text "Its dates are unknown or too coarse to tell whether it held on this day."), never dropped. The graph canvas shows the present: ended relationships are hidden there. Graph as-of with presets and the "include unknown-validity" toggle are M1.10.
- **Layout stability under live updates:** SSE patches add, remove and update elements **in place**. New remote elements are placed near existing neighbors without moving anything else and get a halo. Removed elements fade out. If the user's selected element is deleted remotely, the inspector shows "Removed by X" with a link to history. The "5 updates ●" pill lists remote changes. Global layout runs only when the user clicks "Re-layout". Layout options: "Organic" (pinned nodes stay fixed), "Hierarchical" for DAG-like types, and "Keep manual". Dragging a node pins it (pin glyph). Pinned positions live in the perspective's layout state once saved. For an unsaved view they live only in **browser session storage**, are not persisted server-side, and are lost when the tab closes (ARCHITECTURE §1a). Saving a perspective is the explicit way to keep a layout.
- **Table view:** the same filter state (one shared filter object). Columns are generated from the selected type's property definitions, plus ClaimMarks and relationship count. Inline cell edit uses the schema-driven form controls. Rows are virtualized. Selection syncs with the canvas.
  - **M1.3 subset (Entities page, built).** The Entities list is a read-only table (Name, Type, Status, Updated). When exactly one type is selected in the Type filter, the table (`aria-label` "Entities of type <Type>") drops the Type column and adds one column per non-deprecated property definition of that type, in display order. Each cell uses `PropertyValueView`, so Unknown, Empty and None (explicit) stay distinct. Rows come from `GET …/nodes?type=<key>&with_properties=true`. The Status column shows Draft/Incomplete and Archived.
  - **Deferred:** the graph `view=table` toggle with the shared filter object (M1.10); inline cell edit, column sort, virtualisation, relationship counts, ClaimMarks and canvas selection sync (M1.10).
- **Undo:** `⌘Z` when focus is not in a text field. The `↶ ▾` menu opens the undo history list. MVP has no redo (see §4.7).

**States:** loading (skeleton), empty filter result ("No elements match — Clear filters"), neighborhood capped, error, viewer (connect handles hidden; disabled "Connect" with reason), AI unavailable (no effect).

**Keyboard model for the canvas:** the canvas is one focusable widget (`role="application"`, `aria-roledescription="graph"`). An off-screen live region announces the active node or edge: "Demo PM, Person, 6 relationships, selected".

| Key | Action |
|---|---|
| `Tab` into canvas | Focuses the last active element, or the focus node, and announces it (M1.5: the live region is blanked for 50 ms first, so Tab out and back in announces it again) |
| Arrow keys | Move to the spatially nearest node in that direction |
| `]` / `[` | Cycle through the active node's relationships (announced from its point of view: "leads Education Ontology") |
| `Enter` | Follow the active relationship to the other node, or open the inspector on a node |
| `Space` / `⇧+Arrow` | Toggle selection / extend selection |
| `F` `E` `⇧E` `P` `C` `N` | Focus, expand, collapse, path, connect, new node. M1.5: `⇧E` removes the active entity's expansion (entities only it brought leave; the rest keep their positions; "Collapsed Demo PM. 2 entities in view.", or "<name> has no expansion to collapse"); `P` opens path view; `N` is M1.10 |
| `0` / `+` / `-` | Fit / zoom in / zoom out |
| `Esc` | Clear selection, then leave the canvas (M1.5: while a path is shown, the second `Esc` clears the path instead) |

The **accessible list alternative** (`⌥L`, always available) is a DOM tree of the current view: focused node → relationship labels → neighbor nodes. It uses the same selection model and is the recommended screen-reader path. It is not a degraded copy. *M1.5 as built:* each relationship row has a "details" button ("Relationship details: <node> <label> <other>") that opens the relationship panel; this is the accepted keyboard path to relationship details in M1.5 (Enter on an active canvas edge follows it). A canvas key that opens the relationship panel is deferred to M1.12 (accessibility pass).

*M1.5 as built (legend and live region):* the legend (a focusable `complementary` region with one tab stop, `tabIndex=0`, since it scrolls; it sits before the canvas in the tab order) lists the node types in view, then the relationship types drawn, each as "<label> → directed" or "<label> ↔ symmetric" in text, "⬡ association drawn as an edge" when something is collapsed, "Highlighted: path; others dimmed" while a path is shown, the outline key, and the key line "Keys: arrows move · ] [ relationships · Enter details · E expand · ⇧E collapse · F focus · P path · C connect · 0 fit · ⌥L list" (`C` for editors only). Strength and badge entries are M1.7; claim marks are M1.6. The page has a single announcement channel, its live region: graph outcomes (connect, end, delete) are announced there and the reused dialogs raise no toast.

#### CP3 baseline notes (M1.0)
The first implementation (Cytoscape.js behind `GraphCanvas`) deviates from the target above as follows:
- **Drag-to-connect is a toolbar mode** ("Drag to connect"), not per-node connect handles. While the mode is on, dragging from one node onto another opens the same type picker. `C` / "Connect…" is the single-pointer alternative. Viewers see a disabled "Connect…" with the reason "Viewers can't add relationships" and no drag mode.
- **Invalid targets dim while dragging** (implemented in M1.1): on drag start the Cytoscape adapter dims (35% opacity) every node the page's `canConnect` rejects for the source, and clears it when the drag ends.
- **Not built yet:** `N` new node (M1.10), lasso multi-select on the page, relationship-type and other filters, Table view, graph As-of, perspectives (M1.10). *M1.5:* path view (`P`) and `⇧E` collapse are built. The toolbar drag mode is kept as the drag-to-connect entry point (M1.5 decision 9); per-node connect handles are deferred to M1.12. Drag and `C` send the same `POST …/relationships` body (pinned by a test).
- **`expandRequest`** on the adapter is reserved and unused: expansion comes from `E`, the toolbar and the inspector.
- The first organic layout is **seeded from the focus id**, so it is reproducible. fcose has no seed option, so the adapter starts from seeded positions with `randomize: false`. Unsaved positions live in session storage per (workspace, focus).
- Connecting to an entity outside the view adds only that entity to the view, placed next to its connected node, without pulling in its other neighbours.

### 3c. Inspector (node and relationship)
```text
┌ ● Demo PM · Person                                  v12   [⋯] ┐
│ Aliases: "D. PM"   Badges: ★ key-stakeholder  [+]   Groups: Steering [+] │
├ Properties ─────────────────────────────────────────────────────┤
│ Title          Programme manager            ✓ Verified   [i]     │
│ Start date     Unknown                                    [i]     │
│ Allocation     None (explicit)                            [i]     │
│ Budget until   30 Sep 2026        ◇ Assumption · ✦ AI     [i]     │
├ Relationships (from Demo PM's point of view) ───────── [+ Connect]┤
│ leads            ■ Education Ontology   Mar 2026 → open    ✓      │
│ reports to       ● Demo Director  in ■ Education Ontology          │
│ employed by      ◆ Demo Agency          Unknown → open             │
│ sponsored by…    (none recorded — unknown)                         │
├ Evidence (3) ─ History ─ Assessments (2, enabled) ──────────────┤
└─────────────────────────────────────────────────────────────────┘
```
- **Properties** come from the type's property definitions in their defined order. Each value is in one of three explicitly labelled states: Unknown, Empty, None (explicit). Non-conforming values (after a schema change) show `≠ Non-conforming` with the reason and keep the original value. Required-but-missing on a draft shows "Incomplete" at the top.
- **Claim detail `[i]`** expands the full four dimensions, provenance, evidence links and actions: Verify / Dispute (with reason) / Reconfirm (M3) / Change claim type. Changing verification or claim type is audited. For AI this is "preview" (§4.2 matrix); manual edits need no extra confirmation.
- **Relationships** use the forward label when the node is the source and the inverse label when it is the target. Symmetric labels show once. Rows are grouped by label and show validity (Unknown vs open-ended are distinct), context node, strength (with the type's scale label) and ClaimMarks. "Expected" relationship types the node lacks (for example a Project with no LEADS) show as a faint "none recorded — unknown" row, never "none".
- **Relationship inspector:** source → label → target with a "Flip view" toggle, properties, strength with assessor and basis, context node, validity, evidence, and actions: **End relationship** (sets `valid_to`) vs **Delete (entered in error)** (preview, consequential). These are visually separated, with different copy.
- **Evidence:** source type, reference/text, author, observed date. Pasted text renders as plain text only, never HTML or remote content. "Attach evidence" can target the node, a single property value, a relationship or a badge assignment.
- **History:** per-record timeline (supersede chain, edits, verification changes, actor, source, "AI at the request of X"). Visible to all members (SEC08).
- **Assessments** (tab only when enabled, M3) show dimension, context, value, confidence, basis/evidence, expiry, author. Actions: challenge (reason), correct (supersede), invalidate. The create form requires every mandatory field and shows the prohibited-content guidance inline.
- **Inline edit:** click or `Enter` on a value → a schema-driven control → `Enter` to save, `Esc` to cancel. Free-text fields on Person-like types (any property flagged "personal data") show the reminder "Write as if the person will read it" with a link to the prohibited-content list.
- **Version conflict (G08):** the save sends `If-Match: v12`. On `409`, the field stays in edit mode and a conflict card opens:
```text
┌ This changed while you were editing ───────────────────────────┐
│ Title   Yours:  Programme lead                                  │
│         Theirs: Programme director   (Demo FDE A, 1 min ago)    │
│ [Use mine]  [Keep theirs]  [Edit combined…]        View history │
└────────────────────────────────────────────────────────────────┘
```
"Use mine" re-submits against the new version, and the server applies supersede rules. Nothing is silently overwritten.

States: loading skeleton; element deleted or archived remotely; viewer (read-only, no edit affordances, claim detail still available); invalid deep link → Not found.

**M1.5 as built (graph inspector).**
- **Node inspector** (Enter on an entity, "Details for <name>" in the accessible list, or a click): the name with type, Open entity page, Expand, Focus and (editors) Connect; the entity's properties read-only from `GET …/nodes/{id}` with `PropertyValueView` (Unknown, Empty and None (explicit) stay distinct); "Incomplete — missing: <roles>" from `missing_participants`; and its relationships in view grouped by label. An open node panel follows the selection without taking focus.
- **Relationship inspector** (`RelationshipInspector`; a click on an edge or "Relationship details: …" in the accessible list): the sentence "<source> <label> <target>" as its heading, the type and Symmetric tags, **Possible duplicate** when `possible_duplicate_ids` is non-empty, From and To (each selects that entity), Valid (`ValidityText`, with "Ended"), the context ("in Education Ontology"), and Open on entity page. Editors get **Edit**, **End relationship** and **Delete** through the M1.4 dialogs (same commands and `If-Match`); viewers see none of them. A past end closes the panel and announces "Relationship ended. The graph shows current relationships only."; a same-day end keeps the edge and the panel and announces "Relationship ends on <date>. It stays on the graph until that day has passed."; a delete announces "Relationship deleted.". After End or Delete the edge leaves the graph through the existing query invalidation, the shown path refetches, and no node moves. A missing relationship reads "This relationship no longer exists." with Close.
- Both panels move focus to their heading only when explicitly opened, close on `Esc` and return focus to the canvas.
- **Deferred:** inline editing, claims, evidence and history (M1.6/M1.11); the bulk panel (M1.7/M1.10); possible-duplicate and incomplete markers on the canvas and in lists (M1.10).

**M1.3 as built (entity page; the inspector reuses it in M1.5).**
- **Aliases.** Read mode shows "Also known as" with the aliases in `lower(alias)` order. Create and edit use `AliasesField`: type and press Enter (or Add) to add a chip, each chip has "Remove alias <alias>". At most 20 aliases of up to 300 characters; a server `duplicate_alias` error is shown on the chip it refers to. Editing replaces the whole list.
- **Archive dialog.** The title states the server's cascade count from the impact preview: "Archive <name> and its N relationship(s)?" (or "Archive <name>?" with none). Copy: "It is hidden from lists by default and becomes read-only, and its active relationships are archived with it. Nothing is deleted, and restoring it brings them back." Restore: "Restore <name>?" with "It will appear in lists again and can be edited. Relationships archived with it come back too, once the entity at their other end is active."
- **Delete dialog** (editors and admins, separate from Archive). Title "Delete <name> permanently?"; copy "Deleting is for correcting mistakes. The entity, its property values and every relationship below are removed and can't be restored. To keep the history, archive it instead." It lists every incident relationship from the node's point of view (archived ones badged, at most 100 with "and N more not shown") and "Evidence: none recorded" until evidence exists. Cancel has initial focus; the destructive button names the count ("Delete entity and N relationship(s)"). On `preview_stale` the dialog shows "This entity changed since the preview. Review the updated list." and reloads the preview; nothing was deleted. After deletion the page returns to Entities and the old URL shows Not found.
- **Viewers** see no Edit, Archive, Delete or New entity controls; the server refuses forced calls with 403.
- **Deferred:** tabs, the mini ego graph (M1.12, with the Home graph preview), timeline and history (M1.6/M1.12), evidence (M1.6), brief (M4).

**M1.4 as built (relationship rows, actions and associations on the entity page).**
- **Connect dialog.** After the target and sentence, a **Context (optional)** picker appears when the relationship type allows a context ("Where this holds, for example the project it applies to. Allowed: Project."), with a type select when several context types are allowed and a search limited to them. **Validity** has Start (Date or Unknown) and End (Date, Open-ended or Unknown) rows with the precision picker; the default is Start Unknown, End Open-ended, with the hint "Start Unknown with End Open-ended means it holds now and its start is not known." A rule violation shows the server's explanation inline; `duplicate_relationship` links "View the existing relationship" and `cardinality_violation` links "View the conflicting relationship" to that row (`#relationship-<id>`) on the relevant entity page.
- **Rows** show validity with `ValidityText`: "Mar 2026 → open", "Unknown → open", "1 Mar 2026 → 31 May 2026". Unknown is always the word "Unknown", never a date or "open". An ended relationship (end date before today, UTC) shows the **Ended** tag and loses its End action. A context reads "in Education Ontology" as a link, with "(archived)" when the context node is archived. Under the "flag overlapping" policy a row with overlapping same-type rows between the same entities shows a **Possible duplicate** tag that links to the other row.
- **Actions (editors and admins).** Edit ("Edit: correct its dates or context"), End ("End: it stopped being true"), Archive and Delete ("Delete: it was entered in error") per row, named "<Action> relationship with <other>".
  - **End relationship** dialog: "It stopped being true. It stays in history and in as-of views." One **Ended on** date with precision (default today, day precision) and the hint "The last day it was true (UTC): it counts as ended from the next day. Use a month, quarter or year when you don't know the exact day." Button "End relationship".
  - **Edit relationship** dialog: "Correct its dates or context. To record that it stopped being true, end it instead." Validity and context as in Connect; type and endpoints cannot change.
  - **Delete relationship (entered in error)** alert dialog: "Use this only if it was never true. It is removed permanently." It restates the sentence (with its context) and "If it was true but has stopped, end it instead so it stays in history." Buttons Cancel and Delete. End and Delete use different dialogs, titles and copy.
- **Associations.** The New entity dialog shows a **Participants** group for association types (one search per role, limited to the role's target types, "· required" on required roles) and the Display name hint "Leave blank to name it after its participants". The entity page lists participants by role ("Missing" for a required role without one; "Change participants through the relationships below.") and shows an **Incomplete — missing: Assignee** banner computed by the server at read time.
- **Temporal property values.** In the create dialog and entity edit mode a temporal property gets a validity field (Start/End rows) under its value; read mode shows the validity after the value with `ValidityText`.
- **Viewers** see no Connect, Edit, End, Archive or Delete controls; forced calls get 403.
- **Deferred:** possible-duplicate and incomplete markers in lists and on the canvas (M1.5/M1.10), relationship properties and strength (M1.7), history for relationship edits (M1.6).

### 3d. Entity page and one-click brief
```text
┌ ● Demo PM · Person                  [Open in graph G] [Brief ✦ B] [⋯] ┐
│ Overview │ Relationships │ Timeline │ Evidence │ Assessments │ Brief    │
├──────────────────────────────────────┬─────────────────────────────────┤
│ properties (as inspector, wider)      │ mini ego graph (depth 1)        │
│ relationships table grouped by label  │ highlights on citation hover    │
└──────────────────────────────────────┴─────────────────────────────────┘
```
**Brief (M4, N02), compact advisor contract:**
```text
┌ Brief: Demo PM — for meeting on 12 Dec                                   ┐
│ Scope  Workspace DGE · node Demo PM · depth 2 · as of today · 41 claims   │
│ Key points                                                                │
│  • Leads Education Ontology since Mar 2026 [1] (fact, verified)           │
│  • Proposed adding three FDEs [2] (proposal — not agreed)                 │
│ Suggested talking points (ranked) … each with rationale + [n] + precondition │
│ Assumptions   • Budget available until Q3 [3] (assumption)                 │
│ Unknowns      • Who approves the FDE budget — no APPROVES recorded         │
│                 [Add relationship…] [Create verification task]              │
│ Alternatives / What would change this                                      │
│ Sources [1] r:… LEADS  [2] n:… Decision  [3] p:… property · evidence 2     │
│ [Copy as text] [Regenerate] [Open all cited in graph]                      │
└───────────────────────────────────────────────────────────────────────────┘
```
- Citations `[n]` are focusable chips. Hover or focus highlights the element in the mini graph, and in the main canvas if it is open. `Enter` opens the inspector. Each supporting claim shows its claim type as text.
- States: generating (progress steps such as "Reading 41 claims…" and "Checking citations…", with the first progress event ≤ 1.5 s; the brief appears only after server grounding verification, within the advisor target of ≤ 30 s), AI unavailable ("Briefs need Octopus AI. The entity page has everything the brief would use."), insufficient data (the brief lists unknowns instead of padding).
- Before M4, the Brief tab is absent. The M2 AI panel can answer "brief me on Demo PM" using the same renderer.

### 3e. AI panel
```text
┌ Octopilot                                   ⌘J  [⟲ New] [×] ┐
│ Scope: [Workspace DGE] [+ Selection: 2 nodes ×] [Perspective: Steering ×] │
├───────────────────────────────────────────────────────────────┤
│ You: Add Demo PM as LEADS of Education Ontology                │
│ ✦ Done — 1 change applied                                      │
│   ┌ graph.create_relationship ─────────────────────────────┐   │
│   │ Demo PM ─LEADS→ Education Ontology  origin ai_extracted │   │
│   │ claim type fact · unverified · active · standard        │   │
│   └──────────────────────────────── [Show in graph] [Undo] ┘   │
│ You: Update the graph from these notes: "…"                    │
│ ✦ I propose 6 changes (Change Set #41, nothing applied yet)    │
│   [Review inline ▾]  [Open full review]                         │
│ You: Who approves budget for Education Ontology?               │
│ ✦ Unknown: no APPROVES relationship to a budget decision [1].  │
│   Demo Director sponsors the project [2] (fact, verified)…     │
│   Sources [1] [2]                                              │
├───────────────────────────────────────────────────────────────┤
│ [Ask or instruct…                                   ] [Send ↵] │
└───────────────────────────────────────────────────────────────┘
```
- **Scope chips** are always visible (A06). Selection and perspective chips follow the canvas live and can be removed. A pinned scope freezes them. Switching workspace clears the conversation and shows "New conversation in <workspace>".
- **Progress, then grounded answer:** the stream carries **progress events** (first one ≤ 1.5 s), shown as quiet status lines: "Searching nodes…", "Traversing depth 2 from Demo PM…", "Checking citations…". The answer text is **released only after server-side grounding verification**, so no unverified draft text is ever shown. Targets (p90, ARCHITECTURE §1a): Q&A ≤ 10 s, advisor recommendation ≤ 30 s, direct operation ≤ 8 s. Status lines collapse when the answer arrives. Past the target, the panel shows "Still working…" with Stop (`Esc`). A grounding failure shows "I couldn't support an answer with cited graph data", never a partial answer.
- **No over-claiming:** the footer may say "Citations checked" (each cited ID exists in the workspace and was returned by tools this turn). It never labels an answer "verified", "accurate" or "fact-checked". The ✓ Verified mark appears only on claims whose verification dimension is `verified`.
- **Citations:** chips `[n]` resolve to node, relationship or evidence IDs. Hover or focus highlights them on the canvas (temporary overlay layer, no layout change). "Show all in graph" adds them to the view.
- **Rendering safety (A08, §7.5):** markdown subset only (paragraphs, lists, emphasis, code). No images, iframes, raw HTML or auto-linked URLs. Links render as inert text with a copy button. All model text is treated as untrusted. This is backed by the app-wide Content Security Policy (§4.9) with `img-src 'self'`, so even a rendering bug cannot load a remote image.
- **Direct execution results** (server-decided category) render a result card with the **exact typed command(s)** and dimensions, plus an Undo toast (10 s) that stays available in the card for the session. The card says "Performed by AI at your request".
- **Change Set proposals** render inline as a compact item list (same item component as §3f). Larger sets (> 5 items) default to "Open full review".
- **Confirmation dialogs** (consequential: archive, delete, merge, bulk ≥ threshold, schema change, claim type or verification change) show the typed changes as a table (command, target IDs and names, field, old → new, counts), not the AI's prose. The primary button names the action ("Archive 12 nodes"). Default focus is on Cancel.
- **Refusal/reframe:** neutral card "I can't assess personal motives. I can show documented decision rights and stated positions on Education Ontology." with the reframe as a one-click suggestion. No red error styling.
- **States:** AI unavailable (panel body replaced, manual functions unaffected), rate-limited, tool error (the answer explains what could not be checked), viewer (write requests return the server's role refusal as a normal message: "Viewers can't change the graph").

### 3f. Change Set review
```text
┌ Change Set #41 · capture_text · proposed by AI for you · 9 items · base v… ┐
│ Filter: [All 9] [Needs decision 4] [Contradictions 1] [Duplicates 1] [Blocked 1] │
├────────────────────────────────┬───────────────────────────────────────────┤
│ Source (meeting note, 12 Dec)   │ ▸ 1 ✓ Create Person "Demo FDE B"   new    │
│ … Demo PM ▌proposed adding three│ ▸ 2 ? Match "PM" → ◉ Demo PM  ○ Demo PMO  │
│ FDEs▐ to the Education Ontology │       (ambiguous: choose)                │
│ team. Demo FDE B joins in Jan…  │ ▾ 3 · Create Decision "Add 3 FDEs"        │
│                                 │       claim type ◈ proposal · ✦ ai_extracted│
│ (span of focused item is        │       source span ▌…▐   rationale: "…"     │
│  highlighted; others underlined)│       [a Approve] [r Reject] [e Edit]      │
│                                 │ ▸ 4 ⚡ Contradiction: Demo PM LEADS        │
│                                 │     existing: Demo Director LEADS (card 1) │
│                                 │     [Supersede] [Keep both + dates] [Reject]│
│                                 │ ▸ 5 ⛔ Blocked: depends on item 1 (rejected)│
├────────────────────────────────┴───────────────────────────────────────────┤
│ 3 approved · 1 rejected · 4 undecided · 1 blocked   [Approve all remaining valid ⇧A] │
│                                                     [Apply 3 approved ⌘↵]  │
└────────────────────────────────────────────────────────────────────────────┘
```
- **Items** show the typed command in readable form ("Create relationship: Demo FDE B **contributes to** Education Ontology, role = FDE"), with a toggle (`t`) to the exact typed payload in mono (A08). Each item shows the claim dimensions it will set, its matching decision, markers and rationale.
- **Source spans:** focusing an item scrolls to and highlights its span (highlight plus `▌▐` brackets for non-colour cues). Selecting text in the source filters to items citing it. CSV sources show row and column instead.
- **Contradictions** show a side-by-side card (existing claim with its evidence and version vs proposed). Supersede, keep both (requires validity dates for both, prefilled where known), or reject.
- **Duplicates / ambiguous matches:** radio choices of candidates with type, aliases and a key relationship line, plus "Create new". The item is undecided until one is chosen.
- **Dependencies:** rejecting an item marks its dependents `Blocked` with the explanation "Depends on item 1 (Create Person Demo FDE B), which you rejected" and the actions [Re-open item 1] [Reject dependents].
- **Approval semantics (lead decision):** per-item decisions are drafts. **Apply is the single approval act.** It binds the approver to the fingerprint of exactly the items being applied, as displayed (§7.3). Any edit after approval invalidates it: the edited item resets to undecided ("Edited — re-approve"), and the server rejects an Apply whose fingerprint no longer matches. If someone else edits the Change Set meanwhile, the screen shows "Changed by X — review updated items" and invalidated approvals reset.
- **Stale revalidation:** on open and at apply, items whose base versions changed are flagged `↻ Stale: Demo PM changed since proposal` with a diff and "Revalidate" (refetch and re-run validation). Apply reports a per-dependency-group result: applied, failed (reason), or skipped as stale.
- **Keyboard:** `j`/`k` next/previous item, `a` approve, `r` reject, `e` edit (inline schema form), `t` typed view, `1–9` choose a match candidate, `s` jump to source span, `⇧A` approve all remaining valid, `⌘↵` apply, `?` help. A live region announces "Item 3 of 9, approved".
- **Inbox (`/changes`):** tabs for Pending (mine first), Applied (with "Revert" → compensating Change Set preview), Rejected/abandoned (retention note). Rows show source, proposer, item count and age.
- **States:** viewer (read-only review, buttons disabled with "Editors and admins can approve"), approval invalidated, apply in progress (idempotent; double-submit safe), partially applied, empty inbox ("Nothing waiting for review").

### 3g. Quick capture and quick-add grammar
**Paste capture (M3):**
```text
[Paste notes ……………………………………]
Context: [Project: Education Ontology ×]   [Capture ⌘↵]
→ ⟳ Extracting… reading note → matching 7 entities → checking contradictions (≈ 20 s)
→ "Change Set #41 ready — 9 items" [Review now]   (you can leave; the item stays in ⇅)
```
- The job is asynchronous with stage-level progress (no fake percentages). It can be cancelled. Users can keep working; a toast and the pending indicator announce completion. Pasted text is stored as evidence on approval only, and the copy says so.
- States: AI unavailable ("Capture needs Octopilot. You can add items manually or import a file."), extraction failed (retry; note kept as a draft locally until dismissed), nothing extracted.

**Import from a file (Account → Import a file):** one step. Upload a spreadsheet, CSV, document, deck or PDF → Claude reads it → one review of the types, records, links and client information → **Create graph**, applied as Change Sets. Missing information becomes tasks assigned to the uploader. Default instructions are editable (ADR-0015). (The earlier CSV column-mapping design was replaced.)

**Quick-add grammar (palette and Home box):**
```text
<node ref> <relationship label> <node ref> [as <role>] [from <date>] [to <date>] [at <n>%]
"Demo PM leads Education Ontology"
"Education Ontology led by Demo PM"           (inverse label → same command)
"new Person Demo FDE B"                        (create)
"Demo FDE A contributes to Education Ontology as FDE from 2026-03"
```
- **M1 slice M1.10 (deterministic, no AI):** the parser matches node references against names and aliases, and relationship labels against the forward and inverse labels of types permitted between the two node types. A unique parse shows a live preview row ("Create relationship: Demo PM — leads → Education Ontology") and executes as a **normal manual command** with Undo. An ambiguous parse shows choices inline. An unknown token falls back to the "Connect" form prefilled with what was understood.
- **M2:** an unparseable input offers "Ask AI to do this" (the server decides the execution category).

### 3h. Ontology configuration (`/ontology`)
```text
┌ Ontology ─ Types │ Relationships │ Badges │ Assessments │ Templates ──────────┐
│ Node types        │ Project  (key: project · 128 nodes)       [Archive type] │
│ ● Person    412   │ Label [Project ]  Icon [■▾] Colour [onto-5▾]           │
│ ■ Project   128   │ Display name rule [{name}]   Staleness [90 days] (M3)   │
│ ◆ Org        57   │                                                     │
│ ⬡ Assignment 203  │ Flags [x] context-capable  [ ] association               │
│ [+ New type]      │ Properties                         [+ Add property]     │
│                   │  ⋮ name         short text  required                    │
│                   │  ⋮ budget until date        optional  personal: no      │
│                   │ Live preview: node chip · inspector form · legend entry │
│                   │ ─────────────────────────────────────────────────────── │
│                   │ Pending change: make "budget until" required            │
│                   │  Impact: 128 records · 41 non-conforming (kept, flagged) │
│                   │  [View 41] [Discard] [Review migration Change Set →]     │
└───────────────────┴──────────────────────────────────────────────────────────┘
```
- **Type editor:** label, stable key (read-only after creation), icon (bundled icon set), colour (curated palette), display-name rule, staleness period (**M3 only**: the field appears when staleness ships, and its template defaults are an M3 decision), association flag with participant-role editor (role → relationship type, required, "display as edge" ×2), property list (drag or `⌥↑/↓` to reorder).
- **Appearance (as built, 0050).** The node type dialog groups the look in one **Appearance** section with a live preview of a node: shape picker with drawn previews (circle, square, rounded square, rectangle, rounded rectangle, diamond, hexagon, triangle, ellipse), colour swatches plus a custom HEX field, the searchable icon picker, Size (small / medium / large), Fill (solid / tinted / outline), Border (solid / dashed / none), Show name and Show second line, and **Reset shape, size and style**. The canvas reads each type's appearance at render time (no code per type): borders use a darker shade of the type colour (never black), tinted and outline fills and "No color" draw the icon in the canvas ink, a hidden name still shows on hover, selection and focus, and selection is an accent ring outside the shape that never replaces the type's own border or fill. Defaults draw exactly as before.
- **Property editor:** datatype (12 MVP types), required (active records only, with a note "never blocks drafts"), default, options (enum options keep stable keys; removing an in-use option deprecates it), constraints, personal-data flag. Datatype-specific previews show the generated control in its Unknown, Empty and None states.
- **Relationship type editor:** forward/inverse labels with a live sentence preview ("Demo PM **leads** Education Ontology" / "Education Ontology **led by** Demo PM"), symmetric flag, allowed source/target type multi-selects (or "any"), cardinality and scope, self-loop and duplicate policy, "expected for target type", strength scale (none / ordinal labels / numeric range) with a width-mapping preview and a required "what strength means" description, staleness (M3).
- **M1.4 as built (type flags, participant roles, rule fields).**
  - The node type dialog has a **Flags** group: **Context-capable** ("Relationships can name this as their context, for example a project") and **Association** ("Each item links other items in named roles, for example an assignment of a person to a project"). A server refusal (`context_type_in_use`, `association_has_participants`) is shown on the checkbox; `context_type_in_use` names the relationship types that block it.
  - An association type's expanded panel lists **Participant roles** (label, key, "via <relationship type>", Required, End 1/End 2) with "Add participant role" and per-role edit for administrators. The role form has Label, Role key (derived, permanent), Relationship type (only directed types whose source allows the association type; permanent), Required (default on) and **Display as edge** (Not shown / End 1 / End 2; a used slot is disabled and marked "(used)"). Removing a role is not offered (M1.9).
  - The relationship type dialog has a **Rules** section: **Context types** (only context-capable types; existing ones are locked with the note that removing one needs a migration), **At most per source** and **At most per target** ("Empty = no limit. A limit can be raised or removed later, not lowered or added."; replaced by "Symmetric types have no per-end limit." for symmetric types), **Scope** (Overall (default) / Per active period / Per context node) and **Duplicates** (Allow / Flag overlapping (default) / Reject overlapping). When editing, options that would tighten a rule are disabled with "Existing rules can be loosened, not tightened."
  - The property dialog has a create-only checkbox **Values have validity dates** ("Each value records when it holds, for example a job title from March 2026. Fixed after creation."); when editing, a temporal property shows "Values have validity dates (fixed after creation)".
  - Not built: display-name rule, "expected for target type" (M4.0), strength scale (M1.7), staleness (M3).
- **Impact preview:** safe changes apply immediately with a toast. Breaking changes (§5.7) collect into a pending migration panel with affected and non-conforming counts (server dry run), sample records, then "Review migration Change Set" → §3f with source `schema_migration` and explicit confirmation. Archiving a type or removing an in-use option shows "values stay readable and flagged".
- **Badges:** label, colour, icon, applicable node and edge types (badge *definitions* are ontology, admin only; badge *assignment* is editor-level, done from the inspector and bulk panel). Groups are not ontology; see §3k. **Assessments:** dimension editor (scale, targets, mandatory context, expiry), shown only when enabled. **Templates:** source and version, "Remove sample data", "Remove template schema" (migration), offered upgrade diff, template export (admin, review step listing labels and options for the reviewer to check for client or personal data).
- **Role states:** everyone can read the ontology (it helps understanding). Non-admins see editors read-only with a header "Only administrators can change the ontology" listing admin names. The template export button is hidden for non-admins.

### 3i. Perspectives (`/perspectives` and the graph picker)
- **What is stored** (shown on the save dialog in plain language): filters (types, badges, groups, relationship types, claim dimensions, as-of, project scope mode), focus and depth, layout positions and pins, visual settings (styling, strength mapping, association display). "Perspectives never copy or change data and never restrict who can see what."
- **Save** (`⌘S` on the graph): name, description, Personal / Shared (shared only for editors and admins; viewers see the option disabled with the reason). **Apply:** the picker or the `p:` palette prefix. Applying restores filters and positions. Nodes that no longer exist are reported ("2 saved nodes no longer exist") and new nodes get placed near their neighbors.
- **Dirty state:** a modified perspective shows "• Modified" with [Save] [Save as…] [Revert]. Editing a shared perspective you don't own offers "Save as personal copy".
- **List page:** Mine / Shared, owner, last used, "Open", "Duplicate", "Delete" (confirmation copy: "Deletes the view only. No data changes").
- States: empty ("Save the current graph view to come back to it"), a shared perspective referencing an archived type (still opens, with a notice).

### 3j. Admin (`/admin`, administrators only)
- **Members:** table (name, role, added by, added on, reason). **Add member** dialog: user picker (org directory), role, **reason (required)**, and the notice "This person will see everything in this workspace". In a `real` workspace with one admin and no org reviewer, a **blocking warning** appears (SEC07). On submit: "All administrators will be notified". **Remove:** offboarding dialog listing what happens (sessions revoked, pending Change Sets: reassign to… / discard, personal perspectives: transfer / delete). The last admin's remove or demote control is disabled with "A workspace needs at least one administrator".
- **Roles:** read-only matrix of the §4.2 commands × roles, rendered from server policy data. There are no custom roles in MVP.
- **Governance:** Assessments toggle: enabling requires a confirmation; disabling explains "existing assessments are hidden and kept under retention". Also: bulk threshold, staleness defaults, retention (M3), close-out (M4). Security settings have **no AI entry points** anywhere.
- **Audit log:** filter by actor, source (manual / AI / import / capture / migration), operation, target ID and date. Rows show IDs and field keys only (as stored), with target names resolved live where the record still exists. Rows are immutable and have no edit affordances. Paginated with a cursor.
- **Non-admins** opening `/admin/*` see "Administration is limited to workspace administrators" with the admin list and a link to per-record history (SEC08).

### 3k. Groups (`/groups`; administrators change them, everyone sees them)
- **As built:** groups are values in **categories**. "Company" is the default category and **Power & interest** (Manage closely, Keep satisfied, Keep informed, Monitor) is built in. Each category applies to chosen node types, and a record holds at most one value per category, shown as a tag; existing multiples are kept and flagged. There is no primary group. Panels hide Power & interest for the team's own members. The page also holds the event channel list (rename, add, archive, pick icons).
- Original design: **Groups page:** list with name, description, member count and last change. Create, rename, describe, archive. The member table supports add by search or from the current canvas selection, plus remove. A note reads "Groups organize nodes; they don't create relationships."
- **In context:** the graph legend has a Groups section (toggle visibility, filter, outline members). The inspector has a "Groups [+]" chip row. The multi-select bulk panel offers "Add to group…". The palette has "Add selection to group…".
- **States:** viewers see everything read-only, with create and edit controls disabled with the reason "Editors and admins can manage groups". Empty: "Create a group to collect nodes, e.g. steering committee invitees."

## 4. Frontend architecture

### 4.1 Folders (extends ARCHITECTURE §11)
```text
apps/web/src/
├── app/            providers, router, QueryClient factory per workspace, theme, error boundary
├── routes/         thin route files (TanStack Router), search-param schemas (zod)
├── features/
│   ├── shell/          nav, workspace switcher, palette (cmdk), pending indicator
│   ├── home/           components per §6.1, insight renderers
│   ├── graph/          GraphWorkspace, toolbar, legend, path view, table view, a11y list
│   ├── inspector/      node/relationship inspector, claim detail, conflict card
│   ├── entity/         entity page, brief renderer (advisor contract)
│   ├── ai/             panel, stream client, citation registry, result & confirm cards
│   ├── changesets/     inbox, review screen, item renderer, keyboard controller
│   ├── capture/        paste flow, quick-add parser
│   ├── ontology/       editors, impact preview, templates
│   ├── perspectives/   picker, save dialog, serializer
│   ├── groups/         groups page, membership editing, legend section
│   └── admin/          members, roles, governance, audit
├── graph/          GraphCanvas adapter (library-specific code lives only here)
├── schema/         ontology → zod compiler, control registry, value-state model
├── realtime/       SSE client, event → cache/canvas reducers
├── undo/           session undo stack
├── components/ui/  shadcn components, ClaimMarks, QueryBoundary, Kbd, EmptyState
├── api/            generated client wrapper (openapi-fetch), Problem Details mapping
└── i18n/           message catalogs (en only), formatters
```
Lint rule: `features/*` must not import each other's internals (only `index.ts`). Only `graph/` imports the graph library.

### 4.2 GraphCanvas adapter API
```ts
interface GraphCanvasProps {
  elements: { nodes: CanvasNode[]; edges: CanvasEdge[] };    // ids = domain ids; data = display props only
  styleMap: OntologyStyleMap;      // derived from ontology: type → shape/icon/colour token, badge glyphs,
                                   // per-type strength → width, claim marks → outline/glyph rules
  theme: ThemeTokens;
  positions: Record<Id, {x: number; y: number; pinned?: boolean}>;  // from perspective or session storage, never from facts
  layout: { strategy: 'organic' | 'hierarchical' | 'manual' | 'incremental'; seed?: number;
            fixed?: Id[]; runToken?: number };              // runs only when runToken changes
  selection: Id[]; activeId?: Id;
  overlays: { highlight?: Id[]; dimOthers?: boolean; paths?: Id[][]; halos?: Id[] };
  lod?: { labelZoomThreshold: number; maxVisible: number };
  interaction: { connect: boolean; lasso: boolean; dragPin: boolean };  // false for viewers
  on: { select(ids, mode); activate(id); contextMenu(id, point); connectRequest(src, tgt);
        positionsChanged(delta); viewportChanged(vp); expandRequest(id); keyCommand(cmd) };
}
// Imperative handle: fit(ids?), center(id), zoomTo(level), screenPositionOf(id), exportImage()
```
- The adapter diffs `elements` and patches the library in place (add, remove, data update). It never re-runs layout implicitly. `incremental` places only elements without positions, around their positioned neighbours, with everything else fixed.
- React overlays (hover card, context menu, connect type picker, a11y live region) are positioned with `screenPositionOf`.
- Keyboard navigation (spatial nearest, edge cycling) is implemented in the adapter with library-agnostic geometry, so it survives a library switch.
- **M1.5 as built.** `GraphCanvasHandle.snapshot?(): CanvasSnapshot` returns rendered state read from the library (`nodeIds`, `edgeIds`, `selection`, `activeId`, `highlighted`, `dimmed`, `zoom`, and `connectTarget`: the node a drag to connect would connect to if released now, so e2e waits on it instead of sleeping). It is optional on library implementations; `GraphCanvas`'s own handle always provides it, with an empty fallback. `on.focusIn()` fires when the widget itself (not a child) receives focus; the page uses it to announce the active element. In dev builds only, `GraphCanvas` registers `window.__octopusCanvas` with `snapshot()`, `screenPositionOf(id)` (viewport coordinates) and `nodePositions()` for Playwright, and removes it on unmount; it never ships in the app build (`pnpm --dir apps/web test:build`). Two mounted canvases would share the slot (last mounted wins; M1.12). `layout.profile` is a bench-only knob for the React Flow prototype (Cytoscape ignores it and always uses the tuned `fcoseProfile(nodeCount)`), and `layoutCompute()` stays as a bench diagnostic. **RTL label rule:** `nodeLabel` truncates the name to 32 graphemes (`Intl.Segmenter`) at the logical end, puts the "…" inside a first-strong isolate (U+2068 … U+2069) with badge and claim marks outside it, and the stylesheet never ellipsises (`text-wrap: wrap` at whitespace with a 280 px `text-max-width` backstop); full names stay in the list, inspector and path panel.
- **Node type icons on the live graph (M1.2):** `GraphPage` maps each node's type to the node type's `icon` (from the node types list; neighbourhood nodes carry only the type id) and passes it as `CanvasNode.iconKey` (`features/graph/view.ts` `toCanvasElements`). A type with `icon: null` or an unrecognised key gets no `iconKey`, so nothing is drawn as a guess. The Cytoscape implementation draws it as described below; entity lists and entity pages show the same icon inline with `TypeIcon`, always next to the type label.
- **M1.1 spike additions (optional; of these, feature code uses only `iconKey` so far):** `CanvasNode.shape/iconKey/badges/claim/association`, `overlays`, `interaction.lasso` and `lod` exist in `src/graph/types.ts`. The Cytoscape implementation draws shapes, up to two badge glyphs and the compact claim mark ahead of the label, collapsed associations as an undirected edge with a ⬡ glyph (its id is the association node id), overlays (25% dim plus dotted pattern, halos as underlays), lasso as a ⇧-drag rectangle, and the label zoom threshold via `min-zoomed-font-size`. It draws `iconKey` as a node background image loaded from same-origin SVG files (`apps/web/public/graph-icons/`, generated from the bundled lucide set by `pnpm --dir apps/web bench:icons`; one white and one near-black variant per icon, picked by fill contrast), so it needs no `data:` images under the §4.9 CSP. Further spike additions (optional): `on.layoutDone({runToken, ms})` (an explicit "organic layout finished" signal, also for an empty view), `on.hover(id | null)` for hover cards, and `layout.profile: "fast"` (the tuned layout settings, used only by the bench's `&tuned=1`). The dev-only bench is at `/__bench` (§5). `layout.profile` and the handle's `layoutCompute()` were spike diagnostics; M1.5 kept both as bench-only (see M1.5 as built above). `GraphCanvas` also takes `implementation?: "cytoscape" | "reactflow"` and `reactFlowCullOffscreen?: boolean` (bench `&cull=0|1`), both dev/bench only and outside the shared `GraphCanvasProps` contract (default `cytoscape`; feature code never sets them). The React Flow import is gated on `import.meta.env.DEV || import.meta.env.MODE === "bench"`, so the app build emits no React Flow chunk, CSS or worker and `reactflow` falls back to Cytoscape there (guarded by `pnpm --dir apps/web test:build`; ADR-0014 chose Cytoscape.js). The React Flow prototype (`src/graph/reactflow/`, a lazy chunk in dev and the bench build only) renders nodes as React components (shape, inline lucide icon, colour, label, up to two badges, ClaimMarks), draws edges itself (arrowheads except symmetric, fanned parallels, ⬡ association glyph), runs the organic layout with d3-force in a module Web Worker (a same-origin file, no `blob:`), and reuses the shared keyboard, geometry, seed and incremental modules. The bench selects it with `?lib=reactflow`.

### 4.3 State boundaries
| State | Owner | Notes |
|---|---|---|
| Canonical facts (nodes, relationships, ontology, Change Sets, audit) | TanStack Query | Keys start with `['ws', workspaceId, …]`. A new `QueryClient` per workspace, discarded on switch |
| View state (filters, focus, depth, asOf, view mode, selection) | URL search params (zod-validated) + Zustand mirror | Shareable and restorable. One `FilterState` object drives canvas, table and the AI scope chip. *M1.5 as built:* the graph URL state is `GraphSearch {focus, depth, path}`, parsed and built only by `features/graph/viewState.ts` (`parseGraphSearch` drops malformed values and a `path` with equal or non-UUID ends). The toolbar, the keyboard and a later AI "show me" action all navigate with this object. Selection and expansions stay session-local; `sel`, `asOf`, filters and expansions in the URL are M1.10 |
| Layout (positions, pins, viewport) | Zustand `canvasStore`, persisted to the perspective on save. Unsaved views use **browser session storage** only, never persisted server-side, keyed by workspace and cleared on switch or access removal | **Never written into node data**; facts and layout are separate objects |
| Panels (AI open, inspector width, list toggle) | Zustand `uiStore` (localStorage, per user, non-sensitive) | No record content in localStorage |
| Perspective | Serializable `PerspectiveDefinition` (versioned schema, zod), converted to and from URL and view state | Same structure AI can generate later (§6.3) |
| Drafts in forms | react-hook-form local state | Kept across SSE refetches; conflicts handled at save |
| AI conversation | Query cache (server-stored), progress-event buffer in Zustand | Cleared on workspace switch |

### 4.4 Realtime and optimistic updates
- One SSE connection per active workspace (`/events`), with workspace-scoped `Last-Event-ID` resume. Per ARCHITECTURE §1a, **payloads carry IDs and a sequence number only**. All content (names, versions, actor, source) is fetched through the authorized API. The reducer maps the IDs to affected query keys, invalidates them, and refetches only the visible ones. The canvas is patched from the refetched data. The "updates" pill fetches actor and source details from the change history endpoint when opened. On a sequence gap or reconnect, the client refetches the visible subgraph and the pending count.
- **Own mutations:** each request carries an `Idempotency-Key`. The mutation response already updates the cache with the new version. When the echoed event's refetch returns a version equal to the cached one, the patch is a no-op, so there is no flicker or halo for the user's own changes.
- **Stream closure:** the server rechecks membership and role on delivery and closes the stream on membership removal or session revocation. The client distinguishes a deliberate close (terminal event or `401`/`404` on reconnect) from a network drop, and shows the "Access removed" state (§2.3) for the former. Governance events reach admins only.
- **Optimistic UI** is limited to low-risk edits (property value, badge, group, position, connect). It rolls back on `4xx`. `409` opens the conflict card (§3c). `confirmation_required` opens the typed confirmation dialog. Change Set apply and consequential operations are never optimistic.

### 4.5 Schema-driven forms
- `schema/compile.ts` turns property definitions into `{ zodSchema, controls[] }`, cached by `(typeKey, ontologyVersion)`. Each value is a discriminated union `{state: 'unknown'} | {state: 'empty'} | {state: 'none'} | {state: 'value', value}`, so 0 and "" never stand in for unknown.
- The control registry maps datatype → component: text, textarea, number, percentage, money+currency, boolean (tri-state with unknown), date, date range (with "open-ended" vs "unknown" end), single-select and multi-select (deprecated options shown, but only when currently selected), URL (rendered inert), and user reference (workspace members only).
- Draft vs active (S01, M1.2): entity forms (create dialog and entity page) offer a primary **Save** (`mode: "active"`) and a secondary **Save as draft** (`mode: "draft"`). There is no implicit choice. A Save that leaves a required property Unknown gets the server's `missing_required` message beside each field ("<Label> is required for an active record. Fill it in or save as draft."); all input is kept and Save as draft stays available. Save with no other change promotes a draft. Status badges: "Draft" when the record was saved as a draft (`saved_as_draft`), "Incomplete (missing: …)" when it was saved active but a required value is missing (e.g. a property became required later); the entity page banner lists what is still needed. Lists receive `is_draft` and `saved_as_draft` and use the same words without the missing labels: "Draft" when `saved_as_draft`, "Incomplete" when `is_draft` but not saved as a draft (the graph inspector also says "Incomplete"). Definition `default_value`s prefill the create form only; only what the form shows when saving is sent, so a default the user sets back to Unknown is not sent.
- New-datatype controls (M1.2): money is an amount input plus a currency select limited to the definition's allowlist (one allowed currency is preselected) and is displayed formatted to the currency's minor units with the code ("1,250,000.00 CHF"), without changing the stored canonical amount; a date range has Start (Date or Unknown) and End (Date, Open-ended or Unknown) rows, each date with the precision picker, and is displayed as e.g. "Mar 2026 – Open-ended" or "Unknown start – Unknown end"; a workspace user is a member picker (members API, readable by every member). A former member is never named: it shows "Former member", stays selectable as the current value, and can be replaced but not picked anew.
- Clearing a money amount returns the field to Unknown even when a currency is selected or preselected; nothing is sent for it. Every part of a compound control (currency select, date-range rows, date precision selects) is described by the field's error, and a member picker that can't load its members describes the field group with the load error.
- The backend stays authoritative. Server `validation_failed` errors map onto fields via JSON Pointer paths. `invalid_format` copy depends on the datatype (number, money, member); other datatypes show the server message.

### 4.6 Error boundaries
A route-level boundary for each feature, plus a canvas-specific boundary that falls back to the table view ("The graph view failed to render — showing the table"). The panel-level boundary on the AI panel keeps a broken AI panel from affecting the app. Problem Details `type` values map to copy in i18n.

### 4.7 Undo
- **Undo only, no redo, in MVP** (ARCHITECTURE §1a). Undo tokens are **workspace-scoped server records** created with each G10-eligible mutation (create, edit, connect, end relationship, archive, badge and group changes, plus direct-executed AI commands). The client holds only token IDs and display labels for the current session. The server owns the compensating command and checks actor, workspace and target versions when it runs.
- `⌘Z` sends the compensating request. If the target changed since, the conflict card shows "Demo FDE A changed this after you. Undo anyway / Keep". Merges and deletes are excluded and shown as non-undoable before confirmation. Applied Change Sets revert through a compensating Change Set (preview) from `/changes`.
- An Undo toast (10 s) follows each undoable action. An **undo history list** (toolbar `↶ ▾` or palette "Undo history") shows the user's last 20 undoable operations in this workspace. Any entry can be undone if the server still holds its token and no conflict exists. Otherwise it shows "No longer undoable" with the reason.

### 4.8 i18n readiness
All strings go through message catalogs (ICU format). Dates, numbers, money and percentages use `Intl`. Ontology labels are user data and are not translated. English only in MVP. The layout tolerates 30% text expansion.

### 4.9 Content Security Policy and assets
- All assets are self-hosted from the app origin: fonts, icons (bundled icon set for ontology icons) and images. No CDNs, no remote avatars, no third-party analytics.
- The CSP (set by the server) includes `default-src 'self'`, `img-src 'self'` (plus `data:`/`blob:` only if canvas image export requires it, to be confirmed), `font-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, and no `unsafe-eval`. Styles avoid `unsafe-inline` where the graph library allows; the spike checks this (§5). *M1.5 as built:* Cytoscape's injected `<style>` is pre-empted by a same-origin `<link id="__________cytoscape_stylesheet" rel="stylesheet" href="/cytoscape-container.css">` in `index.html` and `bench.html`, so the canvas works under a strict `style-src 'self'` (bench strict-CSP run: 0 violations; production-build test). Serving the CSP header from the app itself is M1.12.
- User-supplied URLs (URL properties, evidence links) render as inert text plus a copy button, or as an explicit link opened with `rel="noopener noreferrer"` after a click. Nothing auto-loads.

## 5. Graph library spike (M1.1)

**Goal:** confirm Cytoscape.js (ARCHITECTURE §5.3, U2) or switch to React Flow, behind the unchanged `GraphCanvas` API. Time-box: 5 working days, one frontend engineer.

**Synthetic datasets** (generated, seeded, committed to `fixtures/synthetic/graph-bench/`): DGE-like ontology with 10 node types (2 association) and 12 relationship types.
- `S`: 300 nodes / 700 edges (typical focused view)
- `M`: 1,000 nodes / 2,500 edges
- `L`: 5,000 nodes / 12,000 edges (full workspace; render cap test)
- Also: an ego network with a 150-neighbor hub, 40 parallel edges between two nodes, and long labels in 3 scripts.

**Prototype tasks (both libraries):** render with the ontology style map; light and dark theme switch without re-layout; organic layout plus incremental placement of 20 new nodes with existing nodes fixed; drag-to-connect with endpoint-filtered picker; lasso; collapsed association edges; path highlight with dimming; keyboard spatial navigation plus live region; hover card overlay; 1 update/s live stream for 60 s.

**Measurements** come from a **canvas benchmark page** (`/__bench`, dev builds only, synthetic data) driven by scripted Playwright runs (pan/zoom/drag sequences) that record Chrome performance traces. fps is computed from trace frame timings, because Lighthouse cannot measure interactive canvas fps. Runs use Chrome on a reference corporate laptop, with an additional 4× CPU throttle run:

| Criterion | Gate (must pass) | Weight |
|---|---|---|
| Pan/zoom fps at 1k visible elements (M) | ≥ 50 fps (ARCHITECTURE §10) | 20 |
| Pan/zoom fps at 300 visible elements (S) | ≥ 60 fps | gate |
| Works under the §4.9 CSP (no `unsafe-eval`) | Yes | gate |
| Initial layout time S / M | ≤ 0.5 s / ≤ 2 s (in a worker if needed) | 15 |
| Incremental add: displacement of existing nodes | 0 px | gate |
| Drag-to-connect and inline creation UX quality (team review, 5 tasks) | — | 20 |
| Node card richness (icon, badges, ClaimMarks legibility at 100% zoom) | — | 15 |
| Keyboard navigation and a11y overlay feasibility | Feasible | 10 |
| Bundle size added (gz) | ≤ 200 KB lazy chunk | 5 |
| Memory at L (render cap 1,500) | ≤ 300 MB tab | 5 |
| Dev ergonomics (style mapping, testability with Playwright) | — | 10 |

**Result (2026-12-09):** see [ADR-0014](decisions/0014-graph-library-spike-result.md) (Proposed) and the [benchmark measurements](benchmarks/2026-12-graph-spike.md). Cytoscape.js passes all gates and scores higher; React Flow fails both fps gates.

**Decision rule:** a library must pass all gates. If both pass, choose the higher weighted score — **no incumbent advantage** (greenfield, no switching cost). Criteria include rich custom nodes, icons/badges/context, editing, drag-to-connect, nested and collapsible groups, layout quality and stability, weighted relationships, path highlighting, accessibility, performance, visual quality and maintainability. Record the decision as an ADR with the measurements.

**If React Flow wins:** node renderers become React components (richer cards, native handles). Layout moves to ELK (hierarchical) and d3-force (organic) in a Web Worker behind the same `layout.strategy`. Path and neighborhood algorithms stay server-side (`graph/paths`, `graph/neighborhood`), with graphology only if a client-side need appears. Large views rely on a stricter `lod.maxVisible` (≈ 500) and the table view. Nothing outside `src/graph/` changes.

## 6. Accessibility, keyboard map and performance

### 6.1 Accessibility (WCAG 2.2 AA)
- Radix primitives for dialogs, menus, popovers and tabs. Focus is trapped in modals and returned on close. Skip links: "Skip to canvas / inspector / AI panel".
- No information by colour alone: types have icon and shape, claims have glyph and text, strength has width plus a legend with text, path dimming uses opacity plus outline.
- 2.4.11 Focus Not Obscured: sticky toolbars and toasts never cover the focused element, and toasts sit outside the canvas focus area. 2.5.7 Dragging: every drag has a keyboard and click alternative (connect, reorder, lasso → `Space`/`⇧+Arrow`). 2.5.8 Target Size: ≥ 24×24 px interactive targets, including canvas handles at default zoom. 3.3.7 Redundant Entry: Change Set edits prefill from the extraction. 3.3.8 Accessible Authentication: SSO, no cognitive tests.
- AI progress and answers: each progress status line is announced once (`aria-live="polite"`). The grounded answer is announced when it is released. "Access removed" and conflict states use `role="alert"`.
- Forms: visible labels, descriptions linked by `aria-describedby`, errors summarized at top and inline, and the Unknown, Empty and None states exposed as a labelled radio group.

### 6.2 Global keyboard map
| Keys | Action |
|---|---|
| `⌘K` / `Ctrl+K` | Command palette |
| `⌘J` | Toggle AI panel · `⌘⇧J` ask about the current selection |
| `G` then `H`/`G`/`C`/`P`/`O` | Go to Home / Graph / Changes / Perspectives / Ontology |
| `⌘⇧W` | Workspace switcher |
| `/` | Focus search in the current view |
| `⌘Z` | Undo own last operation (no redo in MVP; history via palette "Undo history") |
| `⌘S` | Save perspective (graph) |
| `⌥L` | Toggle accessible list view (graph) |
| `⌘↵` | Submit (capture, apply Change Set, save form) |
| `?` | Context-specific shortcut help |
Single-letter shortcuts are active only when focus is not in a text input, and they can be turned off in user settings (WCAG 2.1.4).

### 6.3 Performance budgets
| Metric | Budget |
|---|---|
| Initial JS (shell + Home), gz | ≤ 250 KB. Graph library, editors and AI panel are lazy chunks |
| LCP Home (warm SSO session, corporate network) | ≤ 2.0 s p75 |
| INP across the app | ≤ 200 ms p75 |
| Palette open / first results | ≤ 50 ms / ≤ 200 ms (server ≤ 150 ms) |
| Inspector open on selection (cached / fetched) | ≤ 100 ms / ≤ 300 ms |
| Focus/expand depth 2 to rendered | ≤ 600 ms (server ≤ 300 ms) |
| Canvas pan/zoom | ≥ 50 fps at 1k visible elements; ≥ 60 fps at 300 |
| SSE event to canvas patch (incl. ID refetch) | ≤ 500 ms |
| AI first progress event | ≤ 1.5 s |
| AI grounded answer released (p90) | Q&A ≤ 10 s · advisor recommendation ≤ 30 s · direct operation ≤ 8 s |
Page-load metrics (bundle size, LCP, INP on Home and route transitions) are measured with Lighthouse CI on a synthetic seed. Canvas fps and SSE-to-patch latency are measured on the canvas benchmark page with scripted Playwright traces (§5), nightly. AI latencies come from server-side metrics and the eval harness (synthetic workloads).

## 7. Frontend testing
- **Unit (vitest):** schema compiler (all 12 datatypes; unknown, empty and none; required-on-active-only; deprecated options), ClaimMarks mapping, quick-add parser (forward and inverse labels, ambiguity, endpoint filtering), FilterState ⇄ URL ⇄ PerspectiveDefinition round-trip, SSE reducer (IDs-only events, gap, own-echo no-op, deletes of selected, deliberate close vs network drop), undo history (conflict path, expired token, no redo), Change Set review reducer (dependency blocking, edit resets approval, approve-all-remaining-valid skips blocked and ambiguous items).
- **Component (Testing Library + MSW with OpenAPI-typed handlers):** inspector conflict card, connect type picker filtering, Change Set keyboard review, AI result card with Undo, confirmation dialog shows typed changes, refusal card, citation focus → highlight call, permission-denied rendering per role, AI-unavailable rendering. AI output rendering test: injected `<img>`, `<script>` and links render inert. AI panel shows progress lines and no answer text before the grounded release, and never shows a "verified" label on an answer. Groups page editable for editors and read-only for viewers.
- **E2E (Playwright, synthetic DGE seed, fake LLM):**
  - J1: pick Demo PM → brief → citations highlight graph (M4. In M2, the AI panel brief).
  - J2: paste the synthetic note → review with keyboard only → apply → graph shows new elements without moving pinned nodes (M3. In M1, the CSV import path).
  - J3: "who leads Education Ontology / path Demo FDE A ↔ Demo Director" → path highlighted with evidence.
  - J4: Home shows the change from a second browser context and deep-links to it.
  - J5: a new member sees the shared-visibility notice and onboarding overview (M4).
  - Also: G08 conflict across two contexts; viewer cannot see edit affordances and a forced API write shows the server 403; workspace switch clears caches and AI conversation (no workspace-A names in DOM or storage after switch); a non-member URL shows Not found identical to a random ID; an admin removes a member in one context and the other context shows "Access removed" with caches and session storage cleared; a CSP test asserts no request leaves the app origin during a full J3 run; keyboard-only canvas navigation.
- **Accessibility:** `@axe-core/playwright` on every route in light and dark mode with zero serious or critical violations; a manual screen-reader pass (VoiceOver + NVDA) on canvas list, Change Set review and forms per milestone. *M1.5 as built:* `@axe-core/playwright` (dev dependency) scans the graph page with the accessible list, the relationship inspector and the path panel open, in light and then dark theme, all rules on, no exclusions (`apps/web/e2e/m1-5.spec.ts`). Its first run found and fixed: the scrollable legend was not focusable (now `tabIndex=0`), and the workspace switcher and account menu names did not contain their visible text (WCAG 2.5.3). The every-route sweep is M1.12.
- **Visual regression (optional):** Playwright screenshots on a fixed seed with `layout.seed` and positions frozen, for the legend, node styles and ClaimMarks.

## 8. Milestone mapping

| Milestone | UI scope |
|---|---|
| **M1 Graph** | Spike M1.1 first. Shell, workspace switcher (data-flag tag), access-removed state, CSP. Graph workspace (canvas, legend, focus/expand, connect, multi-select, path, as-of, table view, list alternative, live updates, undo with history list). Inspector (claims, evidence, history, conflict). Entity page (no brief). Ontology editors with impact preview and templates (no staleness field). Groups page. Perspectives. Command palette and deterministic quick-add (slice M1.10). Change Set inbox and review (CSV import, schema migration), CSV import, admin (members with reason, roles, governance, audit), Home initial (H01), all U01 states, spike M1.1 first |
| **M2 AI** | AI panel (scope chips, progress events and grounded release, citations, result cards with Undo, inline Change Sets, typed confirmations, refusal/reframe), "Ask AI" in palette and Home, AI fallback for quick-add, AI-unavailable states across screens |
| **M3 Capture** | Paste capture with async progress, source-span review, ambiguous matching, contradiction resolution, merge UI (admin, preview, reversal), staleness and reconfirm (incl. the ontology staleness field; Home stale/expiring items in M3.2), assessments tab and dimension editor, retention settings, personal-data search and deletion (admin) |
| **M4 Intelligence** | Full Home (6 components, insights with on-demand recommendation), briefs, onboarding overview, handover review flow, export and authorized-disclosure flows (admin, reference + reason + confirmation), close-out/frozen states |

## 9. API assumptions (to confirm with backend)
1. `GET ontology` returns all definitions with an `ontologyVersion`. Ideally it also returns per-type JSON Schema from the Pydantic compiler, so the zod compiler mirrors server rules exactly.
2. Graph read endpoints return elements plus claim dimensions and per element and per AI response.
3. `graph/neighborhood` supports `depth`, `asOf`, filters, `maxNodes` and a truncated flag. `graph/paths` returns ordered element ID lists.
4. Mutations return the new `version` and an `undoTokenId` for G10-eligible commands. The token is a workspace-scoped server record holding the compensating command. `POST undo/{tokenId}` runs it, and `GET undo?mine` backs the history list (lead decision).
5. SSE events carry IDs and `seq` only (lead decision, ARCHITECTURE §1a). The server sends a distinguishable terminal event (or `401`/`404` on reconnect) when it closes the stream for access removal. A "changes since seq" endpoint supplies actor and source for the updates pill.
6. `POST relationships:validate` (or a dry-run flag) for picker-time cardinality and duplicate hints. Schema dry-run returns affected and non-conforming counts plus samples.
7. Change Set item decisions persist server-side as drafts. Apply takes the approved item IDs plus the fingerprint the client displayed. The server recomputes it and rejects any mismatch (an edit after approval invalidates it).
8. Per-user `last_seen_at` for "since your last visit". The policy matrix is exposed read-only for the Roles page and for disabling affordances (the server still enforces).
9. Problem Details `type` values as listed in ARCHITECTURE §6, plus field JSON Pointers for validation errors.
10. The AI stream emits typed progress events, then one final answer event after grounding verification, carrying citation IDs and a `citationsChecked` flag.
11. Server sets the §4.9 CSP header on the SPA and API responses.

## 10. Issues for the lead

**Resolved by the lead (applied in this revision):**
- I-1: Apply is the single approval act and binds the fingerprint of exactly the items applied. Any later edit invalidates it (§3f).
- I-2: claim detail shows all four dimensions, and lists show notable values. G09 filters stay available in lists and the table view (§1.3).
- I-3: staleness and expiry on Home arrive in M3 (slice M3.2). The ontology staleness field also appears only in M3 (§3a, §3h).
- I-4: the pending Change Set count is an in-app indicator only (§2.2).
- I-5: group management moved out of the admin-only ontology area into the editor-level `/groups` page plus in-context controls (§3k).
- I-6: ≥ 50 fps at 1k and ≥ 60 fps at 300 visible elements (§5, §6.3).
- I-7: node-type and badge colours use the curated accessible palette (§1.2).
- I-8: the command palette and deterministic quick-add are in M1 slice M1.10 (§3g).
- I-9: undo tokens are workspace-scoped server records. SSE carries IDs and seq only. No redo in MVP (§4.4, §4.7).
- Also applied: AI latency per ARCHITECTURE §1a with grounded release and no "verified" over-claiming (§3e). Unsaved canvas state lives in browser session storage. Canvas fps measured on the benchmark page with Playwright traces, not Lighthouse. Access-removed state. CSP `img-src 'self'` with self-hosted assets only (§4.9).

**Still open:**
- **I-10 Workspace creation route** (`/workspaces/new`) and the organization-level permission holder (spec §13).
- **I-11 Undo token lifetime.** The history list assumes tokens outlive a page reload within the session. The server-side expiry, and whether tokens survive logout, need a backend decision.
- **I-12 Stream closure signal.** A distinguishable terminal SSE event for access removal (§9 item 5) must be agreed with the backend, so the UI does not mistake it for a network drop.
- **I-13 CSP for canvas export.** If PNG export is kept, `img-src` may need `blob:`/`data:`. Confirm, or drop export from MVP.

## Unit8 visual identity (apps/web)

- Tokens in `apps/web/src/index.css`: Unit8 blue `#1343F0` (fills, focus), black header in both themes, page `#F3F3F3`, white cards, muted text `#606266`. In dark mode filled buttons stay `#1343F0`, while link/accent text and the focus ring use the lighter `--ink-text` / `#8DA3FF` for WCAG AA.
- Typography: body "Neue Montreal" 400, headings/buttons/eyebrows "Sharp Grotesk" 700 (Inter Variable fallback). Text buttons are pill-shaped, uppercase, 12px, bold, tracked.
- Brand fonts are commercial and NOT bundled. `@font-face` rules use `local()` sources only. To enable exact typography, drop licensed woff2 files into `apps/web/public/fonts/` and add `url("/fonts/...woff2") format("woff2")` sources to the `@font-face` rules in `index.css`.
- Logo: `public/brand/octopus-logo.png` rendered via the `.brand-logo` CSS mask (follows `currentColor`; white on the header). Favicons: `favicon-32.png`, `apple-touch-icon.png`.
