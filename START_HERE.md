# Start here

Octopus is a graph-first workspace for consulting teams. The current build is a pilot. Use the DGE and Project Atlas sample data to try it locally.

## Run and explore

1. Follow the prerequisites in [README](README.md), then run `./start_octopus.sh` from the repository root. The script brings up local Postgres and mock sign-in, applies migrations, and starts the API and web app.
2. At [localhost:5173](http://localhost:5173), sign in with a synthetic username such as `alice`. Create a workspace and select **Load DGE demo** on its empty graph.
3. Ask Octopilot, the assistant, **Who leads Education Ontology?** or **How many people are in this workspace?** (needs Claude configured). Click a source to focus the graph. **Follow answers on graph** controls automatic highlighting.
4. Try **Create a task named Confirm buying process assigned to Demo FDE A**, then apply the prepared Change Set and check **Tasks**. You can edit a proposed change in the chat before applying it; full Change Set review is under the user menu.
5. Open **Time travel** in the graph toolbar, then play or scrub the floating timeline: the same graph shows each recorded step, with a brief halo on what changed. Open **Changes** on the timeline for the day's changes and **Summarize this day with Octopilot**.
6. Ask in plain language about an opportunity or its tasks, or paste meeting notes and let Claude propose the changes. Open **Account → Roadmap** to see the pilot's current scope and priorities.

To set up a new engagement from a spreadsheet or document, use **Import a file** (editors and administrators).

The data model has built-in kinds that every workspace shares: **Person** (Title, Responsibilities, Start date, Profile, power & interest, notes, Company), **Event** (subject, Description, date, status, channel) and **Milestone** (subject, Description, target date, owner, status), plus **Opportunity** (MEDPICC). **Company** and **Power & interest** are built-in group categories. Engagement-wide information lives in the **Client** tab, not in the graph. See [ADR-0026](docs/decisions/0026-events-as-interactions.md) and [ADR-0027](docs/decisions/0027-built-in-person-and-company.md).

The default `OCTOPUS_LLM=fake` runs the app without an AI provider: the Octopilot panel then says Claude is not configured. Set `OCTOPUS_LLM=anthropic` with a key and model (see the README) to chat with Claude.

## Find the implementation

| Area | Where to start |
| --- | --- |
| Workspace, roles, data boundaries | [Workspace module](apps/api/octopus/modules/workspaces/), [command bus and policy](apps/api/octopus/modules/commands/), [security design](docs/SECURITY.md) |
| Nodes, relationships, groups, and MEDPICC | [Graph module](apps/api/octopus/modules/graph/), [ontology](apps/api/octopus/modules/ontology/), [group and opportunity UI](apps/web/src/features/) |
| Canvas, graph state, and inspectors | [Graph feature](apps/web/src/features/graph/), [canvas adapter](apps/web/src/graph/) |
| Octopilot agent, provider, and chat history | [AI API](apps/api/octopus/modules/ai/api.py), [agent loop](apps/api/octopus/modules/ai/agent.py), [read tools](apps/api/octopus/modules/ai/service.py), [change builders](apps/api/octopus/modules/ai/changes.py), [Claude adapter](apps/api/octopus/modules/ai/anthropic.py), [private chat history](apps/api/octopus/modules/ai/conversations.py), [replay recap](apps/api/octopus/modules/ai/timeline.py), [AI panel](apps/web/src/features/ai/), [ADR-0016](docs/decisions/0016-single-claude-agent.md) |
| Workspace import from a file | [Bootstrap module](apps/api/octopus/modules/bootstrap/) (ingest, inference, schema, resolution, batch plan, service), [import page](apps/web/src/features/bootstrap/), [tests](apps/api/tests/test_bootstrap.py), [ADR-0015](docs/decisions/0015-workspace-bootstrap-from-a-file.md) |
| Review, approval, and compensation | [Change Set service](apps/api/octopus/modules/changesets/service.py), [Change Set UI](apps/web/src/features/changesets/) |
| Time travel | [Replay queries](apps/api/octopus/modules/graph/replay.py), [graph replay UI](apps/web/src/features/graph/GraphReplay.tsx), [Atlas demo](apps/web/src/features/graph/replayDemo.ts) |
| Persistent data and API contracts | [Alembic migrations](apps/api/migrations/versions/), [OpenAPI](apps/api/openapi.json), [generated web types](apps/web/src/api/schema.d.ts) |
| Sample engagement and tests | [DGE fixtures](fixtures/synthetic/dge/), [API tests](apps/api/tests/), [browser tests](apps/web/e2e/) |

## Work on a change with Claude Code

Open the repository root in Claude Code. [CLAUDE.md](CLAUDE.md) provides project instructions and [.claude/agents](.claude/agents/) contains optional project agents. A useful starting prompt is “Read CLAUDE.md and START_HERE.md, inspect the code and tests for my requested change, and explain the current behavior before editing.”

[Product requirements](docs/PRODUCT_SPEC.md) and [ADRs](docs/decisions/) define intent and constraints. The [product roadmap](apps/web/src/features/roadmap/ROADMAP.md) records current priorities, the [implementation roadmap](docs/ROADMAP.md) records milestones, and the [backlog](docs/BACKLOG.md) tracks detailed open work. Use current code and tests to confirm implementation details before extending a feature.

Run focused checks for the feature you change. Run browser tests with the app running and Playwright Chromium installed.

```bash
uv --directory apps/api run pytest -q tests/test_ai_conversations.py tests/test_graph_replay.py
pnpm --dir apps/web lint
pnpm --dir apps/web build
pnpm --dir apps/web exec playwright test e2e/ai-qa.spec.ts e2e/graph-replay.spec.ts
```

After changing an API schema, run `make openapi` and `pnpm --dir apps/web gen:api`. The API test fixture uses the dedicated `octopus_test` database. Keep it separate from the local workspace database.
