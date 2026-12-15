# Octopus

Configurable, graph-first engagement intelligence workspace for consulting teams. For the repo map and Claude Code handoff, see [Start here](START_HERE.md).

> **Synthetic data only.** Local development uses a mock identity provider and synthetic users. Do not load real client data.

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

Create and edit named groups under **User menu → Groups**. Choose a vertical column or horizontal row. A group rename updates its assigned entities. Assign memberships from the **Groups** picker in **Entities → Edit**. Set a primary group when an entity belongs to several. In **By group** layout, horizontal rows appear below the vertical columns. **By node type** stacks the visible entities by type.

Click the node and relationship pills in the graph legend to toggle types in either layout. Hiding a node type also hides its incident edges. **Clear filters** restores all types.

Select an **Opportunity view** above the graph to group entities by MEDPICC. Editors can assign tags in a node's inspector. The first tag determines the column, and untagged entities stay visible with their existing relationships. Create opportunities from the dedicated **Opportunities** page and enter the MEDPICC details, champions, and economic buyers. The graph draws stakeholder links from those assignments. New DGE demos include two examples.

To try the sample engagement, create a synthetic workspace and click **Load DGE demo** on the empty graph. The app loads the bundled ontology and sample data and focuses Education Ontology. Search **Delivery Engineer** above the canvas to find Demo FDE A by alias.

Use **Time travel** above the graph to open the timeline below the canvas. Historical snapshots support entity search, legend filters, free and grouped layouts, and a read-only inspector. Octopus AI stays beside the graph and uses live data for chat. Use the timeline to scrub, step through changes, play the timeline, or jump to a date. Adjust the playback speed and hover over a bar to preview its changes, or click it to jump to that day. **Summarize with Octopus AI** reads the selected day’s recorded steps in order, including changes that were reversed later that day. Click an event in the recap to inspect it on the graph. The hover preview compares the start and end of the day and uses the Change Sets colors for new, removed, and previous values. **Try replay demo** opens the seven-step Project Atlas example inside the timeline. Click a historical entity to inspect its attributes. The replay uses explicit start dates when available and creation timestamps otherwise. Older snapshots use the history Octopus had already saved. Permanently deleted records are erased from replay.

In a synthetic workspace, **Octopus AI** opens beside the graph on desktop and is available from the AI button on narrow screens. Ask **Who leads Education Ontology?** or **How are Demo FDE A and Service Operations connected?** Click a source to focus the graph and keep the answer open. With the opt-in Claude chat mode, Octopus gives Claude bounded, read-only tools to search, inspect, count, and connect configured graph entities; Claude can combine those reads, while Octopus renders only cited server-owned findings. Counts and any reads involving Internal Only data stay local and are labeled as local. The local fake retrieves and cites graph records for supported question patterns and works with `OCTOPUS_LLM=fake` without API credentials.

Try **What should we do next for Education Ontology?** for a cited recommendation. In the same chat, draft a task with **Create a task named Confirm buying process assigned to Demo FDE A**, then say **Assign that task to Demo PM instead**. Review the updated Change Set before applying it. If meeting notes produce a suggested opportunity, ask **Show me why you proposed that opportunity** to see the original quotes and graph sources.

Ask **What changed on April 13?** to review recorded graph steps for a UTC date, then **What changed just before that?** for the earlier step. **Since my last login** summarizes activity in the current workspace from the previous recorded successful sign-in. The recap is available from the second sign-in after the migration. Follow a change link to inspect the affected node or relationship in Time travel. Timeline answers run locally and report when a large result has been shortened.

The opt-in Anthropic pilot uses `OCTOPUS_LLM=anthropic`, a synthetic-only `OCTOPUS_ANTHROPIC_API_KEY`, and the account's `OCTOPUS_ANTHROPIC_MODEL` Sonnet model ID. Enable **Send chat text and eligible Standard graph context to Claude** in the chat composer for natural conversation and broader, bounded graph questions; this is off by default and applies while the chat panel stays in that workspace. Opted-in chat text and eligible Standard graph findings may be sent to Claude. Internal Only context stays local, and Octopus renders graph facts from its own cited findings. All graph writes remain reviewable Change Sets. To send notes for extraction, separately enable **Send synthetic notes to Claude when local capture finds no changes**. For example, paste *The meeting confirmed that Demo PM has assumed the Delivery Coordinator role.* Review the exact excerpt and the proposed update before approving it. Never use real client data with the synthetic-only pilot.

