# ADR-0014: Graph library spike result — Cytoscape.js confirmed

- **Status:** Accepted (product owner, 2026-12-09). Proposed 2026-12-09; the product owner confirmed the independent reviewer's subjective scores unchanged.
- **Related:** [ADR-0010](0010-graph-visualization-library.md) (decided by this spike), [UI_DESIGN.md §5](../UI_DESIGN.md#5-graph-library-spike-m11) (criteria, weights, decision rule), [ARCHITECTURE.md §10](../ARCHITECTURE.md#10-initial-performance-targets-to-validate-in-m1) (fps targets), [benchmark results](../benchmarks/2026-12-graph-spike.md) ([raw JSON](../benchmarks/2026-12-graph-spike.json)), [spike plan](../superpowers/plans/2026-12-09-m1-1-graph-library-spike.md), UX tasks and rubric in `apps/web/src/bench/tasks.md`

## Context
ADR-0010 named Cytoscape.js as the candidate baseline. It required spike M1.1 to compare it objectively with React Flow, both behind the unchanged `GraphCanvas` adapter. UI_DESIGN §5 fixes the criteria, gates, weights and decision rule: **a library must pass all gates; if both pass, the higher weighted score wins; there is no incumbent advantage.**

Both prototypes implement the same §5 task set behind `GraphCanvas`: ontology style map, theme switch without re-layout, organic layout plus incremental placement, drag-to-connect with a filtered picker, lasso, collapsed associations, path highlight, keyboard navigation with a live region, hover card and a live stream. React Flow uses d3-force in a Web Worker. Cytoscape uses fcose on the main thread.

**Datasets.** The data is synthetic, seeded and committed under `fixtures/synthetic/graph-bench/`. It uses a DGE-like ontology with 10 node types (2 of them associations) and 12 relationship types. The sets are S (300 / 700), M (1,000 / 2,500) and L (5,000 / 12,000, rendered under the 1,500 cap). There are also a 150-neighbour hub, 40 parallel edges and long labels in three scripts.

**Machine and conditions.** Apple M5 (Mac17,2, 10 cores, 32 GB), macOS 27.2.1, built-in 120 Hz display, Google Chrome 159.0.8154.59 driven headed by Playwright 1.65.2. This is a developer laptop, **not the reference corporate laptop** named in §5. The build was production-like, served by Vite preview. Each scenario ran 3 times and the tables use the median. Gates and budgets are decided at 1×; the 4× CPU throttle run is context only. **The 4× throttle does not reach the React Flow layout worker** (M layout compute: 214 → 180 ms), so 4× layout times favour React Flow and are not comparable.

**Session variance.** The figures come from two measurement sessions: a main run, and a control run for culling, label LOD and memory. The same React Flow configuration (default culling, M, 1×) measured 24.0 fps in one session and 30.3 fps in the other, a 26% difference. React Flow L memory measured 610 MB and 622 MB. Treat React Flow session-to-session variance as roughly that large. **The M gate fails robustly:** React Flow measured 31.7 fps against ≥ 50, so it would need +58%. Even the 26% session variance only lifts it to about 40 fps. **The S verdict is within the observed session variance:** React Flow measured 51.4 fps against ≥ 60, so it needs +17%. A different session could plausibly pass S. The decision therefore rests on the M gate alone. Absolute numbers will differ on the reference laptop: a 60 Hz display caps fps at 60, and the CPU is slower.

## Hard gates (1×)

React Flow is shown in its best configuration (`cull=0`, control run). The adapter default (culling on) is worse on every fps figure.

| Gate | Threshold | Cytoscape.js | React Flow (best: `cull=0`) |
|---|---|---|---|
| Pan/zoom fps at 1k visible elements (M) | ≥ 50 fps | **PASS** 119.7 fps (p95 9.3 ms) | **FAIL** 31.7 fps (p95 83.3 ms) |
| Pan/zoom fps at 300 visible elements (S) | ≥ 60 fps | **PASS** 119.7 fps (p95 9.1 ms) | **FAIL** 51.4 fps (p95 48.6 ms) |
| Works under the §4.9 CSP (no `unsafe-eval`) | Yes | PASS (0 violations; without `'unsafe-inline'`, 1 blocked `<style>` but it still renders and lays out) | PASS (0 violations, also without `'unsafe-inline'`) |
| Incremental add: displacement of existing nodes | 0 px | PASS (0.00 px, 6 datasets) | PASS (0.00 px) |
| Keyboard navigation and a11y overlay feasibility | Feasible | PASS: feasible. The library-agnostic keyboard model and live region live in `GraphCanvas`, and the canvas adds no roles | PASS: feasible with a workaround. The library's a11y is suppressed and its hard-coded `role="application"` is overridden after render, which is fragile across upgrades |

**React Flow fails both fps gates, so under the §5 rule it is ineligible whatever its weighted score.** The S failure is within session variance (see Context); the M failure alone is enough to rule React Flow out. Cytoscape.js passes every gate.

**Cytoscape fps and the texture cache.** Cytoscape's 119.7 fps relies on its layered texture cache during motion: the node and edge layers move as bitmaps and are redrawn at full quality when motion stops. That is the library's normal behaviour, but visual quality during motion was not judged here. It is part of the M1.5 human review.

**React Flow label LOD.** With the default label LOD (labels hidden below zoom 0.4), React Flow's labels toggle on and off during the zoom window, restyling each time, because its fit zoom straddles 0.4. The `lod=0` control (labels always on, like-for-like) did not help it: 29.3 fps at M and 49.5 at S.

## Weighted score

**Scoring rulings** (recorded by the controller for this spike):
1. **Measured criteria** get full weight when the budget is met. For lower-is-better criteria, points fall linearly to 0 at 2× the budget: `points = weight × clamp(1 − (value − budget) / budget, 0, 1)`. For fps (higher is better), points are full at or above the budget and fall linearly to 0 at half the budget: `points = weight × clamp((value − budget/2) / (budget/2), 0, 1)`.
2. **Layout** is the mean of the S and M sub-scores, using 1× figures. For every measured criterion, React Flow uses its best configuration (`cull=0`, control run). Cytoscape figures come from the main run, except memory, which comes from the control run (it is the only session that measured both the at-ready and post-interaction footprints for every configuration). Memory uses the post-interaction renderer footprint.
3. **Subjective criteria** score `weight × score / 5`. The scores come from an independent reviewer, not the implementer, using the `tasks.md` rubric, the screenshots and both codebases. The product owner confirmed them unchanged on 2026-12-09.
4. React Flow fails the hard fps gates. Its weighted score is shown for transparency only.

| Criterion | Weight | Budget | Cytoscape.js value | Cy points | React Flow value | RF points |
|---|---|---|---|---|---|---|
| Pan/zoom fps at 1k visible (M) | 20 | ≥ 50 fps | 119.7 fps | 20.00 | 31.7 fps | 5.36 |
| Initial layout time S / M | 15 | ≤ 0.5 s / ≤ 2 s | 241 ms / 1,230 ms (1.00 / 1.00) | 15.00 | 528 ms / 1,018 ms (0.944 / 1.00) | 14.58 |
| Drag-to-connect and inline creation *(confirmed)* | 20 | — | 4 / 5 | 16.00 | 4 / 5 | 16.00 |
| Node card richness *(confirmed)* | 15 | — | 3 / 5 | 9.00 | 3 / 5 | 9.00 |
| Keyboard / a11y *(confirmed)* | 10 | — | 4 / 5 | 8.00 | 4 / 5 | 8.00 |
| Bundle size added (gz) | 5 | ≤ 200 KB | 176.2 KB | 5.00 | 104.8 KB | 5.00 |
| Memory at L (cap 1,500), renderer footprint | 5 | ≤ 300 MB | 156 MB | 5.00 | 554 MB | 0.77 |
| Dev ergonomics *(confirmed)* | 10 | — | 3 / 5 | 6.00 | 4 / 5 | 8.00 |
| **Total** | **100** | | | **84.00** | | **66.71** (ineligible: fails fps gates) |

The measured subtotal is Cytoscape 45.00 and React Flow 25.71 out of 45. The confirmed subjective subtotal is Cytoscape 39.00 and React Flow 41.00 out of 55.

**Sensitivity.** The ranking does not depend on borderline choices:
- Scoring React Flow memory at ready (491 MB) instead of after interaction gives React Flow 67.76.
- Scoring Cytoscape layout with the current production fcose settings (M 3,951 ms, nearly 2× the budget) instead of the tuned profile gives Cytoscape 76.68.
- React Flow with a perfect 5 on every subjective criterion would reach 80.71, still below Cytoscape's 84.00.

## Decision
**Cytoscape.js is confirmed as the graph library behind `GraphCanvas`.** It passes all hard gates and has the highest weighted score (84.00 vs 66.71). React Flow fails the M and S fps gates (31.7 vs ≥ 50; 51.4 vs ≥ 60), so it is ineligible under UI_DESIGN §5 whatever its score. The M failure is robust to session variance; the S failure is not, so the decision rests on M. The "If React Flow wins" follow-up plan in §5 does not apply.

## Consequences

**Cytoscape follow-ups to carry into M1.5 (graph canvas):**
- **Tuned fcose profile.** The layout budget is met only with the tuned profile (`fcoseProfile("fast", n)` in `graph/cytoscape/layoutProfiles.ts`: spectral start, low incremental energy, seeded `Math.random` during `run()`). With the current production settings, M takes about 3.9 s against the 2 s budget. Adopt the tuned profile in production, or plan it as a CP-level follow-up before M1.5 closes. Its quality cost: label-aware node sizing (`nodeDimensionsIncludeLabels`) is dropped above 500 nodes, and node-centre overlaps rise (M about 1,250 vs 996). The temporary `Math.random` swap is module-global, so it needs a guard test.
- **Main-thread layout (worker: candidate, decide in M1.5).** fcose runs on the main thread. During an M layout the UI freezes for about 1.8 s (Task 4 measurement; 1.0–1.2 s layout compute in the Task 5 bench; 3.7–4.0 s with production settings). At 4× CPU throttle, Cytoscape's M layout takes **4.74 s with the tuned profile** and **16.2 s with production settings**. On a slower reference laptop, the 2 s layout budget will therefore likely be missed and the freeze will last longer. This strengthens the case for running fcose headless in a Web Worker. That does not shorten the wall time, but it keeps input responsive. It needs node sizes supplied without the stylesheet.
- **RTL ellipsis bug.** The canvas truncates RTL labels at the logical end but draws the ellipsis on the visual right, with no bidi isolation, and "Pending ·" is prefix text rather than a tag. Fix it, add a regression test, and keep full labels in the hover card and the entity list.
- **Testability limits.** Rendered state (dimming, active edge, path highlight) lives only on the canvas. It cannot be asserted from the DOM, so tests need screenshots, a fake `cy`, hand-written extension typings (`augment.d.ts`, `vendor.d.ts`) and casts. Expose adapter-level state hooks for Playwright, and keep the accessible list and live region as the DOM source of truth.
- **`<style>` injection under strict `style-src`.** On mount, Cytoscape injects `<style id="__________cytoscape_stylesheet">`. Under `style-src 'self'` without `'unsafe-inline'`, it is blocked. Rendering still works because the adapter's container is already positioned. If the §4.9 policy drops `'unsafe-inline'`, pre-empt the injection with a same-origin `<link id="__________cytoscape_stylesheet">`, and add a CSP test.
- **Not verified for either library:** human team review of the five UX tasks (including Cytoscape's visual quality during motion), a screen-reader run, dark-mode contrast at 100% zoom, and connect at 50% and 150% zoom.
- **Not verified for one library:**
  - React Flow's hover connect handle was never browser-tested.
  - Stray Cytoscape tab stops were not checked.
  - React Flow's `cull=0` displacement check covered only 3 datasets (S, M, L), not all 6.
- Close these gaps in M1.5 acceptance.

**M1.5 disposition (2026-12-10; M1.5 plan decisions 1–5).** Every Cytoscape follow-up above is closed:
- Tuned fcose is the production profile (`fcoseProfile(nodeCount)`); every Cytoscape organic run seeds `Math.random` around `run()`, animated or not, with a guard test. Cytoscape ignores `GraphLayout.profile`, which remains a bench knob for the React Flow prototype.
- Worker: none. Pinned nodes stay fixed through a re-layout (`fixedNodeConstraint` with the spectral start, covered by a headless Cytoscape and fcose test). The app lays out at most 300 nodes, and only on first open without stored positions or an explicit Re-layout. Revisit if S layout exceeds 500 ms at 1× or the visible cap rises above 300.
- RTL: `nodeLabel` truncates to 32 graphemes at the logical end inside a first-strong isolate (marks stay outside it, trailing whitespace trimmed). The stylesheet never ellipsises: over a 280 px backstop a label wraps at whitespace.
- Testability: `GraphCanvasHandle.snapshot()` plus a dev-only `window.__octopusCanvas` (absent from the app build, guarded by `test:build`).
- Strict `style-src`: `public/cytoscape-container.css` linked as `<link id="__________cytoscape_stylesheet">` in `index.html` and `bench.html`.
- Re-measured (`docs/benchmarks/2026-12-m1-5-canvas-{S,M}.{md,json}`, medians of 3, headed Chrome, AC power, 120 Hz display): S pan+zoom 119.8 fps (gate ≥ 60), S cold layout 226 ms at 1× (gate ≤ 500 ms; ~0.9 s at 4×), M pan+zoom 119.6 fps (gate ≥ 50), M cold layout 1,216 ms at 1× (~4.8 s at 4×, not reachable in the app), displacement 0.00 px, strict CSP 0 violations, renders and lays out. In these runs `tuned=0` and `tuned=1` measure the same Cytoscape settings, since the profile knob is ignored.
- Gate results: all pass (S fps ≥ 60, M fps ≥ 50, S layout ≤ 0.5 s at 1×, displacement 0 px, strict CSP 0 violations). The worker decision stands on these numbers (decision 1); its revisit trigger is carried to the M1.12 reference-laptop performance validation.
- Acceptance gaps listed above: the M1.5 Playwright e2e (`apps/web/e2e/m1-5.spec.ts`) drives the canvas by keyboard (Tab in and out with no stray Cytoscape tab stop, arrows, `]`, Enter, `E`, `⇧E`, `F`, `0`, `P`, `C`, `⌥L`) and by mouse (drag to connect between two nodes using `screenPositionOf`), asserts path highlight and dimming through `snapshot()`, and runs axe on the graph page in light and dark themes (no serious or critical violations). Still open: the human team review of the five UX tasks, a screen-reader run, dark-mode contrast of canvas-drawn content at 100% zoom (axe cannot see into the canvas) and connect at 50% and 150% zoom (M1.12 accessibility and performance pass).

**React Flow strengths noted by the reviewer** (to inform any revisit):
- DOM testability: `data-*` state on nodes and edges, real renders in jsdom, DevTools-debuggable.
- A DOM `dir` attribute fixes RTL with a small change (`dir="auto"` or `<bdi>` on the name).
- A smaller bundle (104.8 vs 176.2 KB gz).
- Off-main-thread layout in a worker.

**Revisit triggers.** Re-run the spike harness (`pnpm --dir apps/web bench:run`) if any of these occurs:
- React Flow (xyflow) ships a canvas or WebGL renderer, or otherwise reaches ≥ 50 fps at M on the reference laptop.
- The render cap (`lod.maxVisible`, 1,500) or the typical focused-view size changes materially. For example, the product could settle on views of about 150 nodes or fewer, where React Flow already reached about 116 fps on the parallel-edge set.
- Product needs shift towards rich in-node editing, which canvas overlays cannot serve.
- Cytoscape maintenance stalls, or a major release breaks the adapter.

**Also.** The adapter boundary held: the switch would have touched only `src/graph/`. The spike also found an app-build issue unrelated to either library: fonts were inlined as `data:` URIs, which `font-src 'self'` blocks. It is fixed in `apps/web/vite.config.ts`.
