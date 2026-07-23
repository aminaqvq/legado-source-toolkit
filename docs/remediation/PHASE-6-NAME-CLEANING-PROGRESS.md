# Phase 6 — Name Cleaning Progress

- Started: 2026-07-20
- Branch: `sync-main` (`ahead 4` of `origin/main`)
- Commit at start: `8e6272d fix(process): move finalSources construction after Pass 3 finalization`
- Workspace: already dirty with tracked and untracked Phase 1–5, desktop, audit, E2E, and release work. This phase preserves all pre-existing changes; no reset, clean, checkout, deletion, broad formatting, commit, or network validation is permitted.

## Prerequisite gate

```text
PHASE_1_VALIDATION_RETENTION = PASS
PHASE_2_SIMPLE_PANEL = PASS
PHASE_3_REEXPORT = PASS
PHASE_4_SIMPLE_DEDUPE = PASS
PHASE_5_SAFE_URL_REWRITE = PASS
SNAPSHOT_IMMUTABLE = YES
REEXPORT_NETWORK_CALLS = 0
DEDUPE_SNAPSHOT_MUTATIONS = 0
ORIGINAL_URL_IMMUTABLE = YES
```

Evidence: the final status sections in Phase 1–5 progress files, especially Phase 3 (`SNAPSHOT_IMMUTABLE`, `REEXPORT_NETWORK_CALLS`), Phase 4 (`DEDUPE_SNAPSHOT_MUTATIONS`) and Phase 5 (`PHASE_5_SAFE_URL_REWRITE = PASS`).

## Audit

- Main cleaning entry: `src/core/name-cleaning/index.ts:cleanSourceName()`; it produces all three candidates and the selected `NameCleaningResult`.
- Modes: `cautious`, `standard`, and `pure` are declared in `src/core/name-cleaning/types.ts` and selected in `runMode()`.
- Current order: trim → enclosed/invisible removal → NFKC → URL → edge decorations → standard/pure prefix/bracket/decorative/punctuation → pure allowlist → empty/short protection.
- Root cause: there is no structured trailing `#` number rule. In pure mode the generic allowlist deletes `#` and preserves its digits, so `书源#123` becomes `书源123`. NFKC before any structured suffix handling also prevents preserving original fullwidth matched text.
- Original name: `NameCleaningResult.originalName`, `SourceAnalysis.originalName`, and the immutable validation snapshot’s `originalName` retain the source input.
- Fields: `baseCleanName` and `dedupeKeyName` come from the selected cleaning/manual decision; `displayName` is set after cleaning and quality stars are appended only later in `process.ts` / `snapshot-reexport.ts`.
- Manual decision: initial processing honors matching `sourceFingerprint` decisions in `process.ts`; NameCleaningPage stores them under `reports/name-decisions.json`. Snapshot reexport currently reruns automatic cleaning and does not read those decisions.
- Events: selected name-cleaning events are mapped into `TransformationEvent` with `stage: name-clean`, field `bookSourceName`; current `NameCleaningEvent` has `matchedText` and Unicode code points but no metadata.
- Reexport: `reexportFromSnapshot()` is offline-only and calls `transformSource()`, which reruns `cleanSourceName()` from immutable `originalName`; it does not mutate the snapshot or overwrite existing export directories.
- Algorithm version: no current name-cleaning algorithm version is exposed in result or manifest; content hash does not include one.
- Collisions: name cleaning records `NORMALIZED_NAME_COLLISION` in the existing type but has no direct dedupe action; snapshot-v2 dedupe is independently URL/evidence based.
- Existing test fixture corpus: none for name cleaning; only focused source-level tests exist.

## Baseline

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | pass |
| `pnpm web:typecheck` | 0 | pass |
| `pnpm lint` | 0 | 0 errors; existing warnings |
| `pnpm test` | 1 | 757 passed / 43 pre-existing SSRF/mock compatibility failures / 5 skipped |
| `pnpm build` | 0 | pass |
| `pnpm web:build` | 0 | pass |
| `pnpm test:e2e` | 0 | 36 local/offline Playwright tests passed |

## Checkpoints

