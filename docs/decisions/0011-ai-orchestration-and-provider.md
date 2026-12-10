# ADR-0011: AI orchestration — native tool calling, in-house loop, provider port

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** AI_DESIGN.md, ADR-0004, ADR-0006

## Context
The AI must use the same commands and authorization as the UI, with server-assigned execution categories, taint tracking, grounding verification and classification propagation. These rules are product-specific and must be deterministic and testable.

## Decision
- **Native tool calling** with a small **in-house orchestration loop**; tools generated from command input schemas (strict JSON Schema) plus read-only graph tools.
- **No LangGraph/LangChain**, no hosted agent platform: the loop is short; the policy around it is ours and must run inside our authorization boundary.
- **`LLMProvider` port** with one adapter for the approved channel and a deterministic **fake** for tests and local development.
- **Anthropic Claude is the target model family for Octopus AI** (product-owner confirmation, 2026-12-10). The proposed default for engagement Q&A is a Sonnet-class model. Haiku-class models can handle narrow classification, and Opus-class routing depends on evaluations. Model IDs, effort and prompt caching remain configurable. Use structured outputs and strict tools.
- **Anthropic API is the target channel for the synthetic pilot** (product-owner decision 2026-12-10). The first Q&A slice uses the deterministic local fake. The live adapter uses an externally configured model ID and synthetic-only account. Agree the production channel, model versions and region with Unit8 and the client before real data.
- The pilot resolves intent locally and sends only bounded Standard findings to Anthropic for selection. It renders graph claims and citations from server data. Internal Only inputs use the local fake. Typed write requests and extracted note decisions always create a Change Set for human review.
- **Retrieval** through typed graph and lexical-search tools; **no vector store** in the MVP.

## Alternatives
- **LangGraph:** useful for complex multi-agent state machines; adds abstraction and dependency churn without removing our policy work. Revisit if workflows become long-running and multi-actor.
- **RAG over embeddings:** graph facts are structured and small per workspace; lexical + graph tools are more precise and explainable. Revisit for large evidence/document corpora (pgvector).

## Consequences
+ Full control, testability, provider replaceability. − We maintain the loop (small) and adapters.
