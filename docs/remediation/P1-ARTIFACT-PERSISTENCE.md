# P1 Artifact Persistence

## Implemented scope

`ArtifactRepository` is a workspace-scoped, allowlist-only JSON journal at `artifacts/index.json`. It records reexport artifact IDs only after `reexportFromSnapshot` has atomically renamed the completed export directory.

The persisted record contains only identity and integrity metadata: `artifactId`, optional `jobId`, artifact type, workspace-relative path, size, SHA-256, timestamps, snapshot/build/export references, media type, and safe display names. It deliberately excludes absolute paths, source payloads, URLs, headers, credentials, tokens, passwords, and private keys.

## Recovery and integrity

- Journal writes use temporary file, `fsync`, backup, and rename.
- Corrupt journals fail closed and do not guess paths.
- Restarting the app on the same `workspaceRoot` restores artifact IDs.
- `resolve()` rechecks workspace/symlink boundaries, regular-file status, size, and SHA-256. Missing files return `missing`; replaced files return `tampered`.
- Downloads use `GET /api/artifacts/:artifactId/download`; the old path-based `/api/download` remains only as a compatibility endpoint.

## Reexport integration

- `POST /api/jobs/:id/exports` and `POST /api/results/:dir/reexports` register each committed export artifact.
- Their returned artifact entries include `artifactId` and `downloadUrl`.
- `GET /api/jobs/:id/artifacts` lists artifacts tied to a recovered job.
- `GET /api/results/:dir/artifacts` lists artifacts tied to a safely resolved result directory.

## Evidence

- RED: `reports/p1-continuation/artifact-repository-red.log` confirms the repository did not exist before this implementation.
- GREEN: `reports/p1-continuation/artifact-repository-green.log` validates journal restart, missing/tampered detection, and neighboring corruption behavior.
- API/restart: `reports/p1-continuation/artifact-reexport-green.log` validates reexport registration, artifact download, and app restart recovery.
- Type safety: `reports/p1-continuation/artifact-typecheck.log`.

## Remaining P1 work

This increment does **not** yet register every initial processing report/snapshot artifact, backfill old export runs after a lost journal, or complete the broader P0 protocol, upload lifecycle, clean-room, determinism, Windows, and supply-chain gates. Those items must remain FAIL/NOT VERIFIED until independently implemented and verified.
