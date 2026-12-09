# ADR-0010: Graph visualization — chosen by objective spike, behind an adapter

- **Status:** Accepted (product owner, 2026-12-08) — library choice decided by spike M1.1; result in [ADR-0014](0014-graph-library-spike-result.md) (Proposed: Cytoscape.js confirmed, pending product-owner confirmation of the subjective scores)
- **Related:** ARCHITECTURE.md §5.3, UI_DESIGN.md

## Context
The interactive graph is a first-class experience: exploration from a focus, expansion, path highlighting, organic layouts, drag-to-connect, stable layouts under live updates, keyboard access, 100–5,000 nodes per workspace with focused views by default.

## Decision
- Candidate baseline: **Cytoscape.js** (canvas renderer; `fcose`/`cola` layouts; built-in graph algorithms; `edgehandles` for connecting) as the primary canvas.
- Wrapped in a **`GraphCanvas` React adapter** so the library can be replaced; rich content (hover cards, inspector, menus) rendered as React overlays.
- Spike M1.1 (5 days) evaluates Cytoscape.js and **React Flow** objectively on synthetic data (focused views of 50–300 nodes and a 5,000-node / 15,000-relationship graph). **Essential gates:** ≥ 50 fps pan/zoom at 1k visible elements, ≥ 60 fps at 300, layout ≤ 2 s at 1k, keyboard-operable selection and navigation. **Weighted criteria:** rich custom nodes; icons, badges and contextual information; interactive editing; drag-to-connect; nested and collapsible groups; layout quality and stability; weighted relationships; path highlighting; accessibility; performance on focused and larger graphs; visual quality; maintainability. **Decision rule:** choose the highest-scoring library that passes all gates — no incumbent advantage (greenfield, no switching cost).

## Alternatives
- **React Flow (xyflow):** best for rich React node components and editing; DOM-per-node and external layouts (ELK, d3-force) make large organic graphs harder.
- **Sigma.js + graphology:** WebGL, best for very large graphs; weaker editing ergonomics.
- **vis-network / D3 custom:** maintenance or build cost.

## Consequences
+ Proven graph library with algorithms and layouts. − Canvas styling limits rich node cards; mitigated with overlays; reversible via adapter.
