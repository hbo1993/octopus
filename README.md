# Octopus

Configurable, graph-first engagement intelligence workspace for consulting teams. See `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md` and `docs/ROADMAP.md`.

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

Workspaces open on **Graph**. Search for entities by name or alias above the canvas, or use the graph controls to expand neighborhoods, inspect connections, or switch to the accessible list. Create or edit nodes and relationships on **Entities** and configure their types from the admin links.

Create and edit named groups under **Admin → Groups**. Choose a vertical column or horizontal row. A group rename updates its assigned entities. Assign memberships from the **Groups** picker in **Entities → Edit**. Set a primary group when an entity belongs to several. In **By group** layout, horizontal rows appear below the vertical columns. **By node type** stacks the visible entities by type.

Click the node and relationship pills in the graph legend to toggle types in either layout. Hiding a node type also hides its incident edges. **Clear filters** restores all types.

Select an **Opportunity view** above the graph to group entities by MEDPICC. Editors can assign tags in a node's inspector. The first tag determines the column, and untagged entities stay visible with their existing relationships. Create entities with the `opportunity` node type to add choices to the selector. New DGE demos include two examples.

To try the sample engagement, create a synthetic workspace and click **Load DGE demo** on the empty graph. The app loads the bundled ontology and sample data and focuses Education Ontology. Search **Delivery Engineer** above the canvas to find Demo FDE A by alias.

Use **Time travel** above the graph to scrub, step through changes, play the timeline, or jump to a date. Adjust the playback speed and hover over a bar to preview its changes, or click it to jump to that day. **Summarize with Octopus AI** describes the hovered or selected day using its historical snapshots. **Try replay demo** opens the seven-step Project Atlas example inside the timeline. Click a historical entity to inspect its attributes. The replay uses explicit start dates when available and creation timestamps otherwise. Older snapshots use the history Octopus had already saved. Permanently deleted records are erased from replay.

In a synthetic workspace, **Octopus AI** opens beside the graph on desktop and is available from the AI button on narrow screens. Ask **Who leads Education Ontology?** or **How are Demo FDE A and Service Operations connected?** Click a source to focus the graph and keep the answer open. The local fake retrieves and cites graph records for supported question patterns and works with `OCTOPUS_LLM=fake` without API credentials.

Try **What should we do next for Education Ontology?** for a cited recommendation. In the same chat, draft a task with **Create a task named Confirm buying process assigned to Demo FDE A**, then say **Assign that task to Demo PM instead**. Review the updated Change Set before applying it. If meeting notes produce a suggested opportunity, ask **Show me why you proposed that opportunity** to see the original quotes and graph sources.

The opt-in Anthropic pilot uses `OCTOPUS_LLM=anthropic`, a synthetic-only `OCTOPUS_ANTHROPIC_API_KEY`, and the account's `OCTOPUS_ANTHROPIC_MODEL` Sonnet model ID. The adapter selects from Standard synthetic graph findings. Internal Only answers stay local. To review informal meeting notes with Claude, enable **Send synthetic notes to Claude when local capture finds no changes** in the chat composer. For example, paste *The meeting confirmed that Demo PM has assumed the Delivery Coordinator role.* Review the exact excerpt and the proposed update before approving it.

Run the pilot smoke with `uv --directory apps/api run python scripts/evaluate_ai.py` against the local app. Use `--url` for a different local web port and `--provider anthropic` to explicitly exercise a configured synthetic-only account. The smoke scores a small set of bundled demo cases. The full model-scored release targets are in `evals/thresholds.yaml`.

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

## What works

