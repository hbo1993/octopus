# M1.5 Graph canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Finish acceptance criterion G04 ("Pan, zoom, drag, select, focus, fit, expand neighborhood, path view; keyboard-operable; collaborator updates do not move the user's pinned layout") on top of CP3, M1.1 and M1.4. This covers four things:
- the M1.1 follow-ups: the tuned fcose profile in production, the worker-layout decision, the RTL ellipsis fix, canvas testability hooks and the strict `style-src` stylesheet, re-measured on the canvas benchmark;
- path view ("how are A and B connected?") as one reusable, workspace-scoped, depth-capped server read, plus its canvas highlight, side list and URL state;
- the inspector (node and relationship), the legend and the rest of the keyboard model (`⇧E`, `P`, Tab announce);
- the Playwright explore/expand/path/connect journeys by mouse and keyboard, with axe.

**Architecture:** Extend the existing `graph` API module and the `apps/web/src/graph` adapter and `features/graph` page. No new module, service, migration or runtime dependency.
- Path finding is one read function, `queries.find_paths`, behind `GET …/graph/paths`. The M2 `find_paths` AI tool (AI_DESIGN §5) will call the same function.
- The graph view state that an AI "show me X" action could set is the graph route's URL search (`focus`, `depth`, `path`), parsed and built by one module (`features/graph/viewState.ts`). The toolbar, the keyboard and a later AI action all navigate with the same object.
- Drag-to-connect, `C` and the inspector open the same `ConnectDialog`, which sends `graph.create_relationship`. The canvas only offers a hint (`canConnect`); the server decides.
- Layout stays separate from facts: positions remain in browser session storage per (workspace, focus). Nothing about layout is persisted server-side.

**Tech Stack:** Unchanged: Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 async, PostgreSQL 17 RLS; React 19, TanStack Query/Router, Vitest, Playwright, Cytoscape.js + fcose + edgehandles. New dev dependency only: `@axe-core/playwright` (decision 12).

**Spec:**
- `docs/PRODUCT_SPEC.md`: §6.2 "Graph workspace" (start focused, path view, drag to connect with a filtered picker, layout stability), G04, the §4.2 matrix (reads for all members, create relationship for editors).
- `docs/UI_DESIGN.md`: §2.1 (graph URL `path=<idA>,<idB>`), §3b (encodings, behaviour, path view, keyboard model, accessible list, CP3 baseline notes), §3c (inspector), §4.2 (adapter API), §4.3 (state boundaries), §4.9 (CSP), §6.1 (2.5.7 dragging alternative), §6.3 (canvas budgets), §7 (axe).
- `docs/ARCHITECTURE.md` §6 (`graph/paths` resource), §10 (path search ≤ 4 within 500 ms p95).
- `docs/DATA_MODEL.md` §7.1, §7.2 (path search length ≤ 4, bidirectional when hubs), §7.4.
- `docs/AI_DESIGN.md` §5 read tools (`find_paths`: `max_length 1..4`, `max_paths ≤ 5`).
- ADR-0014 "Consequences" (the five Cytoscape follow-ups) and `docs/benchmarks/2026-12-graph-spike.md`.
- `docs/ROADMAP.md`: the M1.5 row; the M1.1 status line (follow-ups); the M1.4 status line (dry-run validate endpoint; list and canvas markers); UI_DESIGN §3c M1.3 note (mini ego graph).
- ADR-0001, ADR-0006.

## Global Constraints

- **Data and access:** synthetic data only, with `@synthetic.test` users. Every read uses `workspace_session` and is scoped to the path workspace. Foreign or missing IDs (`from_id`, `to_id`, relationship, node) return `404 not_found`, identical to a random ID.
- **Roles** govern actions, never visibility: viewers see the graph, paths and the inspector; only editors and admins get Connect, Edit, End and Delete. Forced writes by viewers return 403 (existing policy rows).
- **Error types** come only from ARCHITECTURE §1a (`validation_failed`, `not_found`, `forbidden_action`, `version_conflict`, `confirmation_required`, `unauthenticated`) plus the existing `traversal_timeout` (503). New machine codes ride in `code`.
- **Bounds on every traversal:** depth/length caps, node and edge bounds and the 2 s `statement_timeout` (`TIMEOUT_SQL`) are enforced in the query function, not only by the HTTP layer.
- **Unknown ≠ zero:** a path search that was cut short says so; it never reads as "not connected".
- **Layout is not a fact:** no position, pin or viewport is sent to the server or stored in node data. Own updates (expand, connect, path, end, delete) never move an existing node.
- **Migrations:** none in this plan. Applied migrations 0001–0017 are not edited; if a migration becomes necessary it is 0018.
- **Audit:** no new command. Reused commands keep their audit (keys only).
- **Dependencies:** no new runtime dependency and no new infrastructure.
- **Dev-only code** (`window.__octopusCanvas`) never ships in the app build (guarded by `pnpm --dir apps/web test:build`).

## What already exists (CP3, M1.1, M1.3, M1.4) — not rebuilt

- **Adapter (`apps/web/src/graph`):** `GraphCanvas` (one focusable `role="application"` widget, the library-agnostic keyboard model in `keyboard.ts` and `geometry.ts`), `CytoscapeCanvas` (element diff and patch in place, layout only on a `runToken` change, incremental placement that never moves existing nodes, drag-to-pin, edgehandles drag-to-connect with invalid targets dimmed through `canConnect`, lasso, overlays with highlight, path and 25% dim, collapsed association edges, LOD, theme restyle without re-layout), `layoutProfiles.ts` (production and the M1.1 "fast" fcose settings, `seedMathRandom`), session positions (`positions.ts`), seeded layout (`seed.ts`), same-origin icon files (`iconSet.ts`, `public/graph-icons`), `preload.ts`.
- **Page (`apps/web/src/features/graph`):** `GraphPage` with the focus picker and recents, depth 1|2 in the URL, expand (`E`, toolbar, inspector) with merged neighbourhoods and the cross-part edge set, focus (`F`), fit (`0`), zoom (`+`/`-`), Re-layout, "Collapse associations", Connect (`C`) and the "Drag to connect" toolbar mode opening `ConnectDialog` (filtered by `relationshipChoices`), optimistic edges, the truncation notice, the error states, a node-summary `GraphInspector`, a type legend, `AccessibleList` (`⌥L`) and the live region.
- **API (`apps/api/octopus/modules/graph/queries.py`):** `get_neighbourhood` (depth ≤ 2, hub guard `HUB_LIMIT` 200, `TOTAL_NODES_BOUND` 2000, `MAX_NODES` 300, `MAX_EDGES` 5000, timeout to 503), `get_graph_edges`, `association_collapse`, `_SHOWN` (active and not ended), `get_relationship`.
- **Relationships (`features/relationships`):** `ConnectDialog` (sends `graph.create_relationship`, shows rule violations with links), `EditRelationshipDialog`, `EndRelationshipDialog`, `DeleteRelationshipDialog`, `ValidityText`, `TypeChip`; their mutations already invalidate `graphKeys.all`.
- **Bench (`apps/web/bench`, `src/bench`):** the M1.1 Playwright benchmark (`bench:run`, fps from traces, layout times, displacement, memory, CSP inline/strict runs) and `productionBuild.test.ts`.
- **E2E:** `cp3.spec.ts` covers graph open, expand (positions unchanged), keyboard `C` connect, the viewer state and foreign URLs.
- **Missing (this plan):** the five M1.1 follow-ups, path view (server and UI), the relationship inspector and the node inspector's properties, `⇧E` / `P` / Tab announce, legend entries for relationship types and associations, mouse drag-to-connect and keyboard e2e, axe, and the M1.5 benchmark re-run.

