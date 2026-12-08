# ADR-0008: PostgreSQL as the only datastore (graph, search, jobs)

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** ARCHITECTURE.md §5.2, DATA_MODEL.md, SECURITY.md §3

## Context
Workspaces hold hundreds to ~5,000 nodes with sparse relationships; queries are bounded traversals (depth ≤ 3), short paths (≤ 4), property-value filters, time filters and text search. Change Sets, audit and versioning need strong transactions; isolation needs a robust tenant mechanism.

## Decision
- **PostgreSQL 17 only**: nodes and relationships as tables; **property values stored one row per claim in `property_value`** (carrying the five claim dimensions, evidence links, validity and supersede chain — DATA_MODEL §5.2), with JSONB used only for typed value payloads, definitions and perspective documents; recursive CTEs for traversal; `pg_trgm` + full-text search for names/aliases/matching; **row-level security** by `workspace_id`; composite FKs for same-workspace integrity.
- **Job queue in PostgreSQL** (`FOR UPDATE SKIP LOCKED`) for capture, retention and deletion jobs; the `job` table holds IDs only and is dequeued via a narrow `SECURITY DEFINER` function, each job running under its own workspace RLS context.
- **Deletion ledger** outside the database (WORM object storage) so deletions survive restores (SECURITY.md §8).
- **No vector database and no embeddings in the MVP.** Retrieval is via typed graph tools and lexical search.
- Traversal is hidden behind a `GraphQuery` interface (exit ramp to Apache AGE or a graph store if measurements demand).

## Alternatives
- **Neo4j (alone or hybrid):** better Cypher ergonomics and deep traversals, but dual persistence, a second security model, licensing (enterprise features) and ops; no demonstrated need at this scale.
- **Apache AGE:** keeps Postgres but adds extension maturity/operations risk; revisit only if CTE performance fails targets.
- **pgvector:** add later if semantic search over notes/evidence proves valuable; same database, no new service.
- **Redis/Celery:** another service for a modest job volume.

## Consequences
+ One backup, one security model, transactional consistency. − Path queries need care (caps, indexes); validated by M1 performance tests.
