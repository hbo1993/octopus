# Octopus

Configurable, graph-first engagement intelligence workspace for consulting teams. For the repo map and Claude Code handoff, see [Start here](START_HERE.md).

> Local development uses a mock identity provider and test users.

## Prerequisites

- Docker with Compose (e.g. Colima on macOS: `brew install colima docker docker-compose && colima start`)
- [uv](https://docs.astral.sh/uv/) (installs Python 3.13 automatically)
- Node 22.18+ and pnpm (the `node bench/*.ts` scripts rely on unflagged TypeScript type stripping, added in 22.18)

## Run locally

One command does everything (starts Docker/Colima, installs dependencies, starts Postgres and the mock login server, migrates, runs API and web, opens the browser):

```bash
./start_octopus.sh            # add --no-open to skip opening the browser
```

Or step by step:

```bash
colima start            # if using Colima
make setup              # .env from .env.example, API + web dependencies
make up                 # PostgreSQL 17 (:5432) + mock OIDC (:8080)
make migrate            # apply database migrations
make dev                # API on :8000 and web on :5173 (or: make api / make web)
```

Open **http://localhost:5173**. You are redirected to the mock identity provider: type any username (e.g. `alice`) and click **Sign-in**. The email becomes `<username>@synthetic.test`.

Workspaces open on **Graph**. Search by name or alias above the canvas, expand or isolate nodes, inspect attributes, and undo the latest supported graph-view action with **Undo** or **⌘Z / Ctrl+Z**. Manage records from **Entities**, **Opportunities**, and **Tasks**. Open the user menu for **Change sets** and workspace administration.

Create and edit groups under **User menu → Groups**. Groups are values in categories: **Company** by default and the built-in **Power & interest** (Manage closely, Keep satisfied, Keep informed, Monitor). Each category applies to chosen node types, and a record holds at most one value per category. Choose a vertical column or horizontal row for each group. A group rename updates its assigned entities. Pick a record's values in its inspector or in **Entities → Edit**. Power & interest is hidden for the team's own members. In **By group** layout, horizontal rows appear below the vertical columns. **By node type** stacks the visible entities by type.

Click the node and relationship pills in the graph legend to toggle types in either layout. Hiding a node type also hides its incident edges. **Clear filters** restores all types.

Select an **Opportunity view** above the graph to group entities by MEDPICC. Editors can assign tags in a node's inspector. The first tag determines the column, and untagged entities stay visible with their existing relationships. Create opportunities from the dedicated **Opportunities** page and enter the MEDPICC details, champions, and economic buyers. The graph draws stakeholder links from those assignments. New DGE demos include two examples.

To try the sample engagement, create a workspace and click **Load DGE demo** on the empty graph. The app loads the bundled ontology and sample data and focuses Education Ontology. Search **Delivery Engineer** above the canvas to find Demo FDE A by alias.

Use **Time travel** in the graph toolbar to see the same graph at an earlier moment: a small timeline floats over the canvas (play, step, scrub, pick a date, see the day's changes, back to live). Nodes keep their places, and search, filters, layouts and the inspector work on the past graph, read-only. Octopilot stays beside the graph and uses live data for chat. Use the timeline to scrub, step through changes, play the timeline, or jump to a date. Adjust the playback speed and hover over a bar to preview its changes, or click it to jump to that day. **Summarize with Octopilot** reads the selected day’s recorded steps in order, including changes that were reversed later that day. Click an event in the recap to inspect it on the graph. The hover preview compares the start and end of the day and uses the Change Sets colors for new, removed, and previous values. **Try replay demo** opens the seven-step Project Atlas example inside the timeline. Click a historical entity to inspect its attributes. The replay uses explicit start dates when available and creation timestamps otherwise. Older snapshots use the history Octopus had already saved. Permanently deleted records are erased from replay.

**Octopilot**, the assistant, opens beside the graph on desktop and is available from the AI button on narrow screens. Ask **Who leads Education Ontology?** or **How are Demo FDE A and Service Operations connected?** Click a source to focus the graph and keep the answer open. Octopilot is a single Claude agent: ask in your own words. A model picker in the panel defaults to **Auto**, the configured model. Claude can search, inspect, count and connect graph entities, tasks and opportunities, combine several reads in one turn, and answer with the sources linked inside the sentences. Ask it to change the graph (for example **Add Jane Doe as a Person and link her to Education Ontology**) and it prepares a Change Set that you review and apply with one click; it never changes the graph by itself. Claude needs the configuration below; without it the panel says Claude is not configured.

Try **What should we do next for Education Ontology?** for a cited recommendation. In the same chat, draft a task with **Create a task named Confirm buying process assigned to Demo FDE A**, then say **Assign that task to Demo PM instead**. Review the updated Change Set before applying it. If meeting notes produce a suggested opportunity, ask **Show me why you proposed that opportunity** to see the original quotes and graph sources.

Ask **What changed on April 13?** to review recorded graph steps for a UTC date, then **What changed just before that?** for the earlier step. **Since my last login** summarizes activity in the current workspace from the previous recorded successful sign-in. The recap is available from the second sign-in after the migration. Follow a change link to inspect the affected node or relationship in Time travel. Timeline answers run locally and report when a large result has been shortened.

Octopilot uses `OCTOPUS_LLM=anthropic`, an `OCTOPUS_ANTHROPIC_API_KEY`, and the account's `OCTOPUS_ANTHROPIC_MODEL` model ID (use a current Claude model ID). With it configured, chat messages and the workspace content Claude reads through its tools are sent to Anthropic. Every workspace is treated the same way (ADR-0023). Paste meeting notes into the chat and Claude proposes the changes they imply as a Change Set to review. Membership, roles, schema changes and exports stay manual. See [ADR-0016](docs/decisions/0016-single-claude-agent.md).

### Set up a workspace from a file

Editors and administrators open **Account → Import a file** (also in the Octopilot panel). Upload a sales intelligence file of up to 10 MB: .xlsx, .csv, .tsv, .docx, .pptx, .pdf, .md or .txt. Tables are read locally: each sheet becomes a node type, columns become typed properties, columns that name rows of another sheet become relationship types, and grouping columns such as Region become groups. Deal sheets map to opportunities, with Champion and Economic buyer columns filling MEDPICC. With Anthropic configured, opt in to let Claude read prose.

Octopus reads the whole file first, then shows the proposed types, records, links and client information in one review, each with a source passage. Say which person in the file is you, then click **Create graph** (an administrator is needed when new types are created). Everything is applied as Change Sets you can undo, and whatever the file leaves missing (a date, a required field, a possible duplicate) becomes a task assigned to you. Importing an updated file only fills missing values. See [ADR-0015](docs/decisions/0015-workspace-bootstrap-from-a-file.md).

Stop with `Ctrl-C` and `make down`. `make reset-db` deletes the local database volume.

## Deploy to Azure

Every push to `main` that passes CI deploys to Azure Container Apps. The one-time Azure, Entra ID and GitHub setup is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) ([ADR-0024](docs/decisions/0024-azure-container-apps-deployment.md)).

## Tests

| Command | What runs |
|---|---|
| `make test` | API tests (pytest, against a fresh `octopus_test` database; needs `make up`) |
| `make lint` / `make typecheck` | Ruff, Pyright (strict) |
| `pnpm --dir apps/web test` | Web unit tests (Vitest) |
| `pnpm --dir apps/web test:build` | Production build guard: a full `vite build`, then checks no bench code, React Flow chunk or worker, and no inlined fonts reach `dist/` (also run by `make ci`) |
| `make e2e` | Playwright browser tests (needs `make dev` running; first run: `pnpm --dir apps/web exec playwright install chromium`) |
| `make ci` | Portable CI: lint, types, tests, OpenAPI drift and build for API and web (`OCTOPUS_CI_E2E=1` adds e2e) |

After changing API schemas: `make openapi && pnpm --dir apps/web gen:api`.

## What's in the pilot

- **Workspaces and ontology.** Mock OIDC sign-in, workspace switching, role-based writes, configurable node and relationship types, properties, aliases, and groups in categories (including Power & interest). The canvas supports type and group layouts, click-to-filter legends, and a configurable secondary display property.
- **Graph editing and evidence.** Inspect node attributes and expand neighborhoods. Manage entities and relationships on their record pages. Supported edits preserve claim history and evidence. Archiving is reversible, while confirmed permanent deletion removes associated replay history.
- **Events.** A built-in Event type with a business date, a planned or confirmed status, an important star and an optional channel (Meeting, Call, Email, Chat, Workshop, Work by default; administrators edit the list and icons). Events link to their participants. An event between two records is drawn as a hexagon with its channel icon on the line; three or more participants get a small hub. **Merge events** (on by default) combines events between the same records with the same channel into one marker with a count. Right-click one or several records to **Add event…**. A planned event creates a "Confirm: <title>" task.
- **Milestones, notes and the Client tab.** Built-in milestones with a status set by people, progress from linked events and dependencies. Notes on records carry a claim type, author, date and important star; **Rewrite with Octopilot** tidies the text. The Client tab holds short points in up to four sections.
- **Opportunities and tasks.** Review opportunity details and MEDPICC stakeholder roles in the dedicated opportunity view. Tasks can have an assignee, a due date, a status, and a link to a graph record. Typed tasks offer direct actions: confirm an event, settle a possible duplicate, add an event with its date, or fill in missing values.
- **Workspace deletion.** The administrator who created a workspace can delete it after typing its name ([ADR-0025](docs/decisions/0025-workspace-deletion.md)).
- **Workspace import.** Build a graph from a spreadsheet, document, deck or PDF in one step: one review of the types and records found, then Create graph, with tasks for what the file leaves missing.
- **Octopilot.** One Claude agent in the side panel understands plain language, queries the graph, tasks and opportunities (combining several reads when needed) and answers with clickable sources. Ask it to change the graph, including from pasted meeting notes, and it prepares a Change Set that you review and apply; it never writes by itself. A model picker defaults to Auto. The panel restores your latest 50 chat turns per workspace after a reload. **Clear chat** deletes that transcript and keeps saved Change Sets.
- **Time travel.** Play or scrub retained graph revisions, inspect historical attributes, and explore daily changes in the histogram. Historical snapshots have a display cap of 300 entities and 5,000 relationships.

Open **Account → Roadmap** in Octopus to see what is available and what is next. The same [product roadmap](apps/web/src/features/roadmap/ROADMAP.md) is in this repository, alongside the [implementation milestones](docs/ROADMAP.md) and [engineering backlog](docs/BACKLOG.md).

## Graph library benchmark (M1.1 spike)

Synthetic data only. The results are in [`docs/benchmarks/2026-12-graph-spike.md`](docs/benchmarks/2026-12-graph-spike.md) and the decision is in [ADR-0014](docs/decisions/0014-graph-library-spike-result.md).

- **Bench page (dev only):** with `make dev` (or `make web`) running, open `http://localhost:5173/__bench?lib=cytoscape&dataset=S`. URL parameters: `lib` (`cytoscape`, `reactflow`), `dataset` (`S`, `M`, `L`, `hub`, `parallel`, `labels`), `cap`, `connect=1`, `tuned=1`, `theme`, `lod`, `cull` (`0` or `1`: force React Flow viewport culling off or on; absent = adapter default), `ontology=strict`. The route is absent from production builds.
- **Benchmark runner:** Playwright drives headed Chrome against a production-like bench build (`dist-bench/`).

```bash
pnpm --dir apps/web bench:run                     # full matrix (about 1–2 h), writes docs/benchmarks/2026-12-graph-spike.{md,json}
pnpm --dir apps/web bench:run --lib reactflow --dataset M --throttle 4 --repeats 1   # one scenario, writes node_modules/.tmp/bench-partial.*
pnpm --dir apps/web bench:run --from-json ../../docs/benchmarks/2026-12-graph-spike.json   # re-render the markdown only
```

Other runner flags: `--no-build`, `--skip-csp`, `--skip-bundle`, `--skip-production`, `--controls`, `--dsf`, `--out`. Keep the laptop awake and plugged in, and leave the Chrome windows on screen.

- **CSP preview:** builds the bench and serves it with the UI_DESIGN §4.9 Content-Security-Policy header.

```bash
pnpm --dir apps/web bench:csp                     # --csp strict (default): style-src 'self'
pnpm --dir apps/web bench:csp --csp inline        # style-src 'self' 'unsafe-inline'; or --csp none
pnpm --dir apps/web bench:csp --port 4174 --no-build
```

## Layout

```
apps/api      FastAPI modular monolith (Python 3.13, SQLAlchemy 2, Alembic)
apps/web      React 19 + Vite + TanStack Router/Query + Tailwind v4
infra/        Postgres roles init, mock OIDC config
docs/         Spec, architecture, ADRs, plans
scripts/ci.sh Portable CI
```
