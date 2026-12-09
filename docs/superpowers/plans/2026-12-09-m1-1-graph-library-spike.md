# M1.1 Graph Library Spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decide, with measurements, whether Octopus keeps Cytoscape.js or switches to React Flow behind the unchanged `GraphCanvas` adapter, and record the decision as an ADR.

**Architecture:** Seeded synthetic datasets feed a dev-only benchmark page (`/__bench`) that renders the same `GraphCanvasProps` through either library implementation. A Playwright runner drives scripted pan/zoom/drag/expand sequences, records Chrome traces and computes the gate and weighted metrics. A React Flow prototype is built only to spike depth under `src/graph/reactflow/`; nothing outside `src/graph/` and the bench changes.

**Tech Stack:** Existing web stack; existing `cytoscape`, `cytoscape-fcose`, `cytoscape-edgehandles`; spike-only additions `@xyflow/react` and `d3-force` (+ `@types/d3-force`).

**Spec:** `docs/UI_DESIGN.md` §5 (spike: datasets, prototype tasks, measurement table, decision rule), §4.2 (adapter API), §4.9 (CSP), §6.3 (budgets); `docs/decisions/0010-graph-visualization-library.md`; `docs/ROADMAP.md` M1.1 row; CP3 adapter in `apps/web/src/graph/`.

## Global Constraints

- Synthetic data only; datasets generated, seeded and committed to `fixtures/synthetic/graph-bench/`.
- Datasets: DGE-like ontology with 10 node types (2 association) and 12 relationship types. `S`: 300 nodes / 700 edges; `M`: 1,000 nodes / 2,500 edges; `L`: 5,000 nodes / 12,000 edges; plus `hub` (ego network with a 150-neighbour hub), `parallel` (40 parallel edges between two nodes) and `labels` (long labels in 3 scripts: Latin, Arabic, CJK).
- Gates (must pass): pan/zoom ≥ 50 fps at 1k visible elements (M); ≥ 60 fps at 300 (S); works under the §4.9 CSP (no `unsafe-eval`); incremental add displaces existing nodes by 0 px; keyboard navigation and a11y overlay feasible.
- Weights: M fps 20; layout time S/M (≤ 0.5 s / ≤ 2 s, worker allowed) 15; drag-to-connect and inline creation UX 20; node card richness 15; keyboard/a11y 10; bundle added gz (≤ 200 KB lazy chunk) 5; memory at L with render cap 1,500 (≤ 300 MB tab) 5; dev ergonomics 10.
- Decision rule: must pass all gates; if both pass, higher weighted score wins — **no incumbent advantage**.
- fps is computed from Chrome trace frame timings (not Lighthouse); every run is repeated with a 4× CPU throttle; record the machine model, CPU, RAM, OS and Chrome version.
- `/__bench` exists in dev builds only: the production build must contain no bench code or fixtures.
- The `GraphCanvasProps`/`GraphCanvasHandle` contract in `src/graph/types.ts` stays the single interface; both implementations satisfy it; feature code (`src/features/**`) does not change in this spike.
- New dependencies allowed only: `@xyflow/react`, `d3-force`, `@types/d3-force`. Both implementations are lazy chunks.
- No external network requests from the bench (fonts, tiles, CDNs); no data leaves the machine.

## Decisions taken in this plan (provisional)

1. **Subjective criteria** (connect/inline-creation UX 20, node card richness 15, dev ergonomics 10) need a "team review, 5 tasks" that no human team can run inside this session. An independent reviewer agent scores them from the five scripted task recordings, screenshots and code, using a written rubric; scores are marked **provisional** and the ADR stays **Proposed** until the product owner confirms or adjusts them.
2. **Reference machine:** the only machine available is the developer Mac; results are labelled with its specs and the 4× throttle run stands in for a slower corporate laptop.
3. **Adapter contract extensions** needed by the prototype tasks are added to `src/graph/types.ts` as optional props (no feature changes): `CanvasNode.iconKey?`, `CanvasNode.shape?`, `CanvasNode.badges?: string[]`, `CanvasNode.claim?: "pending" | "disputed" | "internal"`, `CanvasNode.association?: {sourceId: string; targetId: string}` (collapsed association), `GraphCanvasProps.overlays?: {highlight?: string[]; dimOthers?: boolean; paths?: string[][]; halos?: string[]}`, `interaction.lasso?: boolean`, `lod?: {labelZoomThreshold: number; maxVisible: number}`.
4. **If React Flow wins,** switching production to it is a separate follow-up plan (styling parity, e2e, removal of Cytoscape); this spike only delivers the prototype, measurements and ADR.

