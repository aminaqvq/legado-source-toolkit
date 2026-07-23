# Phase 7 — Accurate Progress and Task Lifecycle

- Started: 2026-07-20
- Branch: `sync-main` (`ahead 4` of `origin/main`)
- Baseline commit: `8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Workspace: already dirty before Phase 7. Existing tracked/untracked Phase 1–6, desktop, audit, E2E and release work was preserved. No reset, clean, checkout, deletion, broad formatter, commit, push or online validation was run.

## Prerequisite gate

```text
PHASE_1_VALIDATION_RETENTION = PASS
PHASE_2_SIMPLE_PANEL = PASS
PHASE_3_REEXPORT = PASS
PHASE_4_SIMPLE_DEDUPE = PASS
PHASE_5_SAFE_URL_REWRITE = PASS
PHASE_6_NAME_CLEANING = PASS

SNAPSHOT_IMMUTABLE = YES
REEXPORT_NETWORK_CALLS = 0
INITIAL_REEXPORT_PARITY = PASS
DEDUPE_SNAPSHOT_MUTATIONS = 0
URL_REWRITE_SNAPSHOT_MUTATIONS = 0
NAME_COLLISION_AUTO_DEDUPE_COUNT = 0
OUTPUT_COUNT_CHANGES = 0
ORIGINAL_NAME_IMMUTABLE = YES
```

Evidence: final marker blocks in Phase 1–6 reports; focused Phase 6 proof passed 7 files / 69 tests, including its offline 4,000-source corpus.

## Workspace protection

- `git status --short --branch`: `sync-main...origin/main [ahead 4]` with substantial pre-existing tracked and untracked work.
- `git diff --check`: pass; only pre-existing LF/CRLF conversion warnings.
- No pre-existing change was reset, cleaned, deleted, committed or formatted globally.

## Audit matrix

| Location | Current field | Semantics after Phase 7 | Confirmed issue resolved |
| --- | --- | --- | --- |
| `src/contracts/job-progress.ts` | `JobProgressSnapshot` | canonical status, stage, counts, artifacts, failure and revision | central `Math.floor` calculation caps all non-completed states at 99 |
| `src/server/services/job-store.ts` | source completion set / `complete()` | one-time terminal source counter plus artifact and count completion guard | duplicate source fingerprints cannot collapse completion; incomplete sources cannot complete |
| `src/core/process.ts` | callbacks | source total is fixed after parse; completion occurs after final disposition; phases cover snapshot/report/commit | cancellation checks block queued/late validation progress and source IDs include original index |
| `src/server/routes/jobs.ts` | GET job | canonical `progressSnapshot`, `Cache-Control: no-store`, legacy fields retained | old API consumers retain `success`; new UI reads snapshot |
| `src/server/routes/results.ts` | reexport / URL rewrite job | reexport returns canonical completed snapshot; URL rewrite is revisioned | cancellation is terminal immediately; late result/error cannot mutate count, status or persisted output |
| `web/pages/ProcessPage.tsx` | poll state | server snapshot only, revision guard, single-flight timeout polling, persisted job id | stale responses cannot overwrite newer revision; refresh resumes same job |
| `web/components/ProgressLog.tsx` | display | server count/status/overall percent | quantity shown; status text and ARIA progressbar/live state distinguish running, completed, failed and cancelled |

## State model and invariants

```ts
type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
type JobStage =
  | 'queued' | 'reading-input' | 'parsing' | 'analyzing' | 'validating'
  | 'transforming' | 'deduplicating' | 'saving-snapshot' | 'writing-report'
  | 'exporting' | 'committing-output' | 'completed' | 'failed' | 'cancelled';