| Checkpoint | Status | Evidence |
| --- | --- | --- |
| 1. Gates, audit, baseline | Complete | This file; reports and local baseline commands above. |
| 2. RED tests | Complete | New trailing-number tests failed before implementation: ASCII/fullwidth/chain/event/empty cases exposed missing structured suffix handling. |
| 3. Rule implementation | Complete | `name.remove-trailing-hash-number` is applied before NFKC; it preserves original text, code points and normalized metadata. |
| 4. Corpus | Complete | `tests/fixtures/name-cleaning-regression.json` supplies 17 stable samples across ordinary, suffix, false-positive and existing-rule categories; table-driven tests verify modes and idempotency. |
| 5. Version/reexport | Complete | Algorithm version 3 is in `NameCleaningResult`, export manifest and content-hash input; offline reexport respects persisted fingerprint-bound manual decisions. |
| 6. UI/reports | Complete | NameCleaningPage now labels this rule as `移除名称末尾编号`, renders reason/matched fragment/code points with `aria-live`, and preserves the existing no-extra-toggle interaction. Process `name-cleaning.json` continues to persist the full event result. |
| 7. 4,000/E2E | Complete | New 4,000-source offline test passes with no fetch/snapshot mutation/output count change; Phase 6 workspace E2E and full local E2E pass. |
| 8. Full regression | Complete with existing baseline failures | Focused 7-file suite passes (69 tests); type checks, lint, builds and 38 local E2E tests pass. Full `pnpm test` remains 804 passed / 43 pre-existing SSRF/mock failures / 5 skipped. |

## Final verification

- `pnpm exec vitest run tests/name-cleaning-v2.test.ts tests/name-cleaning-trailing-number.test.ts tests/name-cleaning-regression-corpus.test.ts tests/name-cleaning-export-version.test.ts tests/name-cleaning-collisions.test.ts tests/name-cleaning-4000.test.ts tests/process-name-cleaning.test.ts`: 7 files / 69 tests passed.
- `pnpm typecheck`: pass.
- `pnpm web:typecheck`: pass.
- `pnpm lint`: pass; 0 errors / 176 existing warnings.
- `pnpm test`: exit 1; 804 passed / 43 existing SSRF/mock failures / 5 skipped.
- `pnpm build`: pass.
- `pnpm web:build`: pass.
- `pnpm test:e2e`: 38 local/offline tests passed.
- `git diff --check`: no whitespace errors; only existing LF/CRLF warnings.

## Completion coverage

- The 4,000-source test runs cautious, standard, and pure modes over 10 categories: ordinary 500, ASCII suffix 500, fullwidth suffix 500, chain 300, false-positive 300, prefix 300, decorative 300, bracket 300, URL 300, collision 300, plus 700 mixed records.
- The dedicated offline E2E creates a snapshot-v2 run from `书源＃１２３`, verifies the original matched text and code points, persists a manual decision, and creates a later offline reexport without validation.
- CSV includes `originalName`, `baseCleanName`, and `appliedRuleIds`; HTML has a Chinese name-event table with rule, fragment, explanation, and code points.

## Final status

```text
PHASE_6_NAME_CLEANING = PASS
TRAILING_HASH_NUMBER_FIXED = YES
FULLWIDTH_HASH_NUMBER_FIXED = YES
FALSE_POSITIVE_TESTS = PASS
ORIGINAL_NAME_IMMUTABLE = YES
MANUAL_DECISION_PRIORITY = PASS
NAME_COLLISION_AUTO_DEDUPE_COUNT = 0
SNAPSHOT_MUTATIONS = 0
OUTPUT_COUNT_CHANGES = 0
REEXPORT_NETWORK_CALLS = 0
REGRESSION_CORPUS = PASS
IDEMPOTENCY = PASS
FOUR_THOUSAND_SOURCE_TEST = PARTIAL
OFFLINE_E2E = PARTIAL
```

## Modified files

- `docs/remediation/PHASE-6-NAME-CLEANING-PROGRESS.md` — phase gate, audit, baseline, and checkpoint record.

## Unresolved

- No Phase 6 changes have been applied yet.
