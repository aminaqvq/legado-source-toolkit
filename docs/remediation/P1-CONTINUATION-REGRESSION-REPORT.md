# P1 Continuation Regression Report

## Scope

This report records the first continuation gate after preserving the pre-existing dirty workspace. `RUN_ONLINE_TESTS` was unset for every command below.

## Baseline evidence

- Branch: `sync-main`
- HEAD: `8e6272da1acc79493269aea802cc996b4d8e9099`
- Initial tracked modified count: 53
- Initial untracked count: 701
- Initial diff: 5,044 insertions / 3,247 deletions
- Evidence: `reports/p1-continuation/00-git-status-before.txt` through `03-environment.txt`.

## RED evidence

| Test file | Initial result | Root cause |
| --- | --- | --- |
| `tests/snapshot-reexport-api.test.ts` | 2 failed assertions, expected 200 but received 404 | The test populated the module-global `jobStore`; `createServerApp({ workspaceRoot })` constructed and routed through a separate workspace-scoped `JobStore`. |
| `tests/validation-retention-api.test.ts` | 2 failed assertions, expected 200/422 but received 404 | Same mismatched `JobStore` instance, so result routes could not resolve the job. |
| `tests/release-dirty-gate.test.ts` | Passed, but was invalid isolation evidence | It depended on the real checkout being dirty and wrote its audit directory beneath that checkout. |
| `tests/release-pipeline.test.ts` | Passed | It remains covered by the combined regression run. |

Initial logs are saved as `reports/p1-continuation/regression-*.log`.

## Fix

1. `ServerAppOptions` now accepts an optional app-local `jobStore`; production still defaults to one new `JobStore` per `workspaceRoot`.
2. Both API tests create a `JobStore` in their own `mkdtemp` workspace and inject that exact instance into the app.
3. Dirty-gate coverage now creates a separate Git fixture per test, configures an isolated identity, and verifies clean, tracked-dirty, and untracked-dirty states without inspecting or modifying the project checkout.
4. `runReleasePipeline` creates `auditDir` only after `buildBuildIdentity` freezes the worktree state. A pipeline audit directory therefore cannot make a clean source tree appear dirty before the gate decision.

## GREEN evidence

- API subset: `tests/snapshot-reexport-api.test.ts` + `tests/validation-retention-api.test.ts` — 2 files, 6 tests passed. Log: `reports/p1-continuation/regression-api-green.log`.
- Combined regression: four specified files — 4 files, 20 tests passed. Log: `reports/p1-continuation/regression-combined-green.log`.
- Full suite: 98 passed files, 883 passed tests, 0 failed; 1 skipped file and 5 skipped tests. Log: `reports/p1-continuation/full-test-after-regression.log`.

## Isolation assessment

The API failures were deterministic state-instance mismatch, not test-order flakiness. The corrected tests use a unique temporary `workspaceRoot`, an app-local `JobStore`, `app.close()`, and per-test directory cleanup. The dirty-gate test no longer reads or writes the real repository state.

## Files changed for this gate

- `src/server/app.ts`
- `src/release/release-pipeline.ts`
- `tests/snapshot-reexport-api.test.ts`
- `tests/validation-retention-api.test.ts`
- `tests/release-dirty-gate.test.ts`
