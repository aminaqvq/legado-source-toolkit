/**
 * build-identity.ts — F-002: Build Identity
 *
 * Generates a unique, reproducible build identity that binds source code,
 * dependency lock, environment info, and CI context into one attestable token.
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { VERSION } from '../constants/version.js';

// ── Schema ──

export interface BuildIdentity {
  schemaVersion: '1.0';
  projectName: string;
  projectVersion: string;
  buildId: string;
  git: {
    commit: string;
    treeHash: string;
    branch: string;
    dirty: boolean;
    dirtyDiffHash?: string;
  };
  files: {
    packageJsonSha256: string;
    lockfileSha256: string;
    sourceTreeSha256: string;
    untrackedFileCount: number;
    untrackedFiles: Array<{ path: string; sha256: string }>;
  };
  environment: {
    nodeVersion: string;
    pnpmVersion: string;
    os: string;
    osRelease: string;
    arch: string;
  };
  timing: {
    startedAt: string;
    finishedAt: string;
  };
  ci?: {
    runId?: string;
    workflow?: string;
    actor?: string;
  };
  nonRelease?: boolean;
}

// ── Helpers ──

function sha256Of(filePath: string): string {
  const raw = readFileSync(filePath);
  return createHash('sha256').update(raw).digest('hex');
}

function getPnpmVersion(): string {
  try {
    return execSync('pnpm --version', { encoding: 'utf-8' }).trim();
  } catch {
    return 'unknown';
  }
}

function collectUntrackedFiles(root: string): Array<{ path: string; sha256: string }> {
  try {
    const output = execSync('git ls-files --others --exclude-standard -z', { cwd: root, encoding: 'utf-8', maxBuffer: 100 * 1024 * 1024 });
    return output.split('\0').filter(Boolean).sort().flatMap(rel => {
      const fullPath = resolve(root, rel);
      if (relative(root, fullPath).startsWith('..') || !statSync(fullPath).isFile()) return [];
      return [{ path: rel.replace(/\\/g, '/'), sha256: sha256Of(fullPath) }];
    });
  } catch {
    return [];
  }
}

function computeSourceTreeSha256(commit: string, treeHash: string, dirtyDiffHash: string | undefined, untrackedFiles: Array<{ path: string; sha256: string }>): string {
  const source = [commit, treeHash, dirtyDiffHash ?? '', ...untrackedFiles.map(file => `${file.path}\0${file.sha256}`)].join('\n');
  return createHash('sha256').update(source).digest('hex');
}

// ── Builder ──

export interface BuildIdentityOptions {
  allowDirty?: boolean;
  startedAt?: string;
  finishedAt?: string;
  projectRoot?: string;
  ciRunId?: string;
  ciWorkflow?: string;
  ciActor?: string;
}

export async function buildBuildIdentity(
  options: BuildIdentityOptions = {},
): Promise<BuildIdentity> {
  const root = options.projectRoot ?? process.cwd();

  // Git info
  let commit: string;
  let treeHash: string;
  let branch: string;
  let dirty: boolean;
  let dirtyDiffHash: string | undefined;

  try {
    commit = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf-8' }).trim();
    treeHash = execSync('git rev-parse HEAD:src', { cwd: root, encoding: 'utf-8' }).trim();
    branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: root, encoding: 'utf-8' }).trim();
    const status = execSync('git status --porcelain', { cwd: root, encoding: 'utf-8' });
    dirty = status.trim().length > 0;
    if (dirty) {
      const diff = execSync('git diff --binary HEAD', { cwd: root, encoding: 'utf-8', maxBuffer: 100 * 1024 * 1024 });
      dirtyDiffHash = diff ? createHash('sha256').update(diff).digest('hex') : '';
    }
  } catch {
    commit = 'unknown';
    treeHash = 'unknown';
    branch = 'unknown';
    dirty = false;
  }

  // File hashes
  const pkgJsonPath = join(root, 'package.json');
  const lockPath = join(root, 'pnpm-lock.yaml');

  let packageJsonSha256: string;
  let lockfileSha256: string;
  try {
    packageJsonSha256 = sha256Of(pkgJsonPath);
  } catch {
    packageJsonSha256 = 'unreadable';
  }
  try {
    lockfileSha256 = sha256Of(lockPath);
  } catch {
    lockfileSha256 = 'unreadable';
  }

  const untrackedFiles = collectUntrackedFiles(root);
  const sourceTreeSha256 = computeSourceTreeSha256(commit, treeHash, dirtyDiffHash, untrackedFiles);

  // Build ID: git-commit + timestamp entropy
  const now = new Date();
  const entropy = now.getTime().toString(16);
  const buildId = `ls-tk-${commit.slice(0, 12)}-${entropy}`;

  // Timing
  const startedAt = options.startedAt ?? now.toISOString();
  const finishedAt = options.finishedAt ?? now.toISOString();

  const identity: BuildIdentity = {
    schemaVersion: '1.0',
    projectName: 'legado-source-toolkit',
    projectVersion: VERSION,
    buildId,
    git: { commit, treeHash, branch, dirty, dirtyDiffHash },
    files: { packageJsonSha256, lockfileSha256, sourceTreeSha256, untrackedFileCount: untrackedFiles.length, untrackedFiles },
    environment: {
      nodeVersion: process.version,
      pnpmVersion: getPnpmVersion(),
      os: platform(),
      osRelease: release(),
      arch: arch(),
    },
    timing: { startedAt, finishedAt },
    // A dirty build is never a formal release, including development builds that are allowed to run.
  };

  if (dirty) identity.nonRelease = true;

  if (options.ciRunId || options.ciWorkflow) {
    identity.ci = {};
    if (options.ciRunId) identity.ci.runId = options.ciRunId;
    if (options.ciWorkflow) identity.ci.workflow = options.ciWorkflow;
    if (options.ciActor) identity.ci.actor = options.ciActor;
  }

  return identity;
}

/**
 * Validate a BuildIdentity object schema.
 * Returns empty array if valid, or list of error messages.
 */
export function validateBuildIdentity(id: unknown): string[] {
  const errors: string[] = [];
  if (!id || typeof id !== 'object') { errors.push('BuildIdentity is not an object'); return errors; }
  const o = id as Record<string, unknown>;
  if (o.schemaVersion !== '1.0') errors.push('schemaVersion must be "1.0"');
  if (!o.buildId || typeof o.buildId !== 'string') errors.push('buildId must be a string');
  if (!o.projectName) errors.push('projectName is required');
  if (!o.projectVersion) errors.push('projectVersion is required');
  if (!o.git || typeof o.git !== 'object') errors.push('git object is required');
  else {
    const g = o.git as Record<string, unknown>;
    if (!g.commit) errors.push('git.commit is required');
    if (typeof g.dirty !== 'boolean') errors.push('git.dirty must be boolean');
  }
  if (!o.files || typeof o.files !== 'object') errors.push('files object is required');
  else {
    const f = o.files as Record<string, unknown>;
    if (!f.packageJsonSha256) errors.push('files.packageJsonSha256 is required');
    if (!f.lockfileSha256) errors.push('files.lockfileSha256 is required');
    if (!f.sourceTreeSha256) errors.push('files.sourceTreeSha256 is required');
    if (!Array.isArray(f.untrackedFiles)) errors.push('files.untrackedFiles is required');
  }
  if (!o.timing || typeof o.timing !== 'object') errors.push('timing object is required');
  return errors;
}