- **CP1:** sign in via mock OIDC, create and switch workspaces (synthetic flag), member list and role management.
- **CP2 (node types and entities):** administrators define node types and their properties (text, number, percentage, yes/no, date, single/multi select, URL; required-for-complete, personal-data flag, options can be added or deprecated). Editors create, edit and archive/restore entities from a list with type filter and search. Each property can be a value or one of the explicit states Unknown, Empty or Not applicable. Entities missing a required property are flagged Incomplete and can still be saved. Viewers read only; other workspaces' entities behave as non-existent.
- **CP3 (relationships and graph):** administrators define relationship types with forward and inverse labels, symmetric and self-loop options, and allowed source/target node types (or any type). Editors connect entities from the entity page (Connect dialog; the relationship reads as a sentence and is grouped by point-of-view label) and see it from both sides. The graph page opens focused on one entity, with expand, focus, fit, depth 1 or 2, an inspector, an accessible entity list (Alt+L), keyboard navigation and Connect (C) or drag-to-connect; layout is kept in the session and separate from graph facts. Viewers can explore but not connect; other workspaces' entities and relationships behave as non-existent.
- **M1.3 (nodes and entity page):** archiving an entity archives its active relationships with it (the dialog states how many), and restoring brings them back once both ends are active. Delete is for correcting mistakes: it previews every incident relationship and needs explicit confirmation; a change after the preview stops the delete. Entities have aliases, and creating an entity whose name or alias matches an active entity of the same type (ignoring case and spacing) shows a "Possible duplicate" warning with links and "Create anyway". Editors can mark a record Internal only (a distribution classification, visible to all members). Changing it back to Standard is not possible for anyone yet: the administrator downgrade arrives with governance in M1.12. Selecting one type on the Entities page shows a table with a column per property. Projects are an ordinary configured node type (synthetic DGE ontology in `fixtures/synthetic/dge/ontology.json`), never a permission boundary.
- **M1.4 (relationships and time):** administrators flag node types as context-capable or association, mark properties as temporal, and give relationship types rules: allowed context types, "at most" limits per source or target with a scope (overall, per active period, per context node) and a duplicate policy; existing rules can only be loosened. Relationships carry validity dates (Start and End, each a date with precision, Unknown or Open-ended) and an optional context such as a project. The entity page has an "As of" date that lists only relationships valid that day and tags uncertain ones. Ending a relationship keeps it in history with an "Ended" tag; Delete is a separate, confirmed action for relationships entered in error. Limits and duplicates are checked on the server for every write, with a link to the conflicting relationship. Association types (for example an Assignment linking a person to a project) take named participant roles, are flagged incomplete when a required participant is missing, can be named after their participants, and are drawn on the graph as one edge ("Collapse associations"). The synthetic DGE ontology covers the Appendix A time scenarios.
- **M1.5 (graph canvas):** the graph opens focused on an entity ("Open in graph"), at depth 1 or 2, and expands (`E`) or collapses an expansion (`⇧E`) without moving anything already on screen. "How are these connected?": `P` or the Path button finds up to 3 of the shortest connections (at most 4 steps) between two entities, highlights them, lists each as a sentence ("Demo FDE A → reports to → Demo PM → leads → Education Ontology") and keeps the result in the URL; a search cut short at a very connected entity says so instead of claiming "not connected". Click a relationship or entity to inspect it, and follow the inspector link to manage it on the entity page. The connection picker on that page shows only the relationship types the ontology allows. The canvas is fully keyboard-operable (arrows, `]`/`[`, Enter, `F`, `0`, `⌥L` for the accessible list) and is checked with axe in light and dark themes. Layout stays in the browser session and is never stored as a fact.

- **M1.6 (claims and evidence):** Review claim dimensions and history on entity and relationship pages, attach evidence, and reconfirm active claims once any dispute is resolved. Effective Internal Only classification follows evidence and related records. Superseded property values retain their classification in history.
- **M1.8-lite (reviewed graph edits):** Open **Change sets** to review a proposal, edit supported fields, and choose which items to apply. Editors can try the flow with **Propose an entity**, and can undo applied changes until subsequent graph edits make the undo unsafe. The API also supports staging relationships, renames, and relationship date changes.
- **M1.10-lite (entity search):** The Entities list and graph pickers search entity names and aliases within the active workspace.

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
