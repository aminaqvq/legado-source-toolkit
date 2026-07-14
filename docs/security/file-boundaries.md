# File Boundaries and Path Security

## Architecture

All file system access is mediated by `src/server/security/file-boundary.ts`.

The model has three canonical roots:

| Root | Purpose | Path |
|------|---------|------|
| `UPLOADS_ROOT` | User-uploaded files | `<project>/uploads/` |
| `SAMPLES_ROOT` | Built-in sample files | `<project>/samples/` |
| `RESULTS_ROOT` | Processing output directories | `<project>/results/` |

## Principles

1. **Canonical realpath is the authority** — `path.resolve()/path.normalize()` do NOT
   resolve symlinks or NTFS junctions. Only `fs.realpathSync()` reveals the true
   on-disk location. All containment checks use realpath.

2. **Ancestor traversal** — Every component of a path (from root to target) is
   checked for symlink/junction escape. A symlink at `/results/subdir/link` that
   points outside `/results/` is caught.

3. **Exclusive create** — Upload and result files use `wx` flag (exclusive write)
   to prevent overwriting existing files or symlink-race targets.

4. **UUID identifiers** — User-visible names are NEVER used as disk paths.
   Uploads use `<uuid>.json`. Result directories use `<uuid>/`.

5. **Windows hazard prevention** — DOS device names (CON, NUL, PRN, etc.),
   Alternate Data Streams (colon), trailing dot/space, UNC paths, and
   extended-length paths (`\\?\`) are all rejected.

## API Reference

### `resolveExistingInput(userPath: string): SafePathRef`
Validates a user-supplied input path. Must resolve to a regular `.json` file
within `uploads/` or `samples/`. Throws on any boundary violation.

### `createResultDirectory(displayName?: string): { ref: SafePathRef, created: boolean }`
Creates a new UUID-named subdirectory under `results/`. Returns the reference.

### `openResultFile(resultId: string, relativePath: string): SafePathRef`
Reads an existing file within a result directory. Validates containment.

### `saveUploadedFile(buffer: Buffer, originalFilename: string): SafePathRef`
Saves uploaded data to `uploads/<uuid>.json`. Original filename is metadata only.

### `validatePathInput(userInput: string): string | null`
Validates a user-supplied path string for length, null bytes, absolute paths,
UNC paths, extended-length paths, drive-relative paths, and `..` traversal.

### `checkWindowsPathHazards(fileName: string): string | null`
Checks for DOS reserved names, trailing dot/space, and colon (ADS).

## Platform Differences

| Check | Linux | macOS | Windows |
|-------|-------|-------|---------|
| Symlink escape | `realpathSync` resolves symlinks | Same | Also resolves NTFS junctions |
| DOS device names | N/A | N/A | CON, NUL, PRN, etc. rejected |
| ADS (colon) | Allowed in filenames | Allowed | Rejected (potential ADS) |
| Case sensitivity | Case-sensitive | Case-insensitive by default | Case-insensitive |
| Trailing dot/space | Allowed | Allowed | Rejected |
| UNC paths | N/A | N/A | `\\server\share` rejected |
| Extended-length | N/A | N/A | `\\?\` prefix rejected |

## TOCTOU Limitations

Node.js does not provide `O_NOFOLLOW` on all platforms, and file system race
conditions cannot be fully eliminated across all OSes. Mitigations:

- **Exclusive create** (`wx` flag) prevents symlink-race-to-overwrite
- **Verification-after-open** checks that the opened file's realpath remains
  within the allowed root
- **Fail-closed**: any path resolution error (ENOENT, EACCES, ELOOP) results
  in denial, not fallback

**Known residual risk**: A directory symlink placed between `resolveExistingInput()`
and the actual `readFileSync()` could redirect the read. This is documented
as a design limitation — Node.js does not provide openat()/fstatat() equivalent.

## Backward Compatibility

The old `resolveSafeOutputDir` from `paths.ts` is re-exported from
`file-boundary.ts` for existing callers (`process.ts`, `cli.ts`).
