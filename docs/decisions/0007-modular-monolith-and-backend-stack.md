# ADR-0007: Modular monolith, Python/FastAPI backend, REST + OpenAPI

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** ARCHITECTURE.md §2, §4, §5.1, §6

## Context
Small team, incremental milestones, strong typing, a metadata-driven ontology engine and an AI layer. Product requires one mutation path for UI, AI, import and capture (ADR-0004/0006).

## Decision
- One deployable **modular monolith** with an `api` and a `worker` process from the same codebase; module boundaries enforced by import-linter.
- **Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic.**
- A **command layer** is the only write path; REST endpoints, Change Sets and AI tools are built on it.
- **REST/JSON** with OpenAPI 3.1 generated from code; TypeScript client generated for the frontend; RFC 9457 errors; `If-Match` versions; `Idempotency-Key`.
- **SSE** for AI streaming and the workspace change feed (PostgreSQL `LISTEN/NOTIFY`).

## Alternatives
- **Microservices:** operational and consistency cost with no scaling need.
- **TypeScript backend (NestJS/Fastify + tRPC/Zod):** native type sharing; weaker AI/eval tooling; viable if team is TS-first (open decision U1).
- **GraphQL:** flexible reads but complicates authorization reasoning, caching and command semantics; not needed.
- **WebSockets / CRDT collaboration:** unnecessary for record-level editing with optimistic concurrency.

## Consequences
+ Simple operations, one transaction boundary, easy parity. − Python/TS split requires codegen step; mitigated in CI.