```

`JobProgressSnapshot` carries `revision`, `status`, `stage`, `overallPercent`, `stagePercent`, `completedSources`, `totalSources`, stage counts, message, four artifact flags and optional structured failure. `createProgressSnapshot()` rejects negative/overflow counts, mismatched `completed` status/stage and normal-process completion without the four required artifacts. `shouldAcceptProgressSnapshot()` accepts only an incoming revision that is greater than the stored revision.

A normal process reaches 100 only after every source enters its stable terminal count, snapshot persistence, report generation, export, output commit and `completed`. Explicit `dryRun` uses `jobType: 'process-preview'`: it is a completed preview with no result artifacts, not a normal export task.

## Percent rules

```text
3998 / 4000 + running             = 99%
3999 / 4000 + running             = 99%
4000 / 4000 + writing-report      = 99%
4000 / 4000 + committing-output   = 99%
4000 / 4000 + completed + artifacts= 100%
failed / cancelled                <= 99%
```

The canonical calculation uses `Math.floor`; phase percent may be 100 while overall is 99. Unknown or zero total while running yields 0, never NaN/Infinity/100.

## State transitions

| Stage | Status | completed/total | Overall |
| --- | --- | --- | --- |
| queued / reading-input | pending or running | `0 / null` | `0` |
| validating | running | `n / total` | `0..99` |
| writing-report | running | `total / total` | `99` |
| committing-output | running | `total / total` | `99` |
| completed | completed | `total / total` | `100` |
| writing-report failure | failed | real last count | `<=99` |
| cancelled | cancelled | real last count | `<=99` |

## RED-to-GREEN fixes

1. `3998 / 4000`, finalization, incomplete artifacts, empty input, count bounds, stale revision and 4,000-source boundaries are covered by the Phase 7 progress tests.
2. Cooperative cancellation initially allowed four connectivity/search callbacks after cancellation. `process.ts` now checks before queued work, after network operations and before progress publication.
3. Job-route reexport initially rejected an otherwise valid `safeUrlRewrite` profile. Both reexport schemas now accept the option.
4. URL rewrite cancellation originally returned `running/validating`; late success or error could still alter a cancelled task. It now publishes `cancelled` immediately and ignores late results/errors before counting or persistence.
5. Duplicate content fingerprints initially reused a one-time source key. The key is now `${fingerprint}:${originalIndex}`, and `JobStore.complete()` rejects `INCOMPLETE_SOURCES` unless exact source totals are reached.
6. Explicit API `dryRun` originally resolved into an artifact-required process completion and appeared failed. It is now a deliberately modeled `process-preview` completion with artifact flags false.

## 4,000-source offline regression

```text
Input sources: 4,000
Final completedSources: 4,000 (JobStore regression)
Maximum overall percent before completion: 99
Premature 100 count: 0
Progress regression count: 0 (revision acceptance model)
Duplicate completion count: 0
Cancelled post updates: 0
Snapshot mutations: 0
Output count changes: 0
ValidationStatus changes: 0
Reexport network calls: 0
```

Evidence: `tests/progress-four-thousand.test.ts`, `tests/initial-export-parity.test.ts`, `tests/name-cleaning-4000.test.ts`, `tests/url-rewrite-4000.test.ts`; no external book-source requests are made.

## Verification

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm exec vitest run tests/job-progress-state-machine.test.ts tests/job-progress-store.test.ts tests/job-progress-api.test.ts tests/progress-four-thousand.test.ts tests/process-name-cleaning.test.ts tests/snapshot-reexport-api.test.ts tests/url-rewrite-api.test.ts tests/url-rewrite-4000.test.ts tests/initial-export-parity.test.ts tests/name-cleaning-4000.test.ts` | 0 | 10 files / 37 tests passed; includes 4,000 offline parity in 6.8 s |
| `pnpm typecheck` | 0 | pass |
| `pnpm web:typecheck` | 0 | pass |
| `pnpm lint` | 0 | 176 pre-existing warnings, 0 errors |
| `pnpm test` | 1 | 823 passed / 43 pre-existing SSRF/mock failures / 5 skipped; no Phase 7 failures |
| `pnpm build` | 0 | pass |
| `pnpm web:build` | 0 | pass |
| `pnpm test:e2e` | 0 | 39 local/offline Playwright tests passed |
| `git diff --check` | 0 | pass; LF/CRLF warnings only |

The 43 full-suite failures are in six existing SSRF/mock compatibility files: `fetch-remote-10m-regression`, `fetch-remote`, `fetch-remote-size-limit`, `fetch-remote-edge`, `batch-validate`, and `single-source-lab`. Baseline was 804 passed / 43 failed / 5 skipped; the increase in passing tests is Phase 7 coverage, not a new failure.

## Compatibility and scope

- `GET /api/jobs/:id` retains legacy `status: success` and legacy progress fields; new UI uses `progressSnapshot`.
- Existing snapshot contents, ValidationStatus values, dedupe/name/URL selection business rules and export directories are not migrated or changed.
- Reexport remains `networkPolicy: 'forbid'`; failed reexports do not replace prior exports.
- Refresh restores persisted job identity and reads server state; no duplicate process is created.
- No migration, external dependency, online source validation, Electron/portable/NSIS/update/signing or Phase 8 work was performed.
- A pre-existing, out-of-scope issue remains documented: initial process `dedupeDecisions` are stored under `reports/`, while one reexport reader expects the result root. It is not modified here.

## Modified Phase 7 files

| File | Responsibility |
| --- | --- |
| `src/contracts/job-progress.ts` | canonical types, invariant validation, overall calculation and revision predicate |
| `src/server/services/job-store.ts` | lifecycle, artifacts, source counting, terminal guards and preview completion mode |
| `src/server/routes/process.ts` | callback wiring and explicit dry-run preview lifecycle |
| `src/server/routes/jobs.ts` | no-store canonical job API and compatible reexport schema |
| `src/server/routes/results.ts` | canonical reexport/URL rewrite snapshots and cancellation guard |
| `src/core/process.ts` | explicit lifecycle phases, terminal source callbacks and cooperative cancellation guards |
| `web/pages/ProcessPage.tsx` | revision-safe server-authoritative polling and refresh recovery |
| `web/components/ProgressLog.tsx` | quantity/status/ARIA presentation |
| `web/store/AppContext.tsx`, `web/lib/api-client.ts`, `web/lib/api-types.ts` | persisted task state and snapshot API typing |
| `tests/job-progress-*.test.ts`, `tests/progress-four-thousand.test.ts`, `tests/process-name-cleaning.test.ts`, `tests/snapshot-reexport-api.test.ts`, `tests/url-rewrite-api.test.ts` | lifecycle, cancellation, duplicate count, dry-run, API and 4,000-source regressions |

## Final status

```text
PHASE_7_PROGRESS_ACCURACY = PASS

PREMATURE_100_COUNT = 0
PROGRESS_REGRESSION_COUNT = 0
DUPLICATE_COMPLETION_COUNT = 0
CANCELLED_POST_UPDATES = 0

SERVER_IS_PROGRESS_SOURCE_OF_TRUTH = YES
STAGE_AND_JOB_STATUS_SEPARATED = YES
COMPLETED_REQUIRES_FINAL_COMMIT = YES
FAILED_SHOWS_100 = NO
CANCELLED_SHOWS_100 = NO
PAGE_REFRESH_RECOVERY = PASS
STALE_RESPONSE_PROTECTION = PASS

SNAPSHOT_MUTATIONS = 0
OUTPUT_COUNT_CHANGES = 0
VALIDATION_STATUS_CHANGES = 0
REEXPORT_NETWORK_CALLS = 0

FOUR_THOUSAND_PROGRESS_TEST = PASS
COMPONENT_TESTS = PASS
API_TESTS = PASS
OFFLINE_E2E = PASS
```
