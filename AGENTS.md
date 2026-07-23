# Legado Source Toolkit

Local Node.js/TypeScript toolkit for cleaning, validating, scoring, deduplicating and exporting Legado book-source JSON; Fastify API plus React/Vite UI.

## Commands

- `pnpm typecheck`, `pnpm web:typecheck`, `pnpm lint`
- `pnpm test`, `pnpm test:e2e`
- `pnpm build`, `pnpm web:build`
- `pnpm gui`, `pnpm web:dev`

## Architecture

- `src/core/process.ts`: legacy CLI-oriented validation/process pipeline.
- `src/core/validation-retention.ts`: immutable validation snapshots and scope rules.
- `src/core/snapshot-reexport.ts`: snapshot-derived offline export profiles/runs.
- `src/core/dedupe-v2.ts`: stable, offline user dedupe planning.
- `src/server/routes/`: Fastify API; `web/`: React UI; `tests/` and `e2e/`: Vitest/Playwright.

## Conventions

- Preserve validation facts in snapshots; run reexports with `networkPolicy: 'forbid'`.
- Keep legacy CLI behavior isolated from simple Web `SimpleProcessOptions` flows.
- Use targeted Vitest tests; do not run real online validation in tests.
- Preserve pre-existing working-tree changes; no reset, clean, or broad formatting.

## Notes
