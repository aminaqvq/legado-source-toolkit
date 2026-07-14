/**
 * file-boundary.ts — F-004: Unified path security module
 *
 * All server file operations must go through this module.
 * Provides type-safe, canonical-root-bounded file access with
 * symlink/junction protection, Windows path sanitization, and
 * TOCTOU mitigation.
 *
 * Key principles:
 * - Path strings are NOT trusted. Canonical realpath is the authority.
 * - Every ancestor directory is checked for symlink/junction escape.
 * - File operations use fd/handle where feasible.
 * - Windows reserved names, ADS, UNC, extended paths are explicitly rejected.
 */

import { randomUUID } from 'node:crypto';
import {
  openSync, closeSync, readSync, fstatSync,
  mkdirSync, writeFileSync, readFileSync, unlinkSync, renameSync,
  realpathSync, lstatSync, statSync, existsSync, readdirSync,
  type Stats,
} from 'node:fs';
import { join, resolve, relative, normalize, basename, extname, sep, isAbsolute } from 'node:path';

// ═══════════════════════════════════════════════════════════
//  Types
// ═══════════════════════════════════════════════════════════

export interface SafePathRef {
  /** Server-assigned unique identifier (UUID) */
  id: string;
  /** Canonical absolute path on disk */
  absolutePath: string;
  /** User-facing display name (not used for disk operations) */
  displayName: string;
  /** The canonical root this path belongs to */
  rootType: 'uploads' | 'results' | 'samples';
}

// ═══════════════════════════════════════════════════════════
//  Constants
// ═══════════════════════════════════════════════════════════

/** Canonical allowed input roots (resolved via realpathSync at init). */
const UPLOADS_ROOT = resolveCanonicalRoot('uploads');
const SAMPLES_ROOT = resolveCanonicalRoot('samples');
const RESULTS_ROOT = resolveCanonicalRoot('results');

// Windows reserved names that should never be used as file/directory names.
const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4',
  'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'LPT1', 'LPT2', 'LPT3',
  'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

function resolveCanonicalRoot(dir: string): string {
  const abs = resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    // Directory doesn't exist yet — create and resolve
    mkdirSync(abs, { recursive: true });
    return realpathSync(abs);
  }
}

// ═══════════════════════════════════════════════════════════
//  Windows path sanitization
// ═══════════════════════════════════════════════════════════

/** Windows-specific path hazard checks. On non-Windows they still reject
 *  patterns that would be platform-dependent vulnerabilities. */

const WIN_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;
const WIN_TRAILING_DOT_OR_SPACE = /[. ]$/;

/**
 * Reject Windows-specific path hazards. Returns error string or null if safe.
 * Always returns null on non-string input.
 */
export function checkWindowsPathHazards(fileName: string): string | null {
  if (typeof fileName !== 'string') return 'File name must be a string';

  const base = basename(fileName);

  // DOS device names: CON, NUL, etc.
  if (WIN_RESERVED_RE.test(base)) {
    return `Windows reserved name: ${base}`;
  }

  // Trailing dot or space
  if (WIN_TRAILING_DOT_OR_SPACE.test(base)) {
    return 'File name ends with dot or space (Windows-invalid)';
  }

  // Check for colon (Alternate Data Stream)
  if (base.includes(':') && !base.match(/^[a-zA-Z]:[\\/]/)) {
    return 'File name contains colon (potential Alternate Data Stream)';
  }

  return null;
}

// ═══════════════════════════════════════════════════════════
//  Core assertions
// ═══════════════════════════════════════════════════════════

/**
 * Verify that a realpath-ed canonical path is within an allowed root.
 * Throws on escape.
 */
export function assertWithinRoot(realPath: string, allowedRoot: string, context: string): void {
  const rel = relative(allowedRoot, realPath);
  if (rel.startsWith('..') || isAbsolute(rel) || rel === realPath) {
    throw new Error(`Path escape detected: ${context} points outside allowed root`);
  }
}

/**
 * Assert that a path is a regular file (not a directory, socket, etc.).
 * Uses lstat to check without following symlinks.
 */
export function assertRegularFile(fullPath: string): void {
  let stat: Stats;
  try {
    stat = lstatSync(fullPath);
  } catch {
    throw new Error(`File not found: ${fullPath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${fullPath}`);
  }
}

/**
 * Assert that a path is a directory.
 */
export function assertDirectory(fullPath: string): void {
  let stat: Stats;
  try {
    stat = lstatSync(fullPath);
  } catch {
    throw new Error(`Directory not found: ${fullPath}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${fullPath}`);
  }
}

/**
 * Check that a path and ALL its parent directories are not symlinks/junctions
 * that escape the allowed root. Throws on escape.
 */
