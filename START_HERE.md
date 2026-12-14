# Start here

Octopus is a graph-first workspace for consulting teams. The current build is a synthetic-data pilot. Use DGE and Project Atlas to try it locally.

## Run and explore

1. Follow the prerequisites in [README](README.md), then run `./start_octopus.sh` from the repository root. The script brings up local Postgres and mock sign-in, applies migrations, and starts the API and web app.
2. At [localhost:5173](http://localhost:5173), sign in with a synthetic username such as `alice`. Create a workspace and select **Load DGE demo** on its empty graph.
3. Try **Who leads Education Ontology?** in Octopus AI. Click a source to focus the graph. **Follow answers on graph** controls automatic highlighting.
4. Try **Create a task named Confirm buying process assigned to Demo FDE A**, then **Assign that task to Demo PM instead** in the same conversation. Apply the draft and check **Tasks**. Find full Change Set review under the user menu.
5. Open **Time travel → Try replay demo** for the seven-step Project Atlas story. Play at different speeds, hover or select a histogram bar, and try **Summarize with Octopus AI** on April 13. The example is separate from workspace data.
6. Try **Summarize the Education Ontology Extension opportunity**, followed by **What tasks are linked to it?**. Open **Account → Roadmap** to see the pilot's current scope and priorities.

For a new engagement, open **Octopus AI → Start a project** in a synthetic workspace. Load the sample or paste up to 60,000 characters. The local provider reads the sample's Entity and Link format. With Anthropic configured, explicitly opt in to analyze unstructured synthetic text. Review the exact source passages, resolve uncertain matches, and have an administrator confirm proposed types. Analyze again after schema changes and choose **Stage compatible new records in a Change Set** to review graph creation.

The default `OCTOPUS_LLM=fake` supports the local examples. The Anthropic integration is optional and the README lists its configuration.

## Find the implementation

| Area | Where to start |
| --- | --- |
| Workspace, roles, data boundaries | [Workspace module](apps/api/octopus/modules/workspaces/), [command bus and policy](apps/api/octopus/modules/commands/), [security design](docs/SECURITY.md) |
| Nodes, relationships, groups, and MEDPICC | [Graph module](apps/api/octopus/modules/graph/), [ontology](apps/api/octopus/modules/ontology/), [group and opportunity UI](apps/web/src/features/) |
| Canvas, graph state, and inspectors | [Graph feature](apps/web/src/features/graph/), [canvas adapter](apps/web/src/graph/) |
| Chat routing, provider, and capture | [AI API](apps/api/octopus/modules/ai/api.py), [proposal parser](apps/api/octopus/modules/ai/proposals.py), [follow-ups](apps/api/octopus/modules/ai/followups.py), [private chat history](apps/api/octopus/modules/ai/conversations.py), [timeline questions](apps/api/octopus/modules/ai/timeline.py), [AI panel](apps/web/src/features/ai/) |
| Workspace import from a file | [Bootstrap module](apps/api/octopus/modules/bootstrap/) (ingest, inference, schema, resolution, batch plan, service), [import page](apps/web/src/features/bootstrap/), [tests](apps/api/tests/test_bootstrap.py), [ADR-0015](docs/decisions/0015-workspace-bootstrap-from-a-file.md) |
| Project kickoff and evaluation | [Kickoff service](apps/api/octopus/modules/ai/project_kickoff.py), [model instructions](apps/api/octopus/modules/ai/project_provider.py), [kickoff UI](apps/web/src/features/ai/ProjectKickoff.tsx), [synthetic evaluation cases](fixtures/synthetic/project-kickoff/smoke.json) |
| Review, approval, and compensation | [Change Set service](apps/api/octopus/modules/changesets/service.py), [Change Set UI](apps/web/src/features/changesets/) |
| Time travel | [Replay queries](apps/api/octopus/modules/graph/replay.py), [graph replay UI](apps/web/src/features/graph/GraphReplay.tsx), [Atlas demo](apps/web/src/features/graph/replayDemo.ts) |
| Persistent data and API contracts | [Alembic migrations](apps/api/migrations/versions/), [OpenAPI](apps/api/openapi.json), [generated web types](apps/web/src/api/schema.d.ts) |
| Sample engagement and tests | [DGE fixtures](fixtures/synthetic/dge/), [API tests](apps/api/tests/), [browser tests](apps/web/e2e/) |

## Work on a change with Claude Code

Open the repository root in Claude Code. [CLAUDE.md](CLAUDE.md) provides project instructions and [.claude/agents](.claude/agents/) contains optional project agents. A useful starting prompt is “Read CLAUDE.md and START_HERE.md, inspect the code and tests for my requested change, and explain the current behavior before editing.”

[Product requirements](docs/PRODUCT_SPEC.md) and [ADRs](docs/decisions/) define intent and constraints. The [product roadmap](apps/web/src/features/roadmap/ROADMAP.md) records current priorities, the [implementation roadmap](docs/ROADMAP.md) records milestones, and the [backlog](docs/BACKLOG.md) tracks detailed open work. Use current code and tests to confirm implementation details before extending a feature.

Run focused checks for the feature you change. Run browser tests with the app running and Playwright Chromium installed.

```bash
uv --directory apps/api run pytest -q tests/test_ai_followups.py tests/test_graph_replay.py
pnpm --dir apps/web lint
pnpm --dir apps/web build
pnpm --dir apps/web exec playwright test e2e/ai-followups.spec.ts e2e/graph-replay.spec.ts
```

After changing an API schema, run `make openapi` and `pnpm --dir apps/web gen:api`. The API test fixture uses the dedicated `octopus_test` database. Keep it separate from the local workspace database.