## Decisions taken in this plan (provisional; the product owner may challenge)

1. **Worker layout: no worker; fcose stays on the main thread.** The ADR-0014 numbers support the simplest option for the views the app can show:
   - The app never lays out more than 300 nodes: `NODE_LIMIT` caps each neighbourhood and `mergeView` caps the merged view at 300.
   - At that size (dataset S, 300 nodes / 700 edges) the tuned profile measured 241 ms at 1×, within the 0.5 s budget. The 1.2–1.8 s freezes were measured at M (1,000 nodes), which the app cannot reach.
   - fcose runs only on first open without stored positions and on an explicit Re-layout. Expand, connect, path and (later) live updates use incremental placement, which never calls fcose.
   - A worker would add node sizing without the stylesheet, a worker file under the CSP and a second code path, for no measured gain at ≤ 300 nodes. At 4× throttle S takes about 0.93 s; this is accepted for an explicit, infrequent action.
   - **Revisit trigger (deferred, M1.12 performance validation):** the M1.5 benchmark (Task 1) or the M1.12 reference-laptop run shows S layout above 500 ms at 1×, or the visible cap rises above 300.
2. **Tuned fcose is the production profile.**
   - `fcoseProfile(nodeCount)` returns the M1.1 "fast" settings (spectral start, `initialEnergyOnIncremental: 0.05`, label-aware up to `FAST_LABEL_AWARE_MAX` = 500 nodes). At the app's 300-node cap this keeps label-aware sizing, so the ADR's quality cost does not apply.
   - Every Cytoscape organic run seeds `Math.random` for the synchronous compute and restores it in `finally`, animated or not. The existing guard test is extended to the animated path.
   - `GraphLayout.profile` stays only as a bench knob for the React Flow prototype (Cytoscape ignores it). `GraphCanvasHandle.layoutCompute()` stays as a bench diagnostic. Both doc comments drop "spike: remove or adopt".
3. **RTL ellipsis.** `nodeLabel` truncates the name itself to `MAX_LABEL_GRAPHEMES = 32` graphemes (`Intl.Segmenter`), appends "…" inside the name, and wraps the name in Unicode first-strong isolates (U+2068 … U+2069) whenever it is truncated or preceded by marks. The stylesheet stops using `text-wrap: ellipsis` (see the recorded call below for the `wrap` backstop), so Cytoscape never ellipsises on the wrong side. *Fix round 1 (recorded call): `text-wrap` is `wrap` with `text-overflow-wrap: whitespace` and a 280 px `text-max-width` backstop (`LABEL_MAX_WIDTH_PX`), not `none`. Cytoscape still never ellipsises. Its `ellipsis` and `anywhere` modes split by UTF-16 code unit and would break emoji, so a label wider than the backstop wraps at a space instead. Trailing whitespace is trimmed before the "…".* Full names stay in the accessible list, the inspector and the path panel. **Deferred (M1.6):** turning the "Pending ·" prefix into a tag, because claim marks are not drawn in production until claims exist.
4. **Strict `style-src`.** `apps/web/public/cytoscape-container.css` holds `.__________cytoscape_container { position: relative; }`. `index.html` and `bench.html` link it with `<link id="__________cytoscape_stylesheet" rel="stylesheet" href="/cytoscape-container.css">`, which stops Cytoscape's `<style>` injection. Proven by the bench strict-CSP run (0 violations) and the production-build test. **Deferred (M1.12 hardening):** serving the §4.9 CSP header from the app itself (no component sets it today).
5. **Canvas testability.**
   - `GraphCanvasHandle.snapshot(): CanvasSnapshot` returns rendered state from the library (ids, selection, active, highlighted, dimmed, zoom; *final fix wave:* `connectTarget`, the node a drag to connect would connect to, so the e2e drag waits on a condition instead of a fixed dwell).
   - In dev builds only (`import.meta.env.DEV`), `GraphCanvas` registers `window.__octopusCanvas` with `snapshot()`, `screenPositionOf(id)` (viewport coordinates) and `nodePositions()`, and removes it on unmount. Playwright runs against the dev server, so e2e can drag between nodes and assert highlights.
   - The accessible list and the live region remain the DOM source of truth for assertions where possible.
   - *Recorded call (fix round 1):* `GraphCanvasHandle.snapshot?()` stays **optional**. Library implementations may omit it: the React Flow prototype and the GraphPage/BenchPage test fakes have none. `GraphCanvas`'s own handle always provides it, with an empty-snapshot fallback, so callers use `snapshot?.()`.
   - **Deferred (M1.12 hardening):** two mounted `GraphCanvas` instances share the single `window.__octopusCanvas` slot. The last one mounted wins, and unmounting it leaves no hook, even if the other instance is still mounted. The app shows only one canvas today.
