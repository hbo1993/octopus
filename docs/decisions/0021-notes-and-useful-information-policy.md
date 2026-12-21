# ADR-0021: Notes on any node type, and a "useful, not harmful" content policy

- **Status:** Accepted by the product owner (2026-12-16)
- **Supersedes:** the content limits in ADR-0017 (allowed and prohibited assessment content) and the rule that assessments about people are disabled by default for real client data
- **Related:** ADR-0001, ADR-0003, ADR-0004, ADR-0016, ADR-0017, PRODUCT_SPEC §5.6, §9

## Context
Teams keep useful knowledge about people and things that fits no opportunity, milestone or event: how someone prefers to work, what they care about, background from a conversation. The earlier rules listed categories that could never be stored, and kept assessments about people off by default for real client data. The product owner decided that the test for any note or assessment is whether it is useful, and whether it is harmful or disrespectful, rather than a fixed list of categories.

## Decision
- **Allowed:** any information that is useful, including personal information.
- **Not allowed:** information that is harmful or disrespectful.
  - *Harmful:* information that could endanger, discriminate against, or expose a person.
  - *Disrespectful:* information written to demean or humiliate someone.
- Hearsay stays allowed when recorded as unverified with its source.
- The earlier fixed list of prohibited categories and the "disabled by default for real client data" rule for assessments are removed.
- Notes (a per-node-type option, off by default) carry this policy as a one-line reminder on the note form.
- Unchanged: the access model and workspace isolation (ADR-0001), roles governing actions not visibility, server-side authorization, append-only audit with IDs and field keys only, the Change Set engine (ADR-0004), and the AI execution rules (ADR-0016). Client-facing handovers and exports still exclude stakeholder assessments by claim type.

## Consequences
- Users decide what is useful; the reminder and review by colleagues are the controls. Octopus does not claim to detect harmful or disrespectful content.
- Real client data still needs the approvals in CLAUDE.md "Security and privacy" (synthetic data only until approved). Before real data, the DPIA must cover personal information in notes, including any special-category data under GDPR Article 9, which needs its own lawful basis.

## Amendments
- **Amended 2026-12-21:** Notes are on by default for Event types (migration 0048). Notes are attached to records and also carry an important star (migration 0047); they can be edited and rewritten with Octopilot (factual and concise). The "synthetic data only until approved" sentence in Consequences is superseded by [ADR-0023](0023-one-data-mode.md): every workspace is treated the same way, and before production use the organization's approval process applies, including a DPIA that covers personal information in notes.
