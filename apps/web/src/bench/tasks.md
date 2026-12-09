# Graph bench — scripted UX tasks and scoring rubric (M1.1 spike)

Used for the Task 5 recordings and the Task 6 team review (UI_DESIGN §5: "Drag-to-connect and inline
creation UX quality (team review, 5 tasks)", "Node card richness", "Keyboard navigation and a11y
overlay feasibility", "Dev ergonomics"). Synthetic data only. Every task runs once per library, in the
same order, with the same URL apart from `lib=`.

## Setup

- Dev stack: `make dev` (web on :5173). The bench is dev-only: `http://localhost:5173/__bench`.
- Base URL per library (`LIB` = `cytoscape` or `reactflow`):
  `/__bench?lib=LIB&dataset=S&cap=80&connect=1&ontology=strict&lod=0&theme=light`
  - `cap=80`: an 80-node focus neighbourhood, so labels are readable at fit.
  - `connect=1`: drag-to-connect mode (dragging from a node draws a connection instead of moving it).
  - `ontology=strict`: relationship types that accept any node type are dropped, so some targets are
    invalid and dim while dragging.
  - `lod=0`: labels never hide by zoom.
- Add `&tuned=1` to use each library's tuned layout settings (the decision uses tuned layout timings;
  the UX tasks do not depend on it).
- Window 1400 × 900, browser zoom 100%. Reset between tasks by reloading the page (layouts are seeded,
  so the same URL gives the same picture).
- Screen-reader check (task 5): VoiceOver (macOS) or NVDA. The live region is the off-screen
  `aria-live="polite"` element (`data-testid="bench-live"`).

Choose the named nodes per run from the picture, since names depend on the cap. Write down the names you
used, so the second library can use the same ones.

## The five tasks

### 1. Connect two nodes with a valid type by drag

1. Pick a source node A. Pick a target B that stays at full opacity while you drag from A.
2. Drag from A onto B and release.
3. In the "Connect" picker, read the sentences. Each one names both nodes and the verb, and inverse
   directions use the inverse label. Choose one and press **Connect**.

Pass: the picker opens on release. It lists only relationship types that fit both node types, in both
directions. After **Connect**, the new edge is drawn without any node moving, and the live region says
"Relationship recorded: …".

### 2. Try an invalid target and see it refused

1. Start dragging from A. While the pointer is down, note which nodes dim (invalid targets) and which
   do not.
2. Release on a dimmed node.

Pass: invalid targets dim as soon as the drag starts, at 35% opacity. Releasing on one creates nothing:
no picker opens and `__octopusBench.connectRequests()` does not change. Keyboard alternative: select
two nodes with ⇧+click and press `C`. If no type connects them, the live region says "No relationship
type connects X and Y".

### 3. Create a node inline and connect it to the selection

1. Click a node S to select it, so the canvas has focus.
2. Press `N`, or use "New node… (N)".
3. Choose a type and type a name.
   - First type the name of an existing node: the "already exists" warning appears with "Create
     anyway".
   - Then change the name to a new one.
4. Keep "Connect to the selection" ticked, choose a relationship sentence, then press **Create**.

Pass: the new node appears next to S, connected to it, and no existing node moves. The new node becomes
the selection, and the live region says "Created …, <type>, <sentence>".

### 4. Find and highlight the path between two named nodes

1. Focus the canvas (click a node), then press `P`, or use "Path… (P)".
2. Type the two names. The fields suggest node names as you type.
3. Press **Highlight path**.

Pass: the path's nodes and edges are emphasised (focus colour, wider). Everything else dims to 25% with
a dotted, non-colour cue. The "Path" panel reads the path as a sentence ("A → works for → B → …"). An
unknown name or a missing path shows an inline message. "Clear overlays" restores the view.

### 5. Navigate from the focus to a named neighbour by keyboard only

The neighbour is named in advance by the facilitator, from the focus node's relationships. Include a
collapsed association (⬡) neighbour in at least one run.

1. Tab into the canvas. Press an arrow key: the first press lands on the focus node.
2. Press `]` and `[` to cycle the focus node's relationships. Each one is announced from the focus
   node's point of view ("works for Demo Org 0297, 2 of 6"). A collapsed association reads "Demo
   Assignment 0110 with Demo Project 0003".
3. When the named neighbour is announced, press `Enter` to follow the relationship.
4. Use the arrow keys to move spatially, and `Esc` to clear.

Pass: the task is finished without the pointer. Every step is announced in the live region. The active
edge is visibly highlighted on the canvas, including a collapsed association edge. `Enter` lands on the
named neighbour, which is announced as "<name>, <type>, N relationships[, claim], selected".

## Scoring rubric (1–5 per criterion, per library)

Score each criterion after all five tasks. Use whole numbers. A score needs every anchor of its level
and of the levels below it. Note the evidence for each score: screenshot, task step or file.

