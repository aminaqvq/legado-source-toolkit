/**
 * manifest.ts — F-002: File manifest + SHA-256 generation
 *
 * Generates a FILE_MANIFEST.txt listing all files in a directory with their
 * SHA-256 hashes, and a SHA256SUMS.txt in the standard format.
 * Verifies directory contents against a manifest.
 */

import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export interface ManifestEntry {
  path: string;       // Relative path (forward slash)
  size: number;
  sha256: string;
}

/**
 * Generate a recursive file manifest.
 * Skips directories matching skipDirs patterns.
 */
export function generateManifest(
  dir: string,
  skipDirs: string[] = ['.git', 'node_modules', 'dist', 'dist-web', 'coverage'],
  skipFiles: string[] = [],
): ManifestEntry[] {
  const entries: ManifestEntry[] = [];
  const skipFileSet = new Set(skipFiles);
  collectFiles(dir, dir, entries, new Set(skipDirs), skipFileSet);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

function collectFiles(
  baseDir: string,
  currentDir: string,
  entries: ManifestEntry[],
  skipDirs: Set<string>,
  skipFiles: Set<string>,
): void {
  let names: string[];
  try {
    names = readdirSync(currentDir);
  } catch {
    return;
  }

  for (const name of names) {
    const fullPath = join(currentDir, name);
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      if (skipDirs.has(name)) continue;
      collectFiles(baseDir, fullPath, entries, skipDirs, skipFiles);
    } else if (stat.isFile()) {
      const relPath = relative(baseDir, fullPath).replace(/\\/g, '/');
      // Prevent path traversal in manifest
      if (relPath.startsWith('..')) continue;
      if (relPath.includes('../')) continue;
      entries.push({ path: relPath, size: stat.size, sha256: sha256File(fullPath) });
    }
  }
}

function sha256File(filePath: string): string {
  const data = readFileSync(filePath);
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Write manifest to FILE_MANIFEST.txt format:
 *   sha256  size  path
 */
export function writeManifestTxt(entries: ManifestEntry[], outputPath: string): void {
  const lines = entries.map(e => `${e.sha256}  ${e.size}  ${e.path}`);
  writeFileSync(outputPath, lines.join('\n') + '\n');
}

/**
 * Write SHA256SUMS.txt in standard format:
 *   sha256  path
 */
export function writeSha256Sums(entries: ManifestEntry[], outputPath: string): void {
  const lines = entries.map(e => `${e.sha256}  ${e.path}`);
  writeFileSync(outputPath, lines.join('\n') + '\n');
}

/**
 * Verify a directory against a manifest.
 * Returns list of discrepancy messages (empty = valid).
 */
export function verifyManifest(
  dir: string,
  entries: ManifestEntry[],
): string[] {
  const errors: string[] = [];

  for (const entry of entries) {
    const fullPath = resolve(dir, entry.path);
    let actual: ManifestEntry;
    try {
      const stat = statSync(fullPath);
      if (!stat.isFile()) {
        errors.push(`NOT_A_FILE: ${entry.path}`);
        continue;
      }
      const sha = sha256File(fullPath);
      actual = { path: entry.path, size: stat.size, sha256: sha };
    } catch {
      errors.push(`MISSING: ${entry.path}`);
      continue;
    }

    if (actual.sha256 !== entry.sha256) {
      errors.push(`HASH_MISMATCH: ${entry.path} (expected ${entry.sha256}, got ${actual.sha256})`);
    }
    if (actual.size !== entry.size) {
      errors.push(`SIZE_MISMATCH: ${entry.path} (expected ${entry.size}, got ${actual.size})`);
    }
  }

  // Check for extra files not in manifest
  const allFiles = generateManifest(dir);
  const manifestPaths = new Set(entries.map(e => e.path));
  for (const f of allFiles) {
    if (!manifestPaths.has(f.path)) {
      errors.push(`EXTRA_FILE: ${f.path}`);
    }
  }

  return errors;
}