Run the pilot smoke with `uv --directory apps/api run python scripts/evaluate_ai.py` against the local app. Use `--url` for a different local web port and `--provider anthropic` to explicitly exercise a configured synthetic-only account. The smoke scores a small set of bundled demo cases. The full model-scored release targets are in `evals/thresholds.yaml`.

### Set up a workspace from a file

In a synthetic workspace, editors and administrators open **Account → Import a file** (also in the Octopus AI panel). Upload a sales intelligence file of up to 10 MB: .xlsx, .csv, .tsv, .docx, .pptx, .pdf, .md or .txt. Tables are read locally: each sheet becomes a node type, columns become typed properties, columns that name rows of another sheet become relationship types, and grouping columns such as Region become groups. Deal sheets map to opportunities, with Champion and Economic buyer columns filling MEDPICC. With Anthropic configured, opt in to let Claude read prose; Internal Only files stay local.

Review the proposed schema, with a source passage for each proposal, and apply it (an administrator is needed when new types are created). Answer any "Are these the same?" questions, then **Stage next batch** repeatedly. Each batch is a Change Set of up to 20 changes in dependency order. Importing an updated file only fills missing values. See [ADR-0015](docs/decisions/0015-workspace-bootstrap-from-a-file.md).

### Start a project from a brief

In a synthetic workspace, open **Octopus AI → Start a project**. Paste a brief or import a `.txt` or `.md` file of up to 60,000 characters. **Load sample brief** works with the local provider. For unstructured prose, configure Anthropic and opt in under **Send this synthetic brief to Claude to analyze prose**. Briefs marked **Internal Only** stay local.

Review entity matches, roles, relationship direction, and the source passages. Administrators can confirm proposed types in the existing ontology forms. After saving types, reanalyze the brief with **Stage compatible new records in a Change Set** checked. A Change Set holds up to 20 changes and requires approval before the graph records are created.

Run the project kickoff smoke with `uv --directory apps/api run python scripts/evaluate_kickoff.py`. It checks identity and alias resolution, project-specific roles, directed links, missing types, ambiguous names, and exact source quotes on five bundled synthetic briefs. Run with `--provider anthropic` against a local app configured for Claude to score the prose versions, including a role stated under a project heading later in a long brief. Every case runs as a preview in a fresh synthetic workspace.

Stop with `Ctrl-C` and `make down`. `make reset-db` deletes the local database volume.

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

- **Workspaces and ontology.** Mock OIDC sign-in, workspace switching, role-based writes, configurable node and relationship types, properties, aliases, and named groups. The canvas supports type and group layouts, click-to-filter legends, and a configurable secondary display property.
- **Graph editing and evidence.** Inspect node attributes, expand neighborhoods, and find paths. Manage entities and relationships on their record pages. Supported edits preserve claim history and evidence. Archiving is reversible, while confirmed permanent deletion removes associated replay history.
- **Opportunities and tasks.** Review opportunity details and MEDPICC stakeholder roles in the dedicated opportunity view. Tasks can have an assignee, a due date, a status, and a link to a graph record.
- **Workspace import.** Propose and apply a schema from a spreadsheet, document, deck or PDF, resolve people and organizations across the file and the graph, and stage the records in reviewed batches.
- **Octopus AI.** The side panel answers supported graph questions with citations and routes supported writes through Change Sets. Meeting notes can produce tasks, graph updates, MEDPICC changes, and suggested opportunities with exact source passages. Conflicting claims are flagged for review. Chat follow-ups can revise draft tasks or explain an opportunity suggestion. The panel restores your latest 50 chat turns per workspace after a reload. **Clear chat** deletes that transcript and keeps saved Change Sets. Meeting notes are represented by a label in the saved chat, with captured source excerpts in the Change Set.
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
