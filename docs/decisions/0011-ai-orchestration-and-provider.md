# ADR-0011: AI orchestration — native tool calling, in-house loop, provider port

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** AI_DESIGN.md, ADR-0004, ADR-0006

## Context
The AI must use the same commands and authorization as the UI, with server-assigned execution categories, taint tracking, grounding verification and classification propagation. These rules are product-specific and must be deterministic and testable.

## Decision
- **Native tool calling** with a small **in-house orchestration loop**; tools generated from command input schemas (strict JSON Schema) plus read-only graph tools.
- **No LangGraph/LangChain**, no hosted agent platform: the loop is short; the policy around it is ours and must run inside our authorization boundary.
- **`LLMProvider` port** with one adapter for the approved channel and a deterministic **fake** for tests and local development.
- Initial routing intent (configurable, not final): a Sonnet-class Claude model as default, a Haiku-class model for narrow classification, an Opus-class model per route only if evaluations justify the cost. Structured outputs / strict tools instead of forced tool choice; effort tuned per route; prompt caching with a stable prefix.
- **Channel, region and model versions are deferred** (product-owner decision 2026-12-08) and agreed with Unit8 and the client before real data; no residency is assumed. Provider, model IDs and region are external configuration. Automated tests use a deterministic fake provider; synthetic evaluations may use an approved provider.
- **Retrieval** through typed graph and lexical-search tools; **no vector store** in the MVP.

## Alternatives
- **LangGraph:** useful for complex multi-agent state machines; adds abstraction and dependency churn without removing our policy work. Revisit if workflows become long-running and multi-actor.
- **RAG over embeddings:** graph facts are structured and small per workspace; lexical + graph tools are more precise and explainable. Revisit for large evidence/document corpora (pgvector).

## Consequences
+ Full control, testability, provider replaceability. − We maintain the loop (small) and adapters.
