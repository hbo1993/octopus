# ADR-0003: Claim dimensions, governed assessments and temporal validity

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** PRODUCT_SPEC v0.2 §5.3, §5.4, §5.6

## Context
v0.1 asked the AI to distinguish facts, assessments and inference, but the model had nowhere to store the distinction, used inconsistent terms, and lacked time: overwriting a LEADS edge lost "who led X in March?". Stakeholder assessments are a differentiator but also personal data with high risk.

## Decision
**Claim dimensions** — every claim (property value, relationship, badge assignment, assessment) carries five independent dimensions:
- Claim type: `fact` · `observation` · `assessment` · `assumption` · `proposal`
- Origin: `manual` · `import` · `ai_extracted` · `ai_inferred` (inferred only after user acceptance)
- Verification: `unverified` · `verified` · `disputed`
- Lifecycle: `pending` · `active` · `superseded` · `expired` · `invalidated` · `archived`

Claim type `assessment` is valid only on Assessment objects, so assessment governance cannot be bypassed by labelling an ordinary property or edge as an assessment. A node's existence is itself a claim (e.g. a Decision recorded as a `proposal`).

**Time** — business validity (`valid_from/valid_to`, unknown distinct from open-ended) separate from system recording time. MVP supports "as of" on business validity only; full bitemporal queries are deferred. "End" ≠ "delete". Supersede rather than overwrite. Audit events hold IDs and field keys, never values; personal-data deletion removes or redacts values in supersede history and Change Sets, so future bitemporal support must never rely on retaining deleted personal data.

**Assessments** — contextual (project, topic, decision or relationship; amended by ADR-0017 to allow the engagement as context, and by ADR-0021 to replace the content limits with the "useful, not harmful or disrespectful" policy), never clinical diagnoses; require dimension, target, context, value, author, timestamp, evidence or basis, confidence, expiry. Challenge / correct / invalidate supported. Expired ⇒ excluded from AI reasoning. Prohibited content listed in spec. AI never creates, infers or scores assessments. Capability built in MVP, **disabled by default**. Each workspace has an immutable-upward data flag (`synthetic` → `real`, never back); enabling assessments in a `real` workspace requires a recorded privacy, security and client approval reference. Disabling hides existing assessments, which remain under retention.

## Consequences
- **+** AI can be held to explicit, testable rules (e.g. "proposal is never reported as fact").
- **+** History preserved without a bitemporal engine.
- **−** More metadata per claim; UI must default sensibly and hide dimensions until needed.
- **−** Assessments add governance overhead by design.

## Alternatives rejected
- Single "confidence" or "status" field mixing dimensions — ambiguous, untestable.
- Global 0–100 strength — replaced by per-type scales (spec §5.5).
- Full bitemporal model in MVP — complexity without demonstrated need.