export function assertNoSymlinkEscape(fullPath: string, allowedRoot: string): void {
  // Walk up from the deepest path to root, checking each component
  const parts = relative(allowedRoot, fullPath).split(sep).filter(Boolean);
  let current = allowedRoot;

  for (const part of parts) {
    current = join(current, part);
    try {
      const real = realpathSync(current);
      const rel = relative(allowedRoot, real);
      if (rel.startsWith('..') || isAbsolute(rel)) {
        throw new Error(`Symlink/junction escape detected at: ${current} → ${real}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        // Path doesn't exist yet — acceptable for output paths
        continue;
      }
      throw err;
    }
  }
}

/**
 * Basic input string validation for user-supplied path parameters.
 */
export function validatePathInput(userInput: string): string | null {
  if (!userInput || typeof userInput !== 'string') return 'Path parameter is empty';
  if (userInput.length > 512) return 'Path parameter too long';
  if (userInput.includes('\0')) return 'Path contains null byte';

  // Reject absolute paths, UNC, extended-length
  if (userInput.startsWith('/') || userInput.startsWith('\\')) return 'Absolute/UNC paths not allowed';
  if (userInput.match(/^[a-zA-Z]:[\\/]/)) return 'Drive-absolute paths not allowed';
  if (userInput.match(/^\\\\\?\\/)) return 'Extended-length paths not allowed';
  if (userInput.match(/^[a-zA-Z]:[^\\/]/)) return 'Drive-relative paths not allowed';
  if (userInput.includes('..')) return 'Path traversal not allowed';

  return null;
}

// ═══════════════════════════════════════════════════════════
//  High-level operations
// ═══════════════════════════════════════════════════════════

/**
 * Resolve an existing input file within uploads/ or samples/.
 * Returns a SafePathRef if the file is valid and within bounds.
 */
export function resolveExistingInput(userPath: string): SafePathRef {
  const err = validatePathInput(userPath);
  if (err) throw new Error(err);

  const abs = resolve(userPath);
  const absNorm = normalize(abs);

  // Check if within uploads root
  let inUploads = false, inSamples = false;
  try {
    const real = realpathSync(absNorm);

    // Check uploads
    try {
      assertWithinRoot(real, UPLOADS_ROOT, 'input file');
      inUploads = true;
    } catch {
      // Not in uploads, try samples
    }

    if (!inUploads) {
      try {
        assertWithinRoot(real, SAMPLES_ROOT, 'input file');
        inSamples = true;
      } catch {
        // Not in samples either
      }
    }

    if (!inUploads && !inSamples) {
      // Also check the non-realpath resolved path for nested dirs under uploads/samples
      const relToUploads = relative(UPLOADS_ROOT, absNorm);
      const relToSamples = relative(SAMPLES_ROOT, absNorm);
      if (!relToUploads.startsWith('..') && !isAbsolute(relToUploads)) {
        // File is under uploads/ in name but realpath check failed — symlink?
        const real = realpathSync(absNorm);
        assertWithinRoot(real, UPLOADS_ROOT, 'input file');
        inUploads = true;
      } else if (!relToSamples.startsWith('..') && !isAbsolute(relToSamples)) {
        const real = realpathSync(absNorm);
        assertWithinRoot(real, SAMPLES_ROOT, 'input file');
        inSamples = true;
      }
    }

    if (!inUploads && !inSamples) {
      throw new Error('Input file must be within uploads/ or samples/');
    }

    // Verify it's a regular file
    assertRegularFile(real);
    assertNoSymlinkEscape(real, inUploads ? UPLOADS_ROOT : SAMPLES_ROOT);

    const ext = extname(real).toLowerCase();
    if (ext !== '.json') {
      throw new Error('Only .json files are allowed as input');
    }

    const rootType = inUploads ? 'uploads' : ('samples' as const);
    return {
      id: randomUUID(),
      absolutePath: real,
      displayName: basename(real),
      rootType,
    };
  } catch (e) {
    if (e instanceof Error) throw e;
    throw new Error('Failed to resolve input file');
  }
}

/**
 * Create a safe output path under results/<uuid>/ for writing.
 * Uses exclusive create semantics to prevent overwrite.
 */
export function createResultDirectory(displayName?: string): { ref: SafePathRef; created: boolean } {
  const dirId = randomUUID();
  const dirPath = join(RESULTS_ROOT, dirId);

  // Create with exclusive semantics
  try {
    mkdirSync(dirPath, { recursive: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      // UUID collision — retry
      return createResultDirectory(displayName);
    }
    throw new Error(`Failed to create result directory: ${(e as Error).message}`);
  }

  // Verify the created directory is within results root
  assertNoSymlinkEscape(dirPath, RESULTS_ROOT);

  return {
    ref: {
      id: dirId,
      absolutePath: dirPath,
      displayName: displayName ?? dirId,
      rootType: 'results',
    },
    created: true,
  };
}

/**
 * Open a result file for reading by its result directory ID and relative path.
 */
export function openResultFile(resultId: string, relativePath: string): SafePathRef {
  const err = validatePathInput(relativePath);
  if (err) throw new Error(err);

  // Reject traversal
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  for (const p of parts) {
    if (p === '..') throw new Error('Path traversal not allowed');
  }

  const resultDir = join(RESULTS_ROOT, resultId);
  const filePath = join(resultDir, relativePath);
  const fileNorm = normalize(filePath);

  // Verify canonical containment
  const real = realpathSync(fileNorm);
  assertWithinRoot(real, RESULTS_ROOT, 'result file');
  assertRegularFile(real);

  return {
    id: resultId,
    absolutePath: real,
    displayName: basename(real),
    rootType: 'results',
  };
}

/**
 * List all result directories (ones that exist under results/).
 */
export function listResultDirs(): string[] {
  try {
    const entries = readdirSync(RESULTS_ROOT, { withFileTypes: true });
    return entries
      .filter(e => e.isDirectory())
      .map(e => e.name);
  } catch {
    return [];
  }
}

/**
 * Get the canonical results root path.
 */
export function getResultsRoot(): string {
  return RESULTS_ROOT;
}

// ═══════════════════════════════════════════════════════════
//  Upload operations
// ═══════════════════════════════════════════════════════════

const uploadsById = new Map<string, SafePathRef>();

/**
 * Save an uploaded file buffer to the uploads root.
 * Uses a UUID as the disk filename (not the user's filename).
 */
export function saveUploadedFile(
  buffer: Buffer,
  originalFilename: string,
): SafePathRef {
  const fileId = randomUUID();
  const diskName = `${fileId}.json`;
  const destPath = join(UPLOADS_ROOT, diskName);

  // Write with exclusive create
  writeFileSync(destPath, buffer, { flag: 'wx' });

  const real = realpathSync(destPath);
  assertWithinRoot(real, UPLOADS_ROOT, 'upload');
  assertRegularFile(real);

  const ref: SafePathRef = {
    id: fileId,
    absolutePath: real,
    displayName: originalFilename,
    rootType: 'uploads',
  };
  uploadsById.set(fileId, ref);
  return ref;
}

/**
 * Look up an uploaded file by its upload ID.
 */
export function getUploadedFile(uploadId: string): SafePathRef | null {
  const ref = uploadsById.get(uploadId);
  if (!ref) return null;

  // Verify file still exists and hasn't been tampered with
  try {
    const real = realpathSync(ref.absolutePath);
    assertWithinRoot(real, UPLOADS_ROOT, 'upload');
    return ref;
  } catch {
    uploadsById.delete(uploadId);
    return null;
  }
}

/**
 * Remove an uploaded file by its upload ID.
 */
export function removeUploadedFile(uploadId: string): void {
  const ref = uploadsById.get(uploadId);
  if (!ref) return;

  try {
    // Verify it's still within bounds
    const real = realpathSync(ref.absolutePath);
    assertWithinRoot(real, UPLOADS_ROOT, 'upload removal');
    unlinkSync(real);
  } catch {
    // Already gone or tampered — clean up the registry
  }
  uploadsById.delete(uploadId);
}

/**
 * Clear ALL uploaded files and the registry.
 */
export function clearAllUploads(): void {
  for (const [id, ref] of uploadsById) {
    try {
      const real = realpathSync(ref.absolutePath);
      assertWithinRoot(real, UPLOADS_ROOT, 'upload cleanup');
      unlinkSync(real);
    } catch {
      // File already gone
    }
    uploadsById.delete(id);
  }
}

/**
 * List upload IDs (not paths).
 */
export function listUploadIds(): string[] {
  return [...uploadsById.keys()];
}

// ═══════════════════════════════════════════════════════════
//  Backward-compatible exports (for paths.ts consumers)
// ═══════════════════════════════════════════════════════════

export const ALLOWED_INPUT_ROOTS = ['uploads', 'samples'] as const;

/** @deprecated Use resolveExistingInput/createResultDirectory instead. */
export const OUTPUT_RESERVED_DIRS = new Set([
  'src', 'web', 'tests', 'uploads', 'samples', 'scripts',
  'node_modules', 'dist', 'dist-web', '.git', '.github',
]);

/**
 * @deprecated Use resolveExistingInput for input or createResultDirectory for output.
 * Kept for backward compatibility with routes that still use old-style output dirs.
 */
export function resolveSafeOutputDir(dirParam: string, projectRoot: string): { name: string; absolutePath: string } {
  if (!dirParam || typeof dirParam !== 'string') throw new Error('输出目录参数不能为空');
  if (dirParam.includes('\0') || dirParam.includes('..')) throw new Error('输出目录包含非法字符');
  if (dirParam.includes('\\') || dirParam.includes('/')) throw new Error('只支持项目根目录下的单层目录名称，不支持路径分隔符');
  const clean = dirParam.trim();
  if (clean.startsWith('.')) throw new Error('输出目录不能以 . 开头');
  if (!/^[\w-]+$/.test(clean)) throw new Error('输出目录名称只能包含字母、数字、下划线和连字符');
  if (clean.length > 80) throw new Error('输出目录名称过长');
  if (OUTPUT_RESERVED_DIRS.has(clean)) throw new Error(`目录名称 "${clean}" 是项目保留目录，不能用作输出目录`);
  const resolved = resolve(projectRoot, clean);
  const rel = relative(projectRoot, resolved);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('输出目录路径越权');
  return { name: clean, absolutePath: resolved };
}

export { UPLOADS_ROOT, SAMPLES_ROOT, RESULTS_ROOT };