### A. Connect and inline-creation UX (tasks 1–3; §5 weight 20)

| Score | Anchor |
|---|---|
| 1 | Connect fails or needs workarounds. Invalid targets are not refused, or the picker lists types that do not fit both endpoints. |
| 2 | Connect works, but there is no visible feedback during the drag (no preview line, no dimming) or the drop target is hard to hit (needs pixel precision). Inline creation is missing a step (no type, or no connect-to-selection). |
| 3 | All three tasks pass. Dimming is visible and the preview line follows the pointer. There is at least one rough edge: it is hard to start a drag on small nodes, there is no snap to the target, a visible delay or flicker, or the new node lands far from its neighbour. |
| 4 | All three tasks pass smoothly. The target snaps or highlights on hover. The new node lands next to the selection with no movement of others. Keyboard alternatives (`C`, `N`) work. At most one cosmetic issue. |
| 5 | As 4, and the interaction feels native: there are handles or affordances on hover/focus without a mode switch, no cosmetic issues, and the drag works equally well at 50% and 150% zoom. |

### B. Node card richness at 100% zoom (icon, badges, ClaimMarks, RTL/CJK labels; §5 weight 15)

Check at zoom 100% (`__octopusBench.zoom()` ≈ 1; use `dataset=labels` for scripts) and in both themes.

| Score | Anchor |
|---|---|
| 1 | Type is not distinguishable beyond colour. There is no icon, and badges or claim marks are missing or illegible. |
| 2 | Shape and colour are shown. The icon is missing, or blurry, or has insufficient contrast. Badges and claim marks are shown but overlap the label or are cut off. |
| 3 | Icon, shape, colour, up to two badges and the compact ClaimMark (Pending tag, ⚠ disputed, ⊘ Internal only) are all legible at 100%. Long labels ellipsise. RTL (Arabic) and CJK labels render, but direction or truncation is wrong in some cases (for example the ellipsis is on the wrong side, or marks are reordered). |
| 4 | As 3, and RTL and CJK labels read correctly (bidi-isolated, ellipsis at the logical end). Marks stay visible when the name is truncated. Dark theme contrast is ≥ 3:1 for icons and outlines. The hover card shows the full label. |
| 5 | As 4, and the card can carry more context without clutter (for example a second line, multiple icons, or a richer hover card anchored to the node) at no visible performance cost at S. |

### C. Keyboard and a11y (task 5; §5 weight 10, gate "Feasible")

| Score | Anchor |
|---|---|
| 1 | The canvas cannot be operated by keyboard, or focus gets trapped inside library DOM. |
| 2 | Arrow navigation works, but there are no announcements, or the active element is not visible, or the library adds competing focus stops, roles or live regions. |
| 3 | Arrow navigation, `]`/`[` cycling, `Enter` follow and the live region all work. Collapsed associations are not reachable, or are reachable but not visibly highlighted. |
| 4 | As 3, and collapsed associations are reachable and visibly highlighted. There is exactly one application region and no stray tab stops. Announcements read from the active node's point of view. `Esc` leaves the canvas. |
| 5 | As 4, and the active element stays in view (auto-pan) and works with the screen reader in browse and focus modes. The accessible list alternative (`⌥L`) is feasible with the library's data model without duplication. |

### D. Dev ergonomics (style mapping, testability with Playwright; §5 weight 10)

| Score | Anchor |
|---|---|
| 1 | Ontology styling needs library forks or `unsafe-*` CSP. Elements are not addressable in tests. |
| 2 | Styling works through workarounds, such as images built at runtime or global constants mutated per run. Tests need pixel coordinates for everything. |
| 3 | Style mapping is declarative (stylesheet or components) and CSP-safe. Tests drive gestures through `screenPositionOf` and assert through bench hooks, but rendered state (classes, dimming) cannot be asserted without screenshots. |
| 4 | As 3, and rendered state is assertable in the DOM or through a small API (for example `data-*` attributes). Unit tests cover the adapter with fakes or jsdom. Theme switches are pure CSS or one restyle call. |
| 5 | As 4, and there are typed APIs end to end (no hand-written typings for extensions), the library's own test utilities or a documented testing story exist, and the adapter is under ~400 lines per concern. |

## Evidence to collect per run

- Screenshots: `.playwright-mcp/spike/<lib>-connect-dimming.png`, `-connect-picker.png`, `-create-dialog.png`,
  `-path.png`, `-collapsed-association.png`, `-labels-100-{arabic,cjk,long-latin}.png`, `-card.png`, `-M-dark.png`.
- Bench readings: `__octopusBench.connectRequests()`, the live-region text after each step, and `layoutMs()`
  for production and tuned settings.
- Notes: anything that needed a retry, a second attempt or a workaround.
