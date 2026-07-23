# P1 Test Matrix

## Working tree final verification

| Area | Evidence | Result |
|---|---|---|
| Typecheck | `final-typecheck.log` | PASS |
| Web typecheck | `final-web-typecheck.log` | PASS |
| Desktop typecheck | `final-desktop-typecheck.log` | PASS |
| Lint | `final-lint.log` | PASS (0 errors) |
| Full unit suite | `final-test.log` | 109 files / 915 tests PASS; 1 file / 5 tests skipped (online-only) |
| Build/web/desktop | `final-build.log`, `final-web-build.log`, `final-desktop-build.log` | PASS |
| Offline E2E | `final-e2e.log` | PASS |
| Desktop tests | `final-desktop-test.log` | PASS |
| Diff check | `final-diff-check.log` | PASS |

## Group gates

`final-grouped-gates.log` records: HTTP 7/25 PASS; Artifact/restart 5/10 PASS; upload 4/10 PASS; determinism 3/5 PASS; release pipeline 2/14 PASS.

## Clean-source

Frozen install passed in `clean-source-current-frozen-install.log`. Default parallel Vitest is resource-sensitive on this Windows host; the authoritative clean-source final test uses `pnpm vitest run --no-file-parallelism --maxWorkers=1` and passes 109 files / 915 tests with the same 1 skipped file / 5 skipped tests. Post-test build, web build, desktop build, E2E and desktop test passed in `clean-source-current/`.

## Continuation Gate Matrix

| Gate | Check | Result |
|---|---|---|
| FINAL-06 | Existing source-only snapshot + frozen install + serialized full suite + post-test builds | PASS |
| FINAL-07 | Existing NSIS/Portable build and `app.asar`; this continuation: silent NSIS install and installed EXE launch with no newly remaining `Legado Source Toolkit` processes | NOT VERIFIED — no upload/process/restart/reexport/uninstall lifecycle |
| FINAL-08 | Existing CycloneDX 1.5 SBOM: 583 components, SHA-256 on every component, licenses declared on 581; 2 missing declarations recorded | PASS with documented license-inventory exception |
| FINAL-09 | Existing provenance, release manifest, test attestation and five release artifact checksums | BLOCKED — dirty/untrusted/unsigned development build and one high production audit finding |
| FINAL-10 | Current `git status --short`, `git diff --check`, and `pnpm typecheck` | FAIL — `pnpm typecheck` passes, but current diff check finds pre-existing trailing whitespace in `README.md` and `README.en.md`; no user changes were rewritten |

No full suite is repeated without source changes.
