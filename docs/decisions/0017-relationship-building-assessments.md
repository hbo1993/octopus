# ADR-0017: Assessments may cover relationship building and shared interests

- **Status:** Accepted (2026-12-15); content limits superseded by ADR-0021 (2026-12-16)
- **Amends:** ADR-0003 (assessment context and allowed content)
- **Related:** PRODUCT_SPEC §5.6, §9, AI_DESIGN §10

## Context
ADR-0003 and spec §5.6 limited assessments to professional, topic-specific judgments tied to a project, topic, decision or relationship. They listed private life and motives as prohibited. Consulting teams and FDEs need subjective, shared knowledge about how best to work with client stakeholders: how to approach them, what builds their trust in the team, and interests they talk about. Examples include power and interest, preferred approach, and a hobby mentioned in a meeting. The old rule kept this knowledge out of Octopus and in private notes, where it is less governed.

## Decision
- Assessments are subjective by design. Allowed content now also covers:
  - power and interest,
  - how best to approach and engage a person,
  - what builds or erodes their trust in the team,
  - their priorities and concerns,
  - personality, working style, and motives or what drives them,
  - interests, hobbies and family or personal details they shared themselves or made public,
  - hearsay, recorded as `unverified` with its source.
- The engagement as a whole is a valid context for these relationship-building assessments. Project, topic, decision and relationship contexts remain available. Assessments are never clinical diagnoses.
- Still prohibited:
  - special-category data (health, political or religious beliefs, union membership, ethnicity, sexual orientation, sex life, genetic or biometric data, criminal records), because GDPR Art. 9 and 10 restrict processing it and it would block real-data approval;
  - vulnerabilities, pressure points and "leverage" framing, because Octopus must not become a tool for pressuring or exposing client staff.
- Unchanged:
  - Every assessment needs evidence or a basis, an author, a date, confidence and an expiry or review date. It can be challenged, corrected or invalidated.
  - Assessments stay disabled by default, and enabling them in a real-data workspace still needs a recorded approval reference.
  - Client-facing handovers and exports exclude assessments.
  - Octopus AI never infers, invents or scores assessments. It may cite active ones and stage only values the user stated, as a Change Set.

## Consequences
- **+** The team can record how to work well with stakeholders in the shared graph, with attribution and expiry, instead of in private notes.
- **−** More personal data about client staff. Before real data, the DPIA, legal basis and transparency notice must cover relationship-building assessments and shared interests, and retention defaults for them should stay short.
- **−** Personal details, personality descriptions and hearsay sit close to private life. Hearsay must stay `unverified` and cite its source. The UI reminder ("write as if the person will read it") and review remain the main safeguards, because the MVP has no automatic content detection.

## Alternatives rejected
- Keep the ADR-0003 limits. This blocks a core consulting need.
- Remove all content limits (requested 2026-12-15, not adopted). Special-category data and leverage framing carry legal and ethical risk, and would block approval for real data.