## Review Focus

1. **Measurement validity** — fps must come from frames rendered during the scripted interaction window only (exclude load/layout), on the same viewport (1440×900) and the same element counts for both libraries; a library rendering fewer elements (e.g. via virtualisation/culling) must report visible element counts so the comparison is fair. → Task 5 test `fps computed only inside interaction window`, runner asserts equal visible counts per dataset.
2. **Fake 0 px displacement** — the incremental-add gate must compare model positions of all pre-existing nodes before and after adding 20 nodes, after any animation settles, not just the adapter's input positions. → Task 4 bench hook `displacementAfterAdd(20)` and Task 5 assertion.
3. **CSP** — a library can pass in dev but violate CSP via inline styles/`eval`/`new Function`/blob workers; the CSP check must run against the production-like preview build with the §4.9 header and collect `securitypolicyviolation` events. → Task 5 `csp` scenario.
4. **Bench leaking into production** — dev-only route must be tree-shaken. → Task 2 test that the production build output contains no `__bench` string or fixture files.
5. **Large labels and scripts** — Arabic (RTL) and CJK labels must render legibly and not break layout or keyboard announcements. → Task 4 `labels` dataset screenshots for both libraries, scored in Task 6.

---

### Task 1: Seeded synthetic graph datasets

**Files:**
- Create: `apps/web/bench/generate.ts` (generator + CLI `pnpm --dir apps/web bench:generate`), `apps/web/bench/generate.test.ts`, `fixtures/synthetic/graph-bench/{S,M,L,hub,parallel,labels}.json`, `fixtures/synthetic/graph-bench/README.md`
- Modify: `apps/web/package.json` (script `bench:generate`)

**Interfaces:**
- Produces `BenchDataset = { name: string; seed: number; ontology: { nodeTypes: {key, label, color, shape, iconKey, association: boolean}[]; relationshipTypes: {key, forwardLabel, inverseLabel, symmetric: boolean, sourceTypes: string[] | null, targetTypes: string[] | null}[] }; elements: GraphElements; focusId: string }` (exported type in `apps/web/bench/types.ts`), `generateDataset(name: "S"|"M"|"L"|"hub"|"parallel"|"labels", seed: number): BenchDataset`.
- Uses the existing seeded PRNG in `src/graph/seed.ts` (no `Math.random`). Names are obviously synthetic ("Demo Org 0412", "Demo Person 0007"). Edges respect relationship-type endpoints; symmetric types store `source < target`; association nodes carry `association` with two participants.

- [ ] **Step 1:** Vitest: `same seed produces identical JSON`, `counts per dataset` (S 300/700, M 1000/2500, L 5000/12000, hub has one node with exactly 150 neighbours, parallel has 40 edges between the same pair, labels has ≥ 10 labels in each of Latin/Arabic/CJK and ≥ 1 label ≥ 80 chars), `ontology has 10 node types (2 association) and 12 relationship types`, `edges respect endpoint rules`, `no Math.random used` (spy).
- [ ] **Step 2:** Run → fail. **Step 3:** Implement; generate and commit the six JSON files (seed 20261209). **Step 4:** tests, lint, typecheck pass.
- [ ] **Step 5:** Commit `feat(bench): seeded synthetic graph datasets`.

### Task 2: Dev-only benchmark page and adapter extensions (Cytoscape side)

**Files:**
- Create: `apps/web/src/bench/BenchPage.tsx`, `apps/web/src/bench/benchHooks.ts`, `apps/web/src/bench/styleMap.ts`, `apps/web/src/bench/BenchPage.test.tsx`
- Modify: `apps/web/src/app/router.tsx` (route `/__bench` registered only when `import.meta.env.DEV`, lazy), `apps/web/src/graph/types.ts` (Decision 3 optional props), `apps/web/src/graph/cytoscape/{CytoscapeCanvas.tsx,style.ts}` (render the new optional props: shapes, icons, badges, claim marks, overlays/dim/paths/halos, collapsed association edges with midpoint glyph, lasso, lod)

