/**
 * release-pipeline.ts — F-002: Single-build release orchestrator
 *
 * Single entry point for the entire release process:
 *   1. Freeze source identity
 *   2. Frozen install → typecheck → lint → build → test → manifest → ZIP → attest
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildBuildIdentity, type BuildIdentity } from './build-identity.js';
import { createCommandRunner, runCommand, writeCommandResults, type CommandRunner } from './command-result.js';
import { generateManifest, verifyManifest, writeManifestTxt, writeSha256Sums } from './manifest.js';

export interface PipelineOptions {
  /** Output directory for audit evidence */
  auditDir?: string;
  /** Output directory for the ZIP later */
  outDir?: string;
  /** Allow dirty worktree (marks non-release) */
  allowDirty?: boolean;
  /** Skip pnpm install (use frozen lockfile) */
  skipInstall?: boolean;
  /** Project root */
  projectRoot?: string;
  /** CI run ID if running in CI */
  ciRunId?: string;
  /** CI workflow name */
  ciWorkflow?: string;
  /** CI actor */
  ciActor?: string;
}

export interface PipelineResult {
  success: boolean;
  buildIdentity: BuildIdentity;
  commandRunner: CommandRunner;
  errors: string[];
}

function safeExec(cmd: string, cwd: string): string {
  try {
    return execSync(cmd, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * Run the full release pipeline.
 */
export async function runReleasePipeline(
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const root = options.projectRoot ?? process.cwd();
  const auditDir = resolve(root, options.auditDir ?? 'audit-evidence');
  const startedAt = new Date().toISOString();

  const errors: string[] = [];

  // ── Step 0: Build identity (frozen before anything runs) ──
  const buildIdentity = await buildBuildIdentity({
    allowDirty: options.allowDirty,
    startedAt,
    projectRoot: root,
    ciRunId: options.ciRunId,
    ciWorkflow: options.ciWorkflow,
    ciActor: options.ciActor,
  });

  mkdirSync(auditDir, { recursive: true });

  // Release mode: dirty = fail
  if (buildIdentity.git.dirty && !options.allowDirty) {
    errors.push('Working tree is dirty. Use --allow-dirty for development builds.');
    const runner = createCommandRunner(buildIdentity.buildId, join(auditDir, 'logs'));
    writeBuildIdentity(buildIdentity, auditDir);
    writeCommandResults(runner, join(auditDir, 'command-results.jsonl'));
    return { success: false, buildIdentity, commandRunner: runner, errors };
  }

  const runner = createCommandRunner(buildIdentity.buildId, join(auditDir, 'logs'));

  // ── Step 1: Frozen install ──
  runCommand(runner, {
    label: 'install',
    cmd: 'pnpm',
    args: ['install', '--frozen-lockfile'],
    cwd: root,
    allowFailure: true,
  });
  const installResult = runner.results[runner.results.length - 1];
  if (installResult.status !== 'PASS') {
    errors.push(`pnpm install --frozen-lockfile failed (exit ${installResult.exitCode})`);
  }

  // ── Step 2: Typecheck ──
  runCommand(runner, { label: 'typecheck', cmd: 'pnpm', args: ['typecheck'], cwd: root, allowFailure: true });
  if (lastStatus(runner) !== 'PASS') errors.push('typecheck failed');

  // ── Step 3: Web typecheck ──
  runCommand(runner, { label: 'web-typecheck', cmd: 'pnpm', args: ['web:typecheck'], cwd: root, allowFailure: true });
  if (lastStatus(runner) !== 'PASS') errors.push('web typecheck failed');

  // ── Step 4: Lint ──
  runCommand(runner, { label: 'lint', cmd: 'pnpm', args: ['lint'], cwd: root, allowFailure: true });
  if (lastStatus(runner) !== 'PASS') errors.push('lint failed');

  // ── Step 5: Build (tsc) ──
  runCommand(runner, { label: 'build', cmd: 'pnpm', args: ['build'], cwd: root, allowFailure: true });
  if (lastStatus(runner) !== 'PASS') errors.push('build failed');

  // ── Step 6: Web build (vite) ──
  runCommand(runner, { label: 'web-build', cmd: 'pnpm', args: ['web:build'], cwd: root, allowFailure: true });
  if (lastStatus(runner) !== 'PASS') errors.push('web build failed');

  // ── Step 7: Tests ──
  runCommand(runner, { label: 'test', cmd: 'pnpm', args: ['test'], cwd: root, allowFailure: true });
  if (lastStatus(runner) !== 'PASS') errors.push('tests failed');

  // ── Step 8: Generate manifest for audit-evidence and dist dirs ──
  const manifestEntries: { path: string; entries: import('./manifest.js').ManifestEntry[] }[] = [];

  // Manifest for audit-evidence itself (skip self-referential manifest/sha256 files)
  const manifestSkipFiles = ['audit-evidence-manifest.txt', 'audit-evidence-sha256.txt'];
  const auditManifest = generateManifest(auditDir, ['logs'], manifestSkipFiles);
  manifestEntries.push({ path: 'audit-evidence', entries: auditManifest });

  // Manifest for dist/
  const distPath = join(root, 'dist');
  if (existsSync(distPath)) {
    const distManifest = generateManifest(distPath);
    manifestEntries.push({ path: 'dist', entries: distManifest });
  }

  // Manifest for dist-web/
  const distWebPath = join(root, 'dist-web');
  if (existsSync(distWebPath)) {
    const dwManifest = generateManifest(distWebPath);
    manifestEntries.push({ path: 'dist-web', entries: dwManifest });
  }

  // Write manifests
  writeManifestTxt(auditManifest, join(auditDir, 'audit-evidence-manifest.txt'));
  writeSha256Sums(auditManifest, join(auditDir, 'audit-evidence-sha256.txt'));

  // ── Step 9: Write provenance ──
  const finishedAt = new Date().toISOString();
  buildIdentity.timing.finishedAt = finishedAt;
  writeBuildIdentity(buildIdentity, auditDir);

  // ── Step 10: Write command results ──
  writeCommandResults(runner, join(auditDir, 'command-results.jsonl'));

  // ── Step 11: Generate packaging report ──
  writePackagingReport(buildIdentity, runner, errors, auditDir);

  // ── Step 12: Verify own attestation ──
  const verifyErrors = verifySelfConsistency(buildIdentity, runner, auditDir);
  errors.push(...verifyErrors);

  const success = errors.length === 0;
  return { success, buildIdentity, commandRunner: runner, errors };
}

function lastStatus(runner: CommandRunner): string {
  return runner.results[runner.results.length - 1]?.status ?? 'NOT_RUN';
}

function writeBuildIdentity(id: BuildIdentity, auditDir: string): void {
  writeFileSync(join(auditDir, 'build-provenance.json'), JSON.stringify(id, null, 2) + '\n');
}

function writePackagingReport(
  id: BuildIdentity,
  runner: CommandRunner,
  errors: string[],
  auditDir: string,
): void {
  const lines: string[] = [];
  lines.push('# Packaging Report');
  lines.push('');
  lines.push(`**Build ID**: ${id.buildId}`);
  lines.push(`**Date**: ${id.timing.startedAt}`);
  lines.push(`**Version**: ${id.projectVersion}`);
  lines.push(`**Git commit**: ${id.git.commit}`);
  lines.push(`**Git branch**: ${id.git.branch}`);
  lines.push(`**Dirty**: ${id.git.dirty}`);
  lines.push(`**Node**: ${id.environment.nodeVersion}`);
  lines.push(`**pnpm**: ${id.environment.pnpmVersion}`);
  lines.push(`**OS**: ${id.environment.os} ${id.environment.osRelease}`);
  lines.push('');
  lines.push('## Command results');
  lines.push('');
  lines.push('| # | Command | Status | Exit | Duration |');
  lines.push('|---|---------|--------|------|----------|');
  for (const r of runner.results) {
    const icon = r.status === 'PASS' ? '✅' : r.status === 'FAILED' ? '❌' : '⏭️';
    lines.push(`| ${r.seq} | ${icon} ${r.commandLabel} | ${r.status} | ${r.exitCode ?? '-'} | ${r.durationMs}ms |`);
  }
  lines.push('');
  if (errors.length > 0) {
    lines.push('## Errors');
    for (const e of errors) lines.push(`- ❌ ${e}`);
    lines.push('');
    lines.push('**Release READY**: NO');
  } else {
    lines.push('**Release READY**: YES');
  }
  writeFileSync(join(auditDir, 'PACKAGING_REPORT.md'), lines.join('\n') + '\n');
}

function verifySelfConsistency(
  id: BuildIdentity,
  runner: CommandRunner,
  auditDir: string,
): string[] {
  const errors: string[] = [];

  // 1. Verify no NOT_RUN commands are treated as PASS
  for (const r of runner.results) {
    if (r.status === 'NOT_RUN') {
      errors.push(`NOT_RUN command "${r.commandLabel}" must not be treated as PASS`);
    }
  }

  // 2. Verify provenance has required fields
  const schemaErrors = validateBuildIdentity(id, 'build-identity.ts');
  for (const e of schemaErrors) errors.push(`Provenance schema error: ${e}`);

  // 3. Verify command-results.jsonl references the same buildId
  const resultsPath = join(auditDir, 'command-results.jsonl');
  try {
    const content = readFileSync(resultsPath, 'utf-8');
    for (const line of content.trim().split('\n')) {
      const parsed = JSON.parse(line);
      if (parsed.buildId !== id.buildId) {
        errors.push(`buildId mismatch in command-results.jsonl: expected ${id.buildId}, got ${parsed.buildId}`);
      }
    }
  } catch {
    errors.push('command-results.jsonl not readable');
  }

  return errors;
}

// Re-export validateBuildIdentity for use here
function validateBuildIdentity(id: BuildIdentity, _source: string): string[] {
  const errs: string[] = [];
  if (!id.buildId) errs.push('buildId missing');
  if (!id.schemaVersion) errs.push('schemaVersion missing');
  if (!id.git?.commit) errs.push('git.commit missing');
  if (!id.timing?.startedAt) errs.push('timing.startedAt missing');
  if (!id.files?.packageJsonSha256) errs.push('files.packageJsonSha256 missing');
  if (typeof id.git?.dirty !== 'boolean') errs.push('git.dirty must be boolean');
  return errs;
}
