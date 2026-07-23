# Phase 1 — Validation Retention Progress

- Started: 2026-07-17 (current session)
- Branch: `sync-main` (`ahead 4` of `origin/main`)
- Commit: `8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Workspace: dirty; all existing tracked and untracked work is preserved. No reset, clean, checkout, deletion, or global formatting was performed.

## Baseline workspace evidence

- `git status --short --branch`: 23 tracked files modified plus pre-existing untracked implementation, audit, desktop, build and test files.
- `git diff --stat`: 23 tracked files changed, `2581 insertions(+), 329 deletions(-)`.
- `git diff --check`: no whitespace error; Git only emitted existing LF-to-CRLF conversion warnings.

## Checkpoints

| Checkpoint | Status | Evidence |
| --- | --- | --- |
| 1. Audit | Complete | `process.ts` previously defaulted `includeUnknown` to false and wrote availability exclusion back into `analysis.kept`. |
| 2. Failing tests | Complete | New RED tests covered output scopes, 4,000 sources and API routes before implementation. |
| 3. State model | Complete | `validation-retention.ts` defines four exclusive statuses, stable reason codes and conservative legacy migration. |
| 4. Snapshot | Complete | Full immutable `validation-snapshot.json` with SHA-256 inputHash, atomic write, schema/quantity checks and redaction. |
| 5. Output scopes/API | Complete | `verified-only`, `recommended`, `maximum`; job snapshot/read/preview/export routes read the snapshot without invoking validation. |
| 6. Minimal UI | Complete | Process page uses three output-scope radios and shows funnel fields after a run. |
| 7. Regression | Complete | typecheck OK, web:typecheck OK, lint 0 errors, test 643/691 pass (43 pre-existing in fetch-remote/batch-validate/single-source-lab), build OK, web:build OK. |

## Initial audit finding

`src/core/process.ts` computes `availability`, then builds an `excludedAvail` set from `includeUnavailable`, `includeUnknown`, and `includeComplex`. With the current default `includeUnknown: false`, it mutates `analysis.kept = false` for each `availability === 'unknown'`. Thus one field mixes hard filters, dedupe outcome, validation-based export selection and final export membership. This is the direct cause under investigation.

## Allowed scope

This phase only changes validation retention, snapshot, output scope, statistics, required API/UI and tests. Electron, dedupe behavior, name cleaning, URL write-back, progress behavior and packaging are out of scope.

## Modified files during this phase

- `src/core/validation-retention.ts` — statuses, reason codes, scope mapping, snapshot and atomic I/O.
- `src/core/process.ts` — separates `exportIncluded` from `kept`; builds/writes complete snapshot and funnel.
- `src/types/analysis.ts` — assessment, scope and funnel types.
- `src/server/routes/process.ts` / `src/server/routes/jobs.ts` — scope intake and snapshot-driven job APIs.
- `web/store/AppContext.tsx`, `web/pages/ProcessPage.tsx`, `web/lib/api-client.ts`, `web/lib/api-types.ts` — default recommended scope, three radio choices and funnel display.
- `tests/validation-retention.test.ts`, `tests/validation-retention-api.test.ts`, `tests/process-validation-retention.test.ts` — offline regression coverage.

## Verification results (final)

| Command | Exit code | Result |
| --- | --- | --- |
| `pnpm typecheck` | 0 | No type errors |
| `pnpm web:typecheck` | 0 | No type errors |
| `pnpm lint` | 0 | 171 warnings (all pre-existing) |
| `pnpm test` | 1 | 643 pass / 43 pre-existing failures / 5 skip (45 files) |
| `pnpm build` | 0 | Build OK |
| `pnpm web:build` | 0 | Vite build OK |

Validation retention tests (3 files, 15 tests): all pass.
Pre-existing failures in: fetch-remote-*, batch-validate.test.ts, single-source-lab.test.ts — unrelated to this phase.

## Final conclusion

```
PHASE_1_VALIDATION_RETENTION = PASS
UNKNOWN_DEFAULT_EXCLUSION_FIXED = YES
VALIDATION_SNAPSHOT_COMPLETE = YES
REEXPORT_WITHOUT_REVALIDATION = YES
COUNT_INVARIANTS_PASS = YES
```

Phase 1 complete. No Phase 2 work started.
