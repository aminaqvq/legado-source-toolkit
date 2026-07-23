# Desktop Continuation Baseline

- Captured: 2026-07-17 (current continuation session)
- Repository: `D:\legado-source-toolkit`
- Branch: `sync-main...origin/main [ahead 4]`
- HEAD: `8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Node.js: `v24.18.0`
- pnpm: `9.15.0`

## Preservation statement

No reset, clean, checkout, deletion, or overwrite of existing work was performed before this record. Attribution cannot be inferred reliably from Git alone, so all pre-existing tracked modifications and untracked files are treated as preserved user/work-in-progress material.

## Git evidence

- `git status --short --branch`: 19 tracked files modified and many untracked files.
- `git diff --stat`: 19 tracked files changed, `2529 insertions(+), 302 deletions(-)`.
- `git diff --name-only`: the tracked modifications are `.github/workflows/ci.yml`, `package.json`, `pnpm-lock.yaml`, `src/cli.ts`, `src/core/dedupe.ts`, `src/core/parse.ts`, `src/core/process.ts`, `src/server/app.ts`, `src/server/routes/process.ts`, `src/server/routes/results.ts`, `src/types/analysis.ts`, `src/types/book-source.ts`, `web/components/FilePicker.tsx`, `web/lib/api-client.ts`, `web/lib/api-types.ts`, `web/pages/DuplicatesPage.tsx`, `web/pages/NameCleaningPage.tsx`, `web/pages/ProcessPage.tsx`, and `web/store/AppContext.tsx`.
- `git diff --check`: completed without whitespace errors; Git emitted only LF-to-CRLF conversion warnings.

## Pre-existing untracked material classification

| Class | Paths observed | Attribution |
| --- | --- | --- |
| Desktop implementation | `desktop/`, `tsconfig.desktop.json`, `src/server/desktop-auth.ts`, `src/shared/desktop-protocol.ts`, desktop tests | Pre-existing; likely continuation work, preserved |
| Phase 1 / application implementation | `src/core/name-cleaning/`, `src/core/source-fingerprint.ts`, associated tests and web files | Pre-existing; preserved |
| E2E and automation | `e2e/`, `playwright.config.ts`, `scripts/run-e2e.mjs`, `scripts/run-desktop-dev.mjs`, `scripts/generate-build-report.mjs`, `test-results/` | Pre-existing; preserved |
| Build/release artifacts | `dist-desktop/`, `release/`, `.release-staging/`, `.release-worktrees/`, `.release-output/`, `.release-verification/`, `audit-evidence/`, patches and audit JSON | Pre-existing generated/audit material; not trusted as current verification and not deleted |
| Runtime/user-like data | `uploads/`, `results/`, `test/`, `output-fix-test*/` | Pre-existing; preserved and excluded from new destructive operations |

## Electron availability observation

`pnpm exec electron --version` did not return a version. The installed package is `electron@43.1.1`, but its Windows binary is absent/incomplete and attempted a download that failed with `TypeError: fetch failed`. No TLS setting was changed. The existing `dist-desktop/` is therefore treated as stale until explicitly rebuilt.

## Next actions

1. Inspect source/build path boundaries and scripts.
2. Re-run the requested checks against the current working tree.
3. Repair source and tests before retrying Electron download or package generation.
