# P1 Final Report

## Status

`P1_TECHNICAL_READINESS = PARTIAL`.

`P1_RELEASE_READINESS = NOT_VERIFIED_ON_WINDOWS`.

The source/runtime security and persistence gates below have current passing evidence. Formal release remains blocked because a full Windows installer/portable lifecycle smoke was not completed, the build uses the default Electron icon, the current worktree is dirty/uncommitted by policy, and a production high-severity dependency audit finding remains unresolved.

## Completed evidence

- FINAL-01: local HTTP/HTTPS redirect, TLS hostname validation, framing/compression/timeouts and cancellation group passed (7 files / 25 tests).
- FINAL-02/03: initial artifacts, hash-checked controlled download and two-restart Fastify lifecycle passed (5 files / 10 tests).
- FINAL-04: streaming boundary, lifecycle, persistence and journal-failure rollback passed (4 files / 10 tests).
- FINAL-05: three-run, 20-order and timezone/locale tests passed (3 files / 5 tests).
- FINAL-06: source-only snapshot with frozen install passed; serialized clean-source test passed 109 files / 915 tests; clean-source build/web/desktop/E2E/desktop tests passed.
- FINAL-07: NSIS and Portable rebuilt; app.asar enumerated; Portable executable launch observed and spawned processes cleaned. This is limited launch evidence only.
- FINAL-08/09: development-only provenance, manifests, checksums, CycloneDX SBOM (583 components), license inventory, dependency graph/install script/native inventory, audit evidence and secret scan generated.

## Blocking items

1. `WINDOWS_ICON = BLOCKED_MISSING_ASSET`: electron-builder reported default Electron icon.
2. `NSIS_SMOKE`, `NSIS_RESTART`, `NSIS_UNINSTALL`, `PORTABLE_RESTART` are not verified through the required upload/process/artifact/restart lifecycle.
3. `CLEAN_GIT_CHECKOUT_BUILD = BLOCKED_BY_USER_COMMIT`: required source changes are not in a clean commit and this P1 run cannot commit.
4. `VULNERABILITY_AUDIT = FAIL`: one high production advisory (`brace-expansion@5.0.6`, CVE-2026-13149); no dependency version changes were permitted.

## Integrity

The historical final evidence recorded `git diff --check` as passed. This continuation's current run fails on pre-existing trailing whitespace in `README.md` and `README.en.md`; the current Gate result is recorded below. Generated development evidence has no matched credential signature under the focused secret scan. Old broad scans matched ordinary dependency metadata words such as `Cookie`, not credentials.

See the individual P1 remediation documents and `reports/p1-final/` for command-level logs.

## Continuation verification — FINAL-06 to FINAL-10

This continuation did not rebuild source, regenerate evidence, or alter application code. It re-read the existing evidence and performed only integrity checks against the existing Windows artifacts.

| Gate | Status | Current evidence / limitation |
|---|---|---|
| FINAL-06 | PASS | Existing source-only snapshot, frozen install, serialized 109-file/915-test run, and post-test build/web/desktop/E2E/desktop-test records remain complete. |
| FINAL-07 | NOT VERIFIED | Existing NSIS/Portable artifacts, `app.asar` inventory, and Portable launch are present. This continuation also completed silent NSIS installation and installed-app launch/cleanup, but did not perform the required offline upload → process → artifact → restart/reexport lifecycle or uninstall. |
| FINAL-08 | PASS | Existing CycloneDX 1.5 SBOM contains 583 components with SHA-256 hashes; 581 components declare a license and two (`transport`, `benchmarks`) do not. The absence is recorded, not hidden. |
| FINAL-09 | BLOCKED | Provenance, manifest, test attestation, and five artifact SHA-256 values are complete, but `trustedRelease=false`, `dirtyWorktree=true`, `signed=false`, and the documented high production advisory remain. |
| FINAL-10 | FAIL | Required current `git status`, `git diff --check`, and `pnpm typecheck` were run. `pnpm typecheck` passed; `git diff --check` reports pre-existing trailing whitespace in `README.md` and `README.en.md`. This continuation did not rewrite user changes. |

The current technical conclusion is unchanged: a formal release cannot be approved from this dirty, unsigned development tree.