**Interfaces:**
- `/__bench?lib=cytoscape|reactflow&dataset=S|M|L|hub|parallel|labels&theme=light|dark&cap=1500` renders the dataset through `GraphCanvas` with the chosen implementation (`reactflow` shows "not implemented" until Task 3). Datasets load via dynamic `import()` of the fixture JSON so they stay out of the main chunk.
- `window.__octopusBench` (dev only) = `{ ready: Promise<void>; lib: string; dataset: string; visibleCounts(): {nodes: number; edges: number}; layoutMs(): number; runLayout(): Promise<number>; addNodes(n: number): Promise<{maxDisplacementPx: number}>; setTheme(t: "light"|"dark"): void; highlightPath(ids: string[][]): void; startLiveStream(perSecond: number, seconds: number): Promise<void>; positions(): Record<string, {x: number; y: number}> }`.
- `styleMap.ts`: `toCanvasElements(ds: BenchDataset, cap: number): GraphElements` (applies render cap by BFS from `focusId`).

- [ ] **Step 1:** Vitest: `toCanvasElements caps by BFS from focus`, `bench route absent in production` (a build-output test: run `vite build` in a vitest global setup or a node script test asserting `dist/` contains no "__octopusBench" or "graph-bench" strings), adapter style tests for new props (`badges render`, `claim pending dashed`, `association edge has midpoint glyph`, `dimOthers lowers opacity of non-highlighted`).
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** web test/lint/typecheck/build pass; existing e2e still passes.
- [ ] **Step 5:** Commit `feat(bench): dev-only benchmark page and adapter overlays`.

### Task 3: React Flow prototype implementation

**Files:**
- Create: `apps/web/src/graph/reactflow/{ReactFlowCanvas.tsx, nodes/OntologyNode.tsx, edges/OntologyEdge.tsx, layout.worker.ts, layout.ts, ReactFlowCanvas.test.tsx}`
- Modify: `apps/web/src/graph/GraphCanvas.tsx` (accept an `implementation?: "cytoscape" | "reactflow"` prop defaulting to `"cytoscape"`; feature code keeps the default), `apps/web/package.json` (+ `@xyflow/react`, `d3-force`, `@types/d3-force`), `BenchPage.tsx` (wire `lib=reactflow`)

**Interfaces:**
- `ReactFlowCanvas` implements `GraphCanvasProps` and `GraphCanvasHandle` exactly like `CytoscapeCanvas`: organic layout = d3-force in a Web Worker (seeded initial positions from `seed.ts`, pinned nodes fixed via `fx/fy`), `incremental` via the shared `incremental.ts`; custom node renders icon, shape, colour, label, up to two badge glyphs and claim marks; edges show arrowheads except symmetric; collapsed associations; overlays/dim/paths/halos; lasso; drag-to-connect via node handles honouring `interaction.canConnect`; theme from CSS tokens without re-layout; keyboard via the shared adapter logic (`keyboard.ts`, `geometry.ts`). Imperative handle via React Flow instance (`fitView`, `setCenter`, `flowToScreenPosition`, `getNodes`).
- Use Context7 to confirm current `@xyflow/react` APIs (v12+: `ReactFlow`, `useNodesState`, `Handle`, `NodeProps`, `useReactFlow`, `isValidConnection`, `onlyRenderVisibleElements`) and `d3-force` before coding.

- [ ] **Step 1:** Vitest (React Flow renders DOM in jsdom with ResizeObserver stub): `renders custom node with badges and claim marks`, `symmetric edge has no marker`, `incremental placement does not move existing nodes`, `isValidConnection uses canConnect`, `handle.nodePositions returns model positions`, `worker layout is deterministic for the same seed` (pure `layout.ts` tested without the worker).
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** web checks pass; report both lazy chunk sizes (gz).
- [ ] **Step 5:** Commit `feat(spike): React Flow prototype behind GraphCanvas`.

### Task 4: Prototype task parity on the bench (both libraries)

**Files:**
- Modify: `apps/web/src/bench/{BenchPage.tsx, benchHooks.ts}`; small fixes in either implementation
- Create: `apps/web/src/bench/tasks.md` (the five scripted UX tasks, used by Task 5 recordings and Task 6 scoring)

