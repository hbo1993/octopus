# Graph benchmark datasets (synthetic)

Seeded synthetic graphs for the M1.1 Cytoscape.js vs React Flow spike. All names are obviously fake
("Demo Org 0412"); no real client data. Seed `20261209`.

Regenerate with `pnpm --dir apps/web bench:generate` (generator: `apps/web/bench/generate.ts`).
A test fails if these files drift from the generator.

| File | Nodes | Edges | Purpose |
|---|---|---|---|
| S.json | 300 | 700 | small workspace |
| M.json | 1000 | 2500 | medium workspace |
| L.json | 5000 | 12000 | stress (compact JSON) |
| hub.json | 500 | 1000 | one node with exactly 150 neighbours (`focusId`) |
| parallel.json | 150 | 300 | 40 edges between one pair of people (`focusId` is one end) |
| labels.json | 300 | 600 | 15 accented Latin, 15 Arabic, 15 CJK short labels, plus labels of 80+ characters: 5 Latin, 4 Arabic, 4 CJK |

Shape: `{ name, seed, ontology: { nodeTypes (10, 2 association), relationshipTypes (12) }, elements: { nodes, edges }, focusId }`.
Nodes extend the canvas node with `shape`, `iconKey`, `badges`, `claim` and `association` (two participants).
Symmetric relationship types store `source < target`. Layout is not part of the data.
