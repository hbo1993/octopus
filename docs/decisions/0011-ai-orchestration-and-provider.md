# ADR-0011: AI orchestration — native tool calling, in-house loop, provider port

- **Status:** Accepted (product owner, 2026-12-08); the chat orchestration is superseded by [ADR-0016](0016-single-claude-agent.md) (one agent, no opt-ins, no Internal Only filtering in the AI layer).
- **Related:** AI_DESIGN.md, ADR-0004, ADR-0006

## Context
The AI must use the same commands and authorization as the UI, with server-assigned execution categories, taint tracking, grounding verification and classification propagation. These rules are product-specific and must be deterministic and testable.

## Decision
- **Native tool calling** with a small **in-house orchestration loop**; tools generated from command input schemas (strict JSON Schema) plus read-only graph tools.
- **No LangGraph/LangChain**, no hosted agent platform: the loop is short; the policy around it is ours and must run inside our authorization boundary.
- **`LLMProvider` port** with one adapter for the approved channel and a deterministic **fake** for tests and local development.
- **Anthropic Claude is the target model family for Octopus AI** (product-owner confirmation, 2026-12-10). The proposed default for engagement Q&A is a Sonnet-class model. Haiku-class models can handle narrow classification, and Opus-class routing depends on evaluations. Model IDs, effort and prompt caching remain configurable. Use structured outputs and strict tools.
- **Anthropic API is the target channel for the synthetic pilot** (product-owner decision 2026-12-10). The first Q&A slice uses the deterministic local fake. The live adapter uses an externally configured model ID and synthetic-only account. Agree the production channel, model versions and region with Unit8 and the client before real data.
- Opted-in synthetic chat uses Anthropic native read-only tool calling with a short in-house loop. The server validates each tool input, scopes reads to the active workspace, caps traversal/results, and renders cited findings from server data. Only Standard graph findings are returned to Anthropic; Internal Only inputs and aggregates stay local. Typed write requests and extracted note decisions always create a Change Set for human review.
- Conversational Claude use is per-session opt-in and defaults off. With opt-in, user messages and prior Claude graph answers may be sent only when their cited records still exist, are active, and remain Standard at egress time. Unprovenanced chat responses are not reused as context, and graph questions cannot be answered with uncited model text. Ordinary greetings remain on the chat path even when note-extraction opt-in is enabled. Internal Only content, unclassified task/evidence details and aggregates remain local, and note extraction keeps its separate opt-in.
- **Retrieval** through typed graph and lexical-search tools; **no vector store** in the MVP.

## Alternatives
- **LangGraph:** useful for complex multi-agent state machines; adds abstraction and dependency churn without removing our policy work. Revisit if workflows become long-running and multi-actor.
- **RAG over embeddings:** graph facts are structured and small per workspace; lexical + graph tools are more precise and explainable. Revisit for large evidence/document corpora (pgvector).

## Consequences
+ Full control, testability, provider replaceability. − We maintain the loop (small) and adapters.