**Interfaces:**
- Both libraries must support on the bench, via the same controls: theme switch without re-layout; organic layout then `addNodes(20)` with existing nodes fixed (`maxDisplacementPx` measured from library model positions after settle); drag-to-connect with an endpoint-filtered picker (reuse `features/relationships/relationshipChoices.ts` in a bench-local dialog); lasso; collapsed association edges; path highlight with 25% dimming; keyboard spatial navigation + live region; hover card overlay positioned via `screenPositionOf`; `startLiveStream(1, 60)` (adds/updates/removes one element per second in place).
- Five UX tasks (in `tasks.md`): (1) connect two nodes with a valid type by drag; (2) try an invalid target and see it refused; (3) create a node inline and connect it to the selection; (4) find and highlight the path between two named nodes; (5) navigate from the focus to a named neighbour by keyboard only.

- [ ] **Step 1:** Vitest for bench hooks: `addNodes reports 0 displacement for fixed nodes` (mocked canvas), `live stream applies updates in place without runLayout`.
- [ ] **Step 2:** Implement until every capability works in both libraries in the real browser (manual check via a throwaway Playwright script; screenshots for each dataset × library × theme to `.playwright-mcp/spike/`, gitignored).
- [ ] **Step 3:** web checks pass. **Step 4:** Commit `feat(bench): prototype task parity for both libraries`.

### Task 5: Playwright benchmark runner and measurements

**Files:**
- Create: `apps/web/bench/run.ts` (CLI `pnpm --dir apps/web bench:run [--throttle 4] [--lib x] [--dataset y]`), `apps/web/bench/metrics.ts`, `apps/web/bench/metrics.test.ts`, `apps/web/bench/csp-preview.ts` (Vite preview with the §4.9 CSP header), `docs/benchmarks/2026-12-graph-spike.md` (generated results + raw JSON in `docs/benchmarks/2026-12-graph-spike.json`)
- Modify: `apps/web/package.json` (scripts `bench:run`, `bench:csp`)

**Interfaces:**
- `fpsFromTrace(events: TraceEvent[], window: {startUs: number; endUs: number}): {fps: number; p95FrameMs: number; frames: number}` — uses frame timing events inside the interaction window only.
- Scenarios per library × dataset (S, M, L-with-cap-1500, hub, parallel, labels) × throttle (1×, 4×): load → `ready` → record `layoutMs` → start trace → scripted 5 s pan + 5 s zoom (mouse wheel) + 3 s node drag → stop trace → `addNodes(20)` displacement → `visibleCounts()` → JS heap (`performance.memory` via CDP `Runtime.getHeapUsage` and process memory via `Performance.getMetrics`).
- CSP scenario: production-like preview build served with `Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'` first, then again **without** `'unsafe-inline'` in `style-src`; record `securitypolicyviolation` events and whether the canvas renders. (The bench route is dev-only, so the CSP run uses a separate preview entry `bench.html` excluded from the app build.)
- Bundle: added gz per lazy chunk from the Vite build manifest.
- Output: markdown table matching UI_DESIGN §5 criteria rows (gate pass/fail, measured values, both throttles) + machine specs + Chrome version.

- [ ] **Step 1:** Vitest: `fps computed only inside interaction window` (synthetic trace events), `p95 frame time`, `table renders gate failures as FAIL`.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** Run the full benchmark (both throttles, three repeats per scenario, report median); runner asserts equal `visibleCounts` across libraries per dataset (fails the run otherwise).
- [ ] **Step 5:** Commit `feat(bench): Playwright benchmark runner and spike measurements` (includes the generated results files).

### Task 6: Scoring, ADR and cleanup

**Files:**
- Create: `docs/decisions/0014-graph-library-spike-result.md`
- Modify: `docs/decisions/0010-graph-visualization-library.md` (status line points to ADR-0014), `docs/UI_DESIGN.md` §5 (link to results), `docs/ROADMAP.md` (M1.1 status), `README.md` (how to run the bench)

- [ ] **Step 1:** Independent scoring (controller dispatches a reviewer agent, not the implementer) of the subjective criteria per Decision 1 using the rubric in `tasks.md`, the screenshots and both implementations' code; each score 1–5 with a one-line justification.
- [ ] **Step 2:** ADR-0014 (status **Proposed**): context, datasets, machine, gate table, weighted score table (measured criteria scored by the formula: full weight when the budget is met, linear to 0 at 2× the budget), subjective scores marked provisional, decision per the rule, consequences, and — if React Flow wins — the follow-up plan outline (UI_DESIGN §5 "If React Flow wins").
- [ ] **Step 3:** Commit `docs: graph library spike result (ADR-0014, proposed)`.
