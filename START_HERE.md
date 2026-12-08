# Octopus Claude Code starter kit

## Install
Extract the ZIP into a temporary folder. Merge `CLAUDE.md`, `docs/PRODUCT_SPEC.md` and `.claude/agents/` into the actual Octopus repository root. If any file exists, review and merge it rather than overwrite it. Preserve the hidden `.claude` directory. No plugin or permission configuration is changed by this kit.

Start Claude Code from the repository root, preferably in plan mode (`claude --permission-mode plan`). Restart if your version does not discover newly added agents. Ask Claude to list the six Octopus agents; `/agents` and `/memory` behavior depends on installed version.

## First prompt
Read CLAUDE.md and docs/PRODUCT_SPEC.md. Inspect the current repository, installed plugins and available project agents. Do not modify application code yet. Use octopus-graph-architect and octopus-backend to assess the domain model, persistence and authorization design, octopus-frontend for the graph UI, and octopus-ai for the AI tool contracts. Ask octopus-security and octopus-qa to review the resulting plan independently. Do not access real client systems or send client information to external tools. Identify existing features, gaps, unresolved requirements and technical tradeoffs. If there is an existing implementation, propose incremental changes instead of rebuilding it. Return a recommended architecture, ADRs, data model, API and tool contracts, implementation milestones with acceptance criteria, and testing strategy. Clearly separate confirmed requirements from assumptions. Do not start implementation until I approve the plan.

## Later workflow
Ask for one vertical slice at a time, tied to PRD acceptance criteria. Use implementation agents only where helpful; have independent reviewers inspect changes. Run tests and confirm outcomes before moving on.

## Notes
The starter kit is a draft; no repository or existing app was inspected. No model vendor, database or frontend stack has been mandated. Agent definitions use project-scoped Markdown/YAML files; the review agents are restricted to read/search tools. They are not security sandboxes; enforce permission controls and organizational policies separately. Do not use real client data until authorized.
