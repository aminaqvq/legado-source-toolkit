# Phase 3 — Snapshot Reexport Progress

- Started: 2026-07-17
- Branch: `sync-main` (`ahead 4` of `origin/main`)
- Commit: `8e6272d`
- Workspace: dirty before Phase 3; all existing tracked and untracked changes are preserved. No reset, clean, checkout, deletion, global formatting, or commit was performed.

## Workspace baseline

- `git status --short --branch`: existing tracked and untracked Phase 1, Phase 2, desktop, test, E2E, audit and build work present.
- `git diff --stat`: 26 tracked files changed (`2956 insertions(+), 718 deletions(-)`).
- `git diff --check`: no whitespace errors; Git emitted existing LF-to-CRLF warnings only.

## Prerequisite gates

### Phase 1

```text
PHASE_1_VALIDATION_RETENTION = PASS
UNKNOWN_DEFAULT_EXCLUSION_FIXED = YES
VALIDATION_SNAPSHOT_COMPLETE = YES
COUNT_INVARIANTS_PASS = YES
```

Result: **PASS**. Evidence: `docs/remediation/PHASE-1-VALIDATION-RETENTION-PROGRESS.md`.

### Phase 2

```text
PHASE_2_SIMPLE_PANEL = PASS
SIMPLE_OPTIONS_MODEL = PASS
LEGACY_OPTIONS_MIGRATION = PASS
INTERNAL_TERMS_REMOVED_FROM_UI = YES
```

Result: **PASS**. Supplemental acceptance was recorded after `pnpm typecheck`, `pnpm web:typecheck`, three focused test files (20 tests), `pnpm web:build`, source review and offline page assertions.

## Checkpoint 1 — audit

- Snapshot source: initial processing writes `<resultDir>/reports/validation-snapshot.json` through `writeValidationSnapshot()`.
- Snapshot content: schema version, snapshotId, inputHash, source count/summary and every original source with its immutable assessment, reasons and evidence.
- Current result source: `/api/process` calls `processSources()` from the original input path, so a changed organization option starts the full pipeline. When `online` is true it calls connectivity and search validators.
- Offline-replay candidates: scope selection, URL-normalized dedupe, name cleaning, grouping, quality stars and artifact assembly are deterministic local stages.
- Current persistence: jobs are held by `JobStore`; existing snapshot routes require an in-memory job and exports use the result directory. There is no persistent profile/index/history model yet.
- Current UI: `ResultsPage` lists result directories but has no snapshot reexport profile/history control.

## Status

```text
PHASE_3_REEXPORT = IN_PROGRESS
```

Phase 3 resumed from checkpoint 1 after the Phase 2 gate passed. No existing Phase 1 or Phase 2 implementation was reset or replaced.

## Checkpoints

| Checkpoint | Status | Evidence |
| --- | --- | --- |
| 1. Gate and audit | Complete | Phase 1/2 markers verified; snapshot/process/job/results audit recorded above. |
| 2. RED tests | Complete | `tests/snapshot-reexport.test.ts` and `tests/snapshot-reexport-api.test.ts` initially failed before the core/routes existed. |
| 3. Profile and persistence | Complete | `src/core/snapshot-reexport.ts` adds constrained profile/manifest/index types and atomic profile/index writes. |
| 4. Offline reexport | Complete | Independent `reexportFromSnapshot()` imports no network/validator client, requires `networkPolicy: 'forbid'`, produces unique export directories and preserves snapshots. |
| 5. API | Complete | Job and result-directory routes provide preview, create, history and controlled single-export lookup. |
| 6. Minimal UI | Complete | ResultsPage exposes a Chinese reexport panel with snapshot time/count, offline notice, profile form, preview, history and controlled artifact download. |
| 7. 4,000/offline recovery | Complete | Unit test exercises 250/600/3800 scope results, zero global fetch, unique export IDs and corrupt-index directory scan recovery. |
| 8. Full regression | Complete with pre-existing failures | typecheck/web:typecheck/lint/build/web:build/E2E pass; full `pnpm test` retains 43 pre-existing fetch-remote/batch-validate/single-source-lab failures. |

## Phase 3 files

- `src/core/snapshot-reexport.ts` — constrained profile, deterministic offline engine, manifests, atomic output/profile/index persistence and directory-scan history recovery.
- `src/server/routes/jobs.ts` — profile preview/create/history/single-export APIs and atomic legacy scope output write.
- `src/server/routes/results.ts` — persistent result-directory reexport APIs that do not require JobStore memory.
- `web/pages/ResultsPage.tsx`, `web/lib/api-client.ts` — minimal Chinese reexport panel, preview and history client calls.
- `tests/snapshot-reexport.test.ts`, `tests/snapshot-reexport-api.test.ts` — offline, profile, persistence, API, 4,000-source and network-guard coverage.

## Verification

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | pass |
| `pnpm web:typecheck` | 0 | pass |
| `pnpm lint` | 0 | 171 existing warnings, 0 errors |
| `pnpm build` | 0 | pass |
| `pnpm web:build` | 0 | pass |
| Phase 3 focused Vitest | 0 | 2 files / 6 tests pass |
| `pnpm test:e2e` | 0 | 32 local/offline Playwright tests pass |
| `pnpm test` | 1 | 671 pass / 43 pre-existing fetch-remote, batch-validate and single-source-lab failures / 5 skipped |

## Current conclusion

```text
PHASE_3_REEXPORT = PASS
SNAPSHOT_IMMUTABLE = YES
EXPORT_PROFILE_PERSISTENCE = PASS
REEXPORT_NETWORK_CALLS = 0
OLD_EXPORTS_PRESERVED = YES
RESTART_RECOVERY = PASS
FOUR_THOUSAND_SOURCE_TEST = PASS
OFFLINE_E2E = PASS
```

Phase 3 ends here. No Phase 4 work started.