6. **Path query (server).** `queries.find_paths(ctx, from_id, to_id, *, max_length=4, limit=3, type_keys=None) -> GraphPaths`:
   - **Graph walked:** relationships in `_SHOWN` (active, not ended) between active nodes, followed in either direction; optional relationship-type filter by key. Length counts relationships. An association node is an ordinary hop (person → assignment → project is length 2). Parallel relationships give distinct paths.
   - **Bounds:** `max_length` 1–4 (`MAX_PATH_LENGTH`), `limit` 1–5 (`MAX_PATHS`, default 3), the 2 s timeout (503 `traversal_timeout`).
   - **Algorithm:** bidirectional breadth-first search, one indexed query per level from the smaller frontier, until the two depths sum to `max_length`. Each level is bounded by `TOTAL_NODES_BOUND`. A frontier node other than the endpoints with degree above `HUB_LIMIT` is reached but not expanded (as in the neighbourhood): the searches may meet at a hub, never walk through one. *Final fix wave:* a side whose frontier holds only hubs is marked exhausted and the other side keeps expanding while the depths sum to at most `max_length` (A–H–Y–B is found by meeting at H, `truncated` true; A–H1–H2–B returns [] with `truncated` true). Then simple paths are enumerated in memory over the collected adjacency, shortest first. Ties are broken by the node ID sequence, then the relationship ID sequence (as strings). Enumeration stops after `limit` paths or `PATH_CANDIDATE_BOUND = 1000` partial paths; a length cut short by the bound is dropped, so only finished lengths are returned.
   - **`truncated`:** true when a hub was not expanded or a bound was hit. Then a path within `max_length` may exist that is not listed. An empty, truncated result is "not found within the search limits", never "not connected".
   - **Errors:** missing or foreign endpoint → 404; archived endpoint → 422 `node_archived`; `from_id == to_id` → 422 `same_endpoints` at `["query","to_id"]`; out-of-range length or limit → 422 `out_of_range`; unknown type key → 422 `unknown_relationship_type`.
   - **Response:** the paths, plus `NeighbourhoodNode`s and `NeighbourhoodEdge`s for every element on them, so the canvas can add path elements that are not in view. It is a read: no policy row and no audit. Member read access.
   - **Deferred:** `as_of` on paths (M1.10, with graph as-of); the M2 tool's `steps[{node_id, rel_id, direction}]` shape is mapped from this response in M2; the server-side association projection for AI (M2); the 5k-node p95 measurement (M1.12).
7. **Path view (UI).**
   - `P` or the "Path" toolbar button: with two nodes selected, it searches between them (first selected = A). With one, `PathDialog` asks "Find a connection from <A> to…" with an entity search.
   - The result sets `path=<A>,<B>` in the URL. The path panel lists each path as a sentence read along the path ("Demo FDE A → reports to → Demo PM → leads → Education Ontology", inverse labels when walking against the direction). All paths are highlighted and the rest dims; "Show only this path" highlights one. "Clear path" or `Esc` (with an empty selection) removes it.
   - Path nodes not in view join the view for as long as the path is shown, placed incrementally. They are offered before other parts, so the 300 cap never hides a path node.
   - **Deferred (M1.10, with filters):** the max-length and relationship-type controls. The UI always asks for up to 3 shortest paths of length ≤ 4; the server already takes both parameters for AI.
