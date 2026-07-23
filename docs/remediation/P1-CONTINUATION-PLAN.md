# P1 Continuation Plan

## Completed in this continuation

1. Preserved a before-state worktree inventory and complete tracked patch.
2. Reproduced and fixed API regressions caused by test-global `JobStore` state conflicting with app-scoped stores.
3. Isolated dirty-release and release-pipeline tests from the real checkout; full parallel tests are stable.
4. Made `fetch-urls` use the app-scoped `UploadStore`.
5. Added allowlist-only `ArtifactRepository` persistence for snapshot reexports, artifact ID download, and restart recovery.
6. Added local TCP framing security tests and redirect boundary coverage without public network use.
7. Added streaming upload size-boundary coverage using chunked `Readable` input.
8. Added an explicit Windows packaging CI dispatch gate and recorded clean-source offline-install evidence.

## Remaining required gates

- Complete P0 HTTPS redirect and full protocol/cancellation matrix.
- Register initial processing snapshot/report/export artifacts and cover all artifact corruption/restart scenarios.
- Complete upload abort, disk failure, lifecycle, concurrent, and Windows filename matrix.
- Complete source snapshot installation with a complete offline store or permitted network.
- Add determinism three-run, input order, timezone/locale, and build reproducibility evidence.
- Build and smoke-test NSIS/Portable with a verified project icon and package-content checks.
- Generate complete manifest/provenance/SBOM/license evidence and vulnerability status.
- Finish operations/security/release documentation and run the final sequential verification matrix.

Until those gates close, P1 must remain FAIL.
