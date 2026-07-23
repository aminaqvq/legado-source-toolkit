# Phase 2 — Simple Process Panel Progress

- Started: 2026-07-17
- Branch: `sync-main` (`ahead 4` of `origin/main`)
- Commit: `8e6272d`
- Workspace: dirty before Phase 2; existing tracked and untracked work is preserved. No reset, clean, checkout, deletion, global formatting, or commit was performed.

## Phase 1 gate

```text
PHASE_1_VALIDATION_RETENTION = PASS
UNKNOWN_DEFAULT_EXCLUSION_FIXED = YES
VALIDATION_SNAPSHOT_COMPLETE = YES
COUNT_INVARIANTS_PASS = YES
```

Evidence: `docs/remediation/PHASE-1-VALIDATION-RETENTION-PROGRESS.md` lines 60–64.

## Current audit

- Process page: `web/pages/ProcessPage.tsx`
- Form state: `web/store/AppContext.tsx` (`ProcessOptionsState`, persisted as `lstk_processOptions`)
- API payload: `web/pages/ProcessPage.tsx` calls `startProcess()` in `web/lib/api-client.ts`
- Server schema: `src/server/routes/process.ts` (`PROCESS_BODY_SCHEMA`)
- Internal options: `src/types/analysis.ts` (`ProcessOptions`)
- Validation scopes: `src/core/validation-retention.ts` contains `ValidationStatus` and `OutputScope` with Phase 1 values.
- CLI remains on `ProcessOptions` and is not changed by this phase.

### Verified internal semantics

| Simple choice | Internal mode | Evidence | Status |
| --- | --- | --- | --- |
| Keep all duplicates | `none` | `dedupeSources()` returns existing kept state and no groups | supported |
| Same URL best | `url` | uses `getUrlKey()` normalized URL key | supported |
| Comprehensive best | — | no single existing stable comprehensive mode proven | disabled |
| Preserve groups | `preserve` | copies original group unchanged | supported |
| Auto group | `category-first` | writes inferred category first while retaining non-category tags | supported |
| Name modes | `cautious`, `standard`, `pure` | existing name-cleaning modes | supported |

`exact` is raw trimmed/lower-cased URL equality, not normalized URL equality; it will not be exposed as the simple "same URL" choice.

## Checkpoints

| Checkpoint | Status | Evidence |
| --- | --- | --- |
| 1. Phase 1 gate and audit | In progress | Gate PASS; initial source, API, state and mode audit complete; baseline phase tests pass. |
| 2. Simple model and adapter | Complete | `src/contracts/simple-process-options.ts` supplies the user model, pure adapter, default values, Chinese summary, and legacy migration; 18 contract/API tests pass. |
| 3. Main page skeleton | Complete | `ProcessPage` uses radio-card controls for the four user choices, a Chinese live summary, file-name-only display and responsive layout. |
| 4. Advanced settings | Complete | Default-collapsed settings contain only validation action, speed tier and quality-star switch; URL rewrite and strict controls are absent. |
| 5. API and compatibility | Complete | `/api/process` accepts `simpleOptions`, applies the same adapter, rejects unsupported selections, and retains legacy payload support. |
| 6. E2E and accessibility | Complete | Offline Playwright run: 31 passed; simple-panel tests verify visible Chinese controls, forbidden terms, collapsed settings, native radio interaction, mocked simple payload, upload display and narrow viewport. |
| 7. Full regression | Complete with recorded baseline failures | typecheck/web:typecheck/build/web:build/E2E pass; full `pnpm test` has 664 pass, 43 pre-existing network/mock failures, 5 skipped. |

## Baseline tests

- `pnpm typecheck`: pass.
- `pnpm web:typecheck`: pass.
- `pnpm lint`: pass with pre-existing warnings.
- `pnpm exec vitest run tests/process-validation-retention.test.ts tests/validation-retention.test.ts tests/validation-retention-api.test.ts`: 3 files / 14 tests pass.
- Full suite/build baseline command is running/recorded separately before implementation.

## Modified files in this phase

- `src/contracts/simple-process-options.ts` — user-facing model, pure adapter, summary and legacy migration.
- `web/store/AppContext.tsx` — persists only the user-facing model and migrates legacy localStorage values.
- `web/lib/api-client.ts`, `web/lib/api-types.ts` — simple request contract entry point.
- `src/server/routes/process.ts` — validates the simple request and applies the shared adapter before legacy defaults.
- `src/server/security/paths.ts` — safely permits Chinese result names while retaining single-segment/path-boundary validation.
- `web/pages/ProcessPage.tsx`, `web/styles.css` — simple panel skeleton and accessible card controls.
- `tests/simple-process-options.test.ts`, `tests/legacy-process-options.test.ts`, `tests/simple-process-api.test.ts` — mapping, migration and API coverage.
- `docs/remediation/PHASE-2-SIMPLE-PANEL-PROGRESS.md` — phase progress.

## Verification results

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | pass |
| `pnpm web:typecheck` | 0 | pass |
| `pnpm lint` | 0 | 171 pre-existing warnings; no errors |
| `pnpm test` | 1 | 664 pass / 43 existing failures / 5 skipped (network/mock suites) |
| `pnpm build` | 0 | pass |
| `pnpm web:build` | 0 | pass |
| `pnpm test:e2e` | 0 | 31 offline Playwright tests pass |
| simple option focused tests | 0 | 5 files / 24 tests pass |

## Unresolved

- Reuse of an existing validation snapshot as a new `/process` job has no current server-side restoration path, so it is not offered as an active user choice.
- Comprehensive dedupe has no single proven legacy mode, so it remains visible but disabled.
- Full unit-suite failures are existing SSRF/network mock incompatibilities in `fetch-remote*`, `batch-validate` and `single-source-lab`; this phase did not modify those areas.
- Safety URL write-back remains deferred to a later independent phase.

## Supplemental acceptance — 2026-07-17

Rechecked against the Phase 3 prerequisite contract:

- `pnpm typecheck`: exit 0.
- `pnpm web:typecheck`: exit 0.
- `pnpm exec vitest run tests/simple-process-options.test.ts tests/legacy-process-options.test.ts tests/simple-process-api.test.ts`: 3 files / 20 tests passed.
- `pnpm web:build`: exit 0.
- `web/pages/ProcessPage.tsx` and `e2e/pages.spec.ts` confirm the ordinary process page exposes the three retention choices, the three name modes and Chinese grouping choices. It does not expose `unknown`, `complex_unverified`, `unavailable`, `normalizedUrl`, `strict`, `exact`, `category-first`, `append`, `overwrite` or `report-only` as ordinary UI controls.

```text
PHASE_2_SIMPLE_PANEL = PASS
SIMPLE_OPTIONS_MODEL = PASS
LEGACY_OPTIONS_MIGRATION = PASS
INTERNAL_TERMS_REMOVED_FROM_UI = YES
```