8. **View state an AI can set.** `features/graph/viewState.ts` owns `GraphSearch { focus?: string; depth?: 1 | 2; path?: string }` with `parseGraphSearch` (used by the route's `validateSearch`; drops malformed values, a path with equal or non-UUID ends) and `pathParam`/`parsePath`. The URL is the canvas's settable state: "show me X" = `{focus: X}`, "how are A and B connected" = `{focus: A, path: "A,B"}`. A later AI action navigates with this object, exactly like the toolbar. Selection and expansions stay session-local. **Deferred (M1.10 perspectives):** `sel`, `asOf`, `f` and expansions in the URL.
9. **Drag-to-connect stays the CP3 toolbar mode** ("Drag to connect"), with `C` / "Connect…" as the single-pointer alternative (WCAG 2.5.7). Every entry point opens `ConnectDialog` → `POST …/relationships` → `graph.create_relationship`. A test pins that the drag and `C` send the same request body. **Deferred:**
   - per-node connect handles (M1.12 accessibility/UX pass);
   - the `relationships:validate` dry run carried from M1.4 (M1.8): UI_DESIGN §3b checks cardinality and duplicates on submit, which already exists, and the Change Set engine is the first real consumer of a dry run.
10. **Inspector.**
    - **Node inspector** (`GraphInspector`): adds the entity's properties read-only (`useNode` + `PropertyValueView`, Unknown/Empty/None distinct), the Internal Only tag, and "Incomplete — missing: <roles>" from `missing_participants`.
    - **Relationship inspector** (`RelationshipInspector`, new): opens on clicking an edge or on "Relationship details" in the accessible list. It shows the sentence (source → label → target), `ValidityText` with "Ended", the context, and the "Possible duplicate" tag. Editors get Edit, End and Delete through the existing M1.4 dialogs; after End or Delete the edge leaves the graph (the existing `graphKeys.all` invalidation) and no node moves.
    - **Deferred:** inline editing, claims, evidence and history (M1.6/M1.11); the bulk panel for multi-select (M1.7/M1.10); markers for possible duplicates and incomplete associations on the canvas and in lists (M1.10; the inspector shows both in M1.5). *Recorded call (Task 3 fix round 1):* the relationship panel's Internal Only tag is deferred until relationships carry a record distribution (M1.6); `RelationshipOut` has none today. A same-day End (end date today or later, UTC) keeps the relationship on the graph until that day has passed, so the panel stays open and announces "Relationship ends on <date>. It stays on the graph until that day has passed."; a past end closes it. When the page passes `onEnded`/`onDeleted`, the M1.4 dialogs raise no toast: the page live region is the single announcement channel.
11. **Keyboard model completion.**
    - `⇧E` collapses an expansion: it removes the active node from the expanded set. Nodes that only that expansion brought disappear; the others keep their positions. A node without an expansion announces "<name> has no expansion to collapse".
    - `P` opens path view (decision 7).
    - Tab into the canvas announces the active element (new optional callback `on.focusIn`).
    - The legend's key line adds `P` and `⇧E`.
    - **Deferred:** `N` new node (M1.10 quick-add).
12. **Accessibility tooling.** `@axe-core/playwright` is added as a dev dependency. It is a single dev package, and UI_DESIGN §7 already names it. M1.5 scans the graph page (canvas, list, inspector, path panel open) in light and dark themes with zero serious or critical violations. The every-route sweep stays M1.12.
13. **Legend.** Adds the relationship types in view (label plus "→ directed" or "↔ symmetric" in text), "⬡ association drawn as an edge" when something is collapsed, and "Highlighted: path; others dimmed" while a path is shown. **Deferred:** strength and badges (M1.7), claim markers (M1.6).
14. **Canvas benchmark.** Re-run the existing bench on datasets S and M with the production profile. Gates: pan/zoom ≥ 60 fps at S and ≥ 50 fps at M; S layout ≤ 0.5 s at 1×; strict CSP 0 violations. Results go to `docs/benchmarks/2026-12-m1-5-canvas-{S,M}.{md,json}`. A failed gate stops the task and goes to the product owner; gates are not relaxed.
15. **Layout persistence and live updates.** No server-side layout in M1.5; saved perspectives are M1.10. G04's "collaborator updates" clause needs the SSE feed (M1.11, "layout stability under remote changes"). M1.5 proves the same property for the user's own updates (expand, connect, path, end, delete).
16. **Also deferred:** the mini ego graph on the entity page (M1.12, with the Home graph preview); graph as-of and the table view (M1.10); the hierarchical layout and "Pin all" (M1.10, with perspectives); the canvas error boundary's table fallback (M1.10, when the table view exists).

## Review Focus

1. **A path search that was cut short reads as "not connected".** A pair joined only by walking through an unexpanded hub (A–H1–H2–B) must answer `paths: []`, `truncated: true`, and the panel must say "No connection found within the search limits", never "not connected". → Task 2 `test_hub_not_expanded_sets_truncated`, `test_path_through_two_hubs_is_cut_short`, `PathPanel distinguishes not found from cut short`.
2. **Showing a path when the view is already at 300 nodes.** Every path node and edge must still appear and be highlighted. → Task 2 `mergeView offers leading parts first so path nodes survive the cap`.
3. **Ending or deleting a relationship that lies on the shown path.** The path refetches, the ended edge loses its highlight, and no node moves. → Task 3 `ending a relationship on the shown path refetches the path and keeps positions`.
4. **Long right-to-left or mixed-script names.** The ellipsis sits at the logical end inside an isolate, marks stay outside it, and the full name stays in the list and inspector. → Task 1 `truncates long RTL names inside a bidi isolate`.
5. **A shared or hand-edited graph URL with a bad `path`.** Malformed or equal ends are dropped by the parser; a foreign or deleted end shows "Not found" in the path panel while the graph stays usable. → Task 2 `parseGraphSearch drops malformed paths`, `foreign path endpoint shows Not found in the path panel`.

---

### Task 1: Canvas foundation — the M1.1 follow-ups and the benchmark

**Files:**
- Create: `apps/web/public/cytoscape-container.css`, `apps/web/src/graph/GraphCanvas.test.tsx`
- Modify: `apps/web/src/graph/{types.ts,GraphCanvas.tsx}`, `apps/web/src/graph/cytoscape/{CytoscapeCanvas.tsx,layoutProfiles.ts,elements.ts,style.ts}`, `apps/web/index.html`, `apps/web/bench.html`, `apps/web/bench/productionBuild.test.ts`
- Test: `apps/web/src/graph/cytoscape/{CytoscapeCanvas.test.tsx,elements.test.ts,style.test.ts}`, `apps/web/src/graph/GraphCanvas.test.tsx`, `apps/web/bench/productionBuild.test.ts`
- Results: `docs/benchmarks/2026-12-m1-5-canvas-S.{md,json}`, `docs/benchmarks/2026-12-m1-5-canvas-M.{md,json}`

**Interfaces:**
- Produces in `layoutProfiles.ts`: `fcoseProfile(nodeCount: number)`, returning the former "fast" options (decision 2); `seedMathRandom` unchanged.
- Produces in `types.ts`: `interface CanvasSnapshot { nodeIds: string[]; edgeIds: string[]; selection: string[]; activeId: string | null; highlighted: string[]; dimmed: boolean; zoom: number }`; `GraphCanvasHandle.snapshot(): CanvasSnapshot`; `GraphCanvasCallbacks.focusIn?(): void`.
- Produces `window.__octopusCanvas?: { snapshot(): CanvasSnapshot; screenPositionOf(id: string): { x: number; y: number } | null; nodePositions(): Record<string, Point> }`, in dev builds only. `screenPositionOf` adds the canvas container's `getBoundingClientRect()` offset, so it returns viewport coordinates.
- Produces in `elements.ts`: `MAX_LABEL_GRAPHEMES = 32`, and `nodeLabel(n)` per decision 3.

- [x] **Step 1: Write the failing unit tests.**
  - `elements.test.ts`:
    - `truncates long RTL names inside a bidi isolate`. A 40-grapheme Arabic name gives a label that starts with `"⁨"`, ends with `"…⁩"`, and has 32 name graphemes before the "…".
    - With badges and the `pending` claim, the marks precede the isolate (`label.indexOf("⁨") > label.indexOf("Pending")`).
    - A short Latin name with no marks is returned unchanged.
  - `elements.test.ts`, replacing the "fast profile drops label boxes" case: `fcoseProfile(300).nodeDimensionsIncludeLabels === true`, `fcoseProfile(501)` gives `false`, and both have `randomize: true` and `initialEnergyOnIncremental: 0.05`.
  - `style.test.ts`: `node labels never ellipsise in the library` (`text-wrap` is `"none"`).
  - `CytoscapeCanvas.test.tsx`, replacing the "fast profile" case: `production layout seeds Math.random only during the run, animated or not`. With `animate` true and false, the fake layout's `randomInRun` is reproducible for the same seed, and `Math.random` is the original after `run()`.
  - `CytoscapeCanvas.test.tsx`: `snapshot reports rendered ids, selection, active, highlighted and dimmed`. With `overlays: {paths: [[a, b]], dimOthers: true}`, `highlighted` contains `a`, `b` and the a–b edge, and `dimmed === true`. Ghost elements from edgehandles are excluded.
  - `GraphCanvas.test.tsx`:
    - `registers window.__octopusCanvas in dev and removes it on unmount`;
    - `focusIn fires when the widget itself receives focus` (not when a child does).
  - `productionBuild.test.ts`:
    - add `"__octopusCanvas"` to the forbidden needles;
    - `pre-empts Cytoscape's injected stylesheet`: `dist/index.html` contains `id="__________cytoscape_stylesheet"` and `dist/cytoscape-container.css` exists.
- [x] **Step 2: Run them.** Run `pnpm --dir apps/web test src/graph && pnpm --dir apps/web test:build`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - `fcoseProfile(nodeCount)`. `CytoscapeCanvas` always seeds around `run.run()` and ignores `layout.profile`, keeping its `animate` rule apart from the profile.
  - `snapshot()` reads `cy` (classes `is-selected`, `is-active`, `ov-highlight`, `ov-path`, `ov-dim`; `cy.zoom()`).
  - The dev hook lives in `GraphCanvas` behind `import.meta.env.DEV`.
  - `onFocus` on the widget calls `on.focusIn` when `event.target === event.currentTarget`.
  - `nodeLabel` truncation and isolates; `text-wrap: "none"`.
  - The stylesheet file and the two `<link>` tags (decision 4).
  - Update the `profile` and `layoutCompute` doc comments (decision 2).
- [x] **Step 4: Run** `pnpm --dir apps/web test && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck && pnpm --dir apps/web test:build`. Expected: all pass, including the existing CP3/M1.4 graph tests unchanged.
- [x] **Step 5: Run the canvas benchmark** (headed Chrome, laptop plugged in) from the repo root:
  - `pnpm --dir apps/web bench:run --lib cytoscape --dataset S --repeats 3 --skip-bundle --out "$PWD/docs/benchmarks/2026-12-m1-5-canvas-S"`;
  - the same with `--dataset M` and `--out "$PWD/docs/benchmarks/2026-12-m1-5-canvas-M"`.
  - Expected (decision 14): S pan+zoom ≥ 60 fps, M ≥ 50 fps, S cold layout ≤ 500 ms at 1×, CSP strict "0 violations, renders and lays out".
  - If a gate fails, stop and report it to the product owner with the numbers. Do not change the gates or the worker decision on your own.
- [x] **Step 6: Commit** `feat(graph): tuned fcose in production, RTL-safe labels, strict style-src, canvas snapshot hook, M1.5 benchmark`.

### Task 2: Path view — server query, URL state, highlight and side list

**Files:**
- Create: `apps/api/tests/test_graph_paths.py`, `apps/web/src/features/graph/{viewState.ts,viewState.test.ts,paths.ts,paths.test.ts,PathPanel.tsx,PathDialog.tsx}`
- Modify: `apps/api/octopus/modules/graph/{queries.py,schemas.py,api.py}`, `apps/web/src/app/router.tsx` (graph route search), `apps/web/src/features/graph/{api.ts,keys.ts,view.ts,GraphPage.tsx}`, `apps/web/src/graph/keyboard.ts`
- Test: `apps/api/tests/test_graph_paths.py`, `apps/web/src/features/graph/{viewState.test.ts,paths.test.ts,view.test.ts,GraphPage.test.tsx}`, `apps/web/src/graph/keyboard.test.ts` (create)

**Interfaces:**
- Consumes `CanvasSnapshot` and the overlays from Task 1 (the page passes `overlays.paths`).
- Produces in `graph/schemas.py`:
  - `GraphPath{node_ids: list[UUID], relationship_ids: list[UUID]}`, where `relationship_ids[i]` joins `node_ids[i]` and `node_ids[i+1]`, and `node_ids[0] == from_id`;
  - `GraphPaths{from_id: UUID, to_id: UUID, max_length: int, paths: list[GraphPath], nodes: list[NeighbourhoodNode], edges: list[NeighbourhoodEdge], truncated: bool}`.
- Produces in `graph/queries.py`:
  - `MAX_PATH_LENGTH = 4`, `MAX_PATHS = 5`, `DEFAULT_PATHS = 3`, `PATH_CANDIDATE_BOUND = 1000`;
  - `async find_paths(ctx: WorkspaceContext, from_id: UUID, to_id: UUID, *, max_length: int = 4, limit: int = 3, type_keys: list[str] | None = None) -> GraphPaths`;
  - helpers extracted from `get_neighbourhood` and shared by both: `_resolve_type_keys(s, ws, keys) -> list[UUID] | None`, `_node_info(s, ws, ids)`, and `_endpoint_lifecycle(s, ws, id)` (raises `NotFound` or `node_archived`).
  - `NeighbourhoodNode.depth` for path nodes is the smallest index at which the node appears on a returned path; `expandable` comes from `_degrees`, as in the neighbourhood.
- Produces the route `GET …/graph/paths?from_id=&to_id=&max_length=4&limit=3&types=` (member read).
- Produces in web:
  - `viewState.ts`: `GraphSearch`, `parseGraphSearch(search: Record<string, unknown>): GraphSearch`, `pathParam(a: string, b: string): string`, `parsePath(value?: string): [string, string] | undefined`. The router's `GraphSearch` interface is replaced by this one.
  - `api.ts`: `type GraphPaths = components["schemas"]["GraphPaths"]`, `usePaths(workspaceId: string, path: [string, string] | undefined)`, and `graphKeys.paths(workspaceId, from, to)` (under `graphKeys.all`).
  - `paths.ts`: `pathSentence(p: GraphPath, nodes: Map<string, {display_name: string}>, edges: Map<string, NeighbourhoodEdge>): string` and `pathElementIds(p: GraphPath): string[]` (node, edge, node, …).
  - `view.ts`: `mergeView` offers parts in the order given, and the page passes the path part first (decision 7).
  - `keyboard.ts`: `KeyCommand` gains `"path"` (`p`) and `"collapse"` (`⇧E`; used by Task 3).
  - `PathPanel({paths, view, only, onOnly, onClear, error})` and `PathDialog({workspaceId, from, onPick, onClose})`.

- [x] **Step 1: Write the failing API tests** in `test_graph_paths.py` (synthetic "Demo …" names, the `test_neighbourhood.py` `Env` pattern):
  - `test_shortest_paths_first_and_ordered`: with A–B–C–D and A–X–D, the first path is `[A,X,D]`, then `[A,B,C,D]`; `relationship_ids` align with the node pairs; `nodes` and `edges` cover every element on the paths.
  - `test_direction_ignored`: A ← B (B is the source) is found from A, and the edge carries `label` and `inverse_label`.
  - `test_parallel_relationships_are_distinct_paths`: two relationship types between A and B give two length-1 paths, ordered by relationship ID.
  - `test_max_length_and_limit`:
    - a length-5 chain with `max_length=4` gives `paths == []` and `truncated == false`;
    - `limit=1` returns one path;
    - `max_length` 0 or 5, and `limit` 0 or 6, give 422 `out_of_range` at the query loc.
  - `test_ended_and_archived_not_traversed`: an ended relationship and an archived intermediate node break the only path, so `paths == []`.
  - `test_hub_not_expanded_sets_truncated`: hub H has 201 relationships. A–H–B (meeting at the hub) is found, `truncated == true`. *Final fix wave:* A–H–Y–B is now found too (`test_hub_side_exhausted_other_side_continues`); A–H1–H2–B gives `paths == []` and `truncated == true` (`test_path_through_two_hubs_is_cut_short`).
  - `test_type_filter`: the filter restricts the walk; an unknown key gives 422 `unknown_relationship_type`.
  - `test_endpoint_rules`: `from_id == to_id` gives 422 `same_endpoints` at `["query","to_id"]`; an archived endpoint gives 422 `node_archived`.
  - `test_foreign_and_missing_ids_404_identical`: a foreign workspace's node and a random UUID give byte-identical 404 bodies, for either end.
  - `test_cross_workspace_never_traversed` (mirroring `test_neighbourhood.py`).
  - `test_viewer_can_find_paths` (200).
  - `test_paths_timeout_is_503_without_detail` (mirroring the neighbourhood case).
  - `test_association_counts_as_hop`: person–assignment–project gives a length-2 path, and the assignment node in `nodes` has `collapse` set.
- [x] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_graph_paths.py tests/test_neighbourhood.py -q`. Expected: FAIL (paths); neighbourhood stays green.
- [x] **Step 3: Implement** `find_paths` per decision 6, with `_ADJ_OF`: the `_EDGES_OF` union extended with `r.id AS rel` and the other endpoint's active-node join. Validate bounds first, then the endpoints, under `TIMEOUT_SQL`, mapping sqlstate `57014` to `TraversalTimeout`. Refactor `get_neighbourhood` onto the shared helpers with no behaviour change (its tests stay green unchanged). Add the route with `from_id`/`to_id` as `UUID` query parameters and `types` parsed like the neighbourhood.
- [x] **Step 4: Run** `uv --directory apps/api run pytest -q && make lint typecheck && make openapi && pnpm --dir apps/web gen:api`. Expected: all pass.
- [x] **Step 5: Write the failing web tests:**
  - `viewState.test.ts`, `parseGraphSearch drops malformed paths`:
    - `path` with one ID, equal IDs, a non-UUID or three IDs is dropped;
    - `focus` and `depth` keep their CP3 rules;
    - `parsePath(pathParam(a, b))` round-trips to `[a, b]`.
  - `paths.test.ts`: `pathSentence reads along the path`. Walking with the direction it reads "Demo FDE A → reports to → Demo PM → leads → Education Ontology"; walking against it uses the inverse label ("Education Ontology → is led by → Demo PM"); a symmetric type uses its single label. `pathElementIds` interleaves nodes and edges.
  - `keyboard.test.ts`: `p` maps to command `path`, `⇧E` to `collapse`; plain `e` is still `expand`.
  - `view.test.ts`: `mergeView offers leading parts first so path nodes survive the cap`. With cap 3, a path part `[P1, P2]` first and a neighbourhood of 5, both path nodes are in the view and `capped === true`.
  - `GraphPage.test.tsx`:
    - `P with two selected nodes shows paths, highlights them and writes path to the URL`: the request is `GET …/graph/paths?from_id=A&to_id=B&max_length=4&limit=3`; the canvas receives `overlays.paths` equal to `pathElementIds` per path, with `dimOthers: true`; the panel "Paths from A to B" lists the sentences; the URL has `path=A,B`.
    - `P with one node opens the path dialog`: the dialog title is "Find a connection from Demo PM to…"; picking an entity sets the path.
    - `Show only this path highlights one path`.
    - `PathPanel distinguishes not found from cut short`: empty and not truncated reads "No connection found within 4 steps."; empty and truncated reads "No connection found within the search limits. The search hit its limits, so a connection may still exist." (*final fix wave:* generic reason, no blame on well-connected entities; the announcement for a truncated result with paths adds "The search hit its limits, so other connections may exist.")
    - `path nodes outside the view are added without moving existing nodes`: the existing positions are equal before and after, and the new nodes are placed (`positionsChanged` only for them).
    - `Esc clears the path and removes nodes only the path brought`: the URL loses `path`, and positions are kept.
    - `foreign path endpoint shows Not found in the path panel`: the 404 body gives "One of these entities doesn't exist, or it isn't available to you."; the canvas and list still render.
    - `viewer can use path view` (no edit role needed).
    - The live region announces "3 paths between A and B. The shortest has 2 steps." or the empty copy.
- [x] **Step 6: Implement** `viewState.ts` (and wire it into `router.tsx`), `usePaths`, `paths.ts`, `PathPanel` (a `role="region"` with `aria-label="Paths"`, keyboard-operable buttons), `PathDialog` (Radix dialog, entity search with `useNodes`, the same debounce as `ConnectDialog`), the "Path" toolbar button (`aria-keyshortcuts="P"`) and `onKeyCommand("path")` in `GraphPage`. Path nodes and edges join the view as the first part while `path` is set; their positions are incremental.
- [x] **Step 7: Run** `pnpm --dir apps/web test src/features/graph src/graph && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 8: Commit** `feat(graph): path view with a bounded server path query and URL state (G04)`.

### Task 3: Inspector, legend and keyboard completion

**Files:**
- Create: `apps/web/src/features/graph/RelationshipInspector.tsx`
- Modify: `apps/web/src/features/graph/{GraphInspector.tsx,GraphPage.tsx,AccessibleList.tsx}`, `apps/web/src/features/relationships/api.ts` (`useRelationship`)
- Test: `apps/web/src/features/graph/GraphPage.test.tsx`

**Interfaces:**
- Consumes `KeyCommand` `"collapse"` (Task 2), `on.focusIn` (Task 1), and `usePaths`/`graphKeys.paths` (Task 2; invalidated through `graphKeys.all`).
- Consumes the existing `EditRelationshipDialog`, `EndRelationshipDialog`, `DeleteRelationshipDialog`, `ValidityText`, `PropertyValueView`, `InternalOnlyTag`, `useNode`.
- Produces `useRelationship(workspaceId: string, relationshipId: string, options?: { enabled?: boolean })` (`GET …/relationships/{id}`, key under `relationshipKeys.all`).
- Produces `RelationshipInspector({workspaceId, relationshipId, canEdit, onClose, onSelectNode})`.
- Produces `AccessibleList` prop `onOpenRelationship(id: string)`.
- The page's inspector state becomes `{kind: "node" | "relationship", id: string} | null`.

- [x] **Step 1: Write the failing tests** in `GraphPage.test.tsx`:
  - `clicking an edge opens the relationship inspector`. The canvas `select([edgeId])` opens a panel titled with the sentence ("Demo PM leads Education Ontology"), showing "Mar 2026 → open", "in Education Ontology" and, when `possible_duplicate_ids` is non-empty, the "Possible duplicate" tag.
  - `accessible list offers relationship details`: the button "Relationship details: Demo PM leads Education Ontology" opens the same panel.
  - `editor ends a relationship from the inspector`:
    - "End relationship" opens the M1.4 dialog, and the request is `POST …/relationships/{id}/end` with `If-Match`;
    - after success the graph queries refetch, the edge is gone, the inspector closes with the live text "Relationship ended. The graph shows current relationships only.", and every node position is unchanged.
  - `ending a relationship on the shown path refetches the path and keeps positions` (Review Focus 3): with `path` set, the paths request is repeated after the end, and positions are equal before and after.
  - `delete from the inspector needs confirmation` (the M1.4 dialog title "Delete relationship (entered in error)").
  - `viewer sees a read-only relationship inspector`: no Edit, End or Delete buttons.
  - `node inspector shows properties, Internal only and Incomplete`. The `GET …/nodes/{id}` response renders property labels with Unknown/Empty/None distinct, the `⊘ Internal only` tag for `distribution: "internal_only"`, and "Incomplete — missing: Assignee" for `missing_participants: ["assignee"]`.
  - `⇧E collapses an expansion`. After `E` on Demo PM, `⇧E` removes the nodes only that expansion brought; the remaining positions are equal; the live text reads "Collapsed Demo PM. 4 entities in view." `⇧E` on a node without an expansion announces "Demo PM has no expansion to collapse".
  - `Tab into the canvas announces the active entity`: `focusIn` sets the live text to `describeNode` of the active node.
  - `drag-to-connect and C send the same create request`: `connectRequest(PM, PROJECT)` and `C` with the same two nodes selected both post an identical JSON body to `POST …/relationships`.
  - `legend lists relationship types in view and the association entry`: "leads → directed", "collaborates with ↔ symmetric", "⬡ association drawn as an edge" (only when something is collapsed), "Highlighted: path; others dimmed" (only with a path); the key line includes "P path" and "⇧E collapse".
- [x] **Step 2: Run them.** Run `pnpm --dir apps/web test src/features/graph`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - `useRelationship`, then `RelationshipInspector`, reusing the M1.4 dialogs and `relationshipErrorCopy`. Focus moves to its heading on open, as `GraphInspector` does. A `not_found` response shows "This relationship no longer exists." with Close.
  - The `GraphInspector` properties block and tags.
  - The edge-selection branch in `select()`.
  - `"collapse"` in `onKeyCommand`; `focusIn` → `setMessage(describeNode(...))`.
  - The legend entries.
  - All controls keyboard operable, with loading, error and permission-denied states.
- [x] **Step 4: Run** `pnpm --dir apps/web test && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 5: Commit** `feat(graph): relationship and node inspector, legend, collapse and focus announce`.

### Task 4: M1.5 e2e with axe, and docs

**Files:**
- Create: `apps/web/e2e/m1-5.spec.ts`
- Modify: `apps/web/package.json` and `apps/web/pnpm-lock.yaml` (dev dependency `@axe-core/playwright`), `docs/UI_DESIGN.md`, `docs/DATA_MODEL.md`, `docs/decisions/0014-graph-library-spike-result.md` (M1.5 disposition note), `docs/ROADMAP.md`, `README.md`, this plan (tick the checkboxes)

**Interfaces:**
- Consumes `window.__octopusCanvas` (Task 1), the routes and UI from Tasks 2–3, and the `m1-4.spec.ts` helpers (copied locally, as the existing specs do).

- [x] **Step 1: Add the dev dependency.** Run `pnpm --dir apps/web add -D @axe-core/playwright`. Expected: the lockfile changes, with no runtime dependency added.
- [x] **Step 2: Write `m1-5.spec.ts`** (synthetic users `admin15`, `editor15`, `viewer15`). Setup: the admin creates Person and Project types, LEADS (person → project), REPORTS_TO (person → person) and COLLABORATES_WITH (symmetric). The editor creates Demo FDE A, Demo PM, Demo Director and Education Ontology, with FDE reports to PM and PM leads Education Ontology.
  - **Explore and expand (mouse):** open Demo FDE A from the entity page's "Open in graph". Switch to depth 2, then back. Expand Demo PM with the toolbar. Education Ontology appears in the accessible list, and the stored positions of the existing nodes are unchanged.
  - **Keyboard:** Tab into the canvas; the live region names the active entity. Arrows move, `]` announces "reports to Demo PM, 1 of 1", Enter opens the inspector, `E` expands, `⇧E` collapses, `F` refocuses, `0` fits, and `⌥L` toggles the list.
  - **Path:** select Demo FDE A in the list, focus the canvas and press `P`; in "Find a connection from Demo FDE A to…" search and pick Education Ontology with the keyboard. (The two-selected entry point is covered by the T2 vitest, because spatial arrow order is not deterministic in a browser.)
    - The panel reads "Demo FDE A → reports to → Demo PM → leads → Education Ontology".
    - `window.__octopusCanvas.snapshot().highlighted` contains both relationship IDs, and `dimmed` is true.
    - The URL has `path=`; a reload restores the panel; `Esc` clears it.
  - **Connect by mouse:**
    - turn on "Drag to connect" and drag with `page.mouse` from Demo PM to Demo Director, using `screenPositionOf`;
    - the picker lists only allowed sentences (REPORTS_TO and COLLABORATES_WITH, not LEADS);
    - choose "Demo PM reports to Demo Director"; the edge appears in the list;
    - `nodePositions()` of the pre-existing nodes is unchanged.
  - **Connect by keyboard:** select Demo Director in the list, focus the canvas, press `C`, search Demo FDE A, pick "Demo Director collaborates with Demo FDE A" with the keyboard only, and submit; the relationship appears in the list.
  - **Relationship inspector:** click "Relationship details" for a relationship in the list, then End it with today's date. The relationship leaves the canvas and the list, and the positions are unchanged.
  - **Viewer:** the graph, path view and inspector work; there is no Connect, drag mode, Edit, End or Delete; a forced `POST …/relationships` returns 403.
  - **Isolation:** `GET …/graph/paths` with a foreign `to_id` returns 404, identical to a random UUID. The graph URL with a foreign `path` shows Not found in the panel.
  - **Axe:** with the list, inspector and path panel open, `new AxeBuilder({ page }).analyze()` has no violation with impact `serious` or `critical`, in light theme and again after switching to dark with the shell's theme control.
  - *Recorded calls (Task 4):*
    - Connect by keyboard runs before connect by mouse and before the path: Demo Director has no relationship in the seed, so it can only be on the canvas next to Demo PM once it is connected (keyboard: Director collaborates with FDE A, from a Director-focused graph). This also gives the path view an off-path entity, so `dimmed` is observable.
    - The relationship is ended with yesterday (UTC), not today: a same-day end keeps the edge on the graph until the day has passed (Task 3 fix round).
    - The review carry is covered: after the main path, an Assignment (FDE A – Education Ontology) is created, and the path panel lists the path through it while `snapshot()` shows the collapsed ⬡ edge (the association node's ID) highlighted and no association node drawn.
    - Axe's first run found real violations, fixed rather than excluded: the scrollable legend had no focusable content (now `tabIndex=0`, a tab stop before the canvas), and the workspace switcher and account menu buttons had names that did not contain their visible text (WCAG 2.5.3). No rule is disabled and nothing is excluded.
- [x] **Step 3: Run all checks:**
  - `make test lint typecheck`;
  - `pnpm --dir apps/web test`, `lint`, `typecheck`, `build` and `test:build`;
  - the e2e: `OCTOPUS_CI_E2E=1 ./scripts/ci.sh`, or start the stack and run `pnpm --dir apps/web exec playwright test`.
  - Expected: all pass, including `cp1`–`cp3` and `m1-2` to `m1-4`. Copy updates are allowed; no assertion may be weakened. If a failure has a product cause, fix it in the owning task's files and say so in the commit.
- [x] **Step 4: Update the docs:**
  - `docs/UI_DESIGN.md`:
    - §3b: "M1.5 as built" notes for path view (entry points, panel copy, URL `path`, no length/type controls yet), the keyboard rows `⇧E`, `P` and Tab announce, the legend entries; update the CP3 baseline notes (path, `⇧E` now built; drag mode kept; per-node handles deferred);
    - §3c: the graph inspector as built (node properties, tags, relationship inspector actions);
    - §4.2: `snapshot()`, `on.focusIn`, `profile` bench-only, `layoutCompute()` a bench diagnostic, the dev-only `window.__octopusCanvas`, the RTL label rule;
    - §4.3: graph URL state = `focus`, `depth`, `path` via `viewState.ts`;
    - §4.9: the pre-empted Cytoscape stylesheet;
    - §7: axe added (graph page in M1.5, all routes in M1.12).
  - `docs/DATA_MODEL.md` §7.2: "As built in M1.5" — bidirectional breadth-first search in `find_paths` (no recursive CTE), the bounds, ordering, `truncated` meaning, and association nodes as hops. No schema change.
  - `docs/decisions/0014-graph-library-spike-result.md`: append an "M1.5 disposition" paragraph: tuned profile adopted, worker not adopted (decision 1 with its trigger), RTL fixed, testability hooks added, strict `style-src` pre-empted, the benchmark file names and their gate results.
  - `docs/ROADMAP.md`: add an "M1.5 status (2026-12-xx)" line in the M1.4 style. It lists what is done, the verification run (API, web, e2e `m1-5.spec.ts`, axe, benchmark files), the disposition of each M1.1 follow-up, and "Out of scope and carried":
    - per-node connect handles (M1.12);
    - the dry-run validate endpoint (M1.8);
    - path as-of and the path length/type controls (M1.10);
    - `sel`, `asOf`, filters and expansions in the URL, perspectives and saved layouts (M1.10);
    - canvas and list markers for possible duplicates and incomplete associations (M1.10);
    - `N` new node (M1.10);
    - the table view and the canvas error-boundary fallback (M1.10);
    - hierarchical layout and "Pin all" (M1.10);
    - claim marks and the "Pending" tag (M1.6);
    - strength and badges in the legend (M1.7);
    - collaborator live updates without moving the layout (M1.11);
    - the app-served CSP header, the worker revisit trigger, the 5k-node path p95 and the every-route axe sweep (M1.12);
    - the mini ego graph on the entity page (M1.12);
    - the AI `find_paths` tool shape and association projection (M2).
  - `README.md`: add an "M1.5 (graph canvas)" bullet after M1.4.
  - Tick every checkbox in this plan.
- [x] **Step 5: Commit** `feat: M1.5 graph canvas e2e, axe and docs`.

## Self-review notes

- **G04:**
  - pan, zoom, drag, select, focus, fit and expand already exist (CP3) and are proven again by mouse and keyboard in T4;
  - path view: T2 (server and UI) and T4;
  - keyboard-operable: T2 `P`, T3 `⇧E` and Tab announce, the T4 keyboard journey and the list alternative;
  - layout not moved by updates: the user's own updates in T2, T3 and T4; collaborator updates in M1.11 (decision 15).
- **ROADMAP M1.5 row:**
  - GraphCanvas adapter (T1);
  - ego-network open, expand, focus/fit (existing; T4);
  - path view (T2);
  - drag-to-connect with a filtered picker (existing; T3 parity test; T4 mouse);
  - inspector (T3); legend (T3); keyboard model and list alternative (T2, T3, T4);
  - key tests: Playwright explore/expand/connect by mouse and keyboard (T4), axe (T4), canvas benchmark (T1 Step 5).
- **M1.1 follow-ups:** tuned fcose (T1, decision 2); worker decided no (decision 1); RTL ellipsis (T1, decision 3); testability hooks (T1, decision 5); strict `style-src` (T1, decision 4).
- **Carried items:** the dry-run validate endpoint goes to M1.8 (decision 9). Canvas and list markers go to M1.10, with the inspector showing both in M1.5 (decision 10). The mini ego graph goes to M1.12 (decision 16).
- **AI-readiness:**
  - drag-to-connect uses `graph.create_relationship` through `ConnectDialog`, pinned by the parity test (T3);
  - `find_paths` is one workspace-scoped, length-capped read function (T2);
  - the canvas's settable state is the URL `GraphSearch` (decision 8).
- **Type consistency:** `CanvasSnapshot`, `GraphPath`, `GraphPaths`, `GraphSearch`, `usePaths`, `pathSentence`, `pathElementIds`, `useRelationship` and `RelationshipInspector` are defined once in an Interfaces block (T1–T3) and used under the same names afterwards. `KeyCommand` gains `"path"` and `"collapse"` in T2 only.
- **Out of scope:** decisions 1, 3, 4, 6, 7, 8, 9, 10, 11, 13, 15 and 16, and the Task 4 ROADMAP line.
