# ADR-0009: Frontend stack — React + TypeScript SPA, shadcn/ui, TanStack

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** ARCHITECTURE.md §7, UI_DESIGN.md

## Decision
- **React 19 + TypeScript (strict) + Vite**, single-page app served as static assets.
- **TanStack Router** (typed routes, workspace in URL), **TanStack Query** (server state keyed by workspace), **Zustand** (canvas/panel UI state).
- **shadcn/ui (Radix primitives) + Tailwind CSS** design system with tokens for light/dark themes; **cmdk** command palette; **react-hook-form + zod** with schema-driven forms compiled from ontology definitions.
- Generated OpenAPI client for typed API access.

## Alternatives
- **Next.js:** SSR/SEO not needed for an authenticated internal app; adds a Node server tier.
- **MUI / Ant Design / Mantine:** faster defaults but heavier, harder to make distinctive; Radix-based components we own give accessibility and a premium, custom look.
- **Redux Toolkit:** more ceremony than needed alongside TanStack Query.

## Consequences
+ Accessible primitives, full design control, small runtime. − We own component code (by design).
