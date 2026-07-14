/**
 * verify.ts — F-002: Standalone provenance verification
 *
 * Verifies an audit-evidence directory against its build-provenance.json,
 * command-results.jsonl, manifest, and SHA256SUMS.
 * Can be called as a library or via the CLI.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateManifest, verifyManifest, type ManifestEntry } from './manifest.js';
import type { BuildIdentity } from './build-identity.js';

export interface VerifyReport {
  passed: boolean;
  checks: VerifyCheck[];
}

export interface VerifyCheck {
  name: string;
  passed: boolean;
  detail: string;
}

/**
 * Verify an audit-evidence directory.
 */
export function verifyAuditEvidence(auditDir: string): VerifyReport {
  const checks: VerifyCheck[] = [];

  // Paths
  const provenancePath = join(auditDir, 'build-provenance.json');
  const resultsPath = join(auditDir, 'command-results.jsonl');
  const manifestPath = join(auditDir, 'audit-evidence-manifest.txt');
  const sha256Path = join(auditDir, 'audit-evidence-sha256.txt');
  const reportPath = join(auditDir, 'PACKAGING_REPORT.md');

  // 1. Check required files exist
  checks.push(checkFile('build-provenance.json', provenancePath));
  checks.push(checkFile('command-results.jsonl', resultsPath));
  checks.push(checkFile('audit-evidence-manifest.txt', manifestPath));
  checks.push(checkFile('audit-evidence-sha256.txt', sha256Path));
  checks.push(checkFile('PACKAGING_REPORT.md', reportPath));

  if (!existsSync(provenancePath)) return finalize(checks);

  // 2. Parse and validate provenance
  let provenance: BuildIdentity;
  try {
    provenance = JSON.parse(readFileSync(provenancePath, 'utf-8')) as BuildIdentity;
    checks.push({ name: 'provenance-valid-json', passed: true, detail: 'build-provenance.json is valid JSON' });
  } catch (e) {
    checks.push({ name: 'provenance-valid-json', passed: false, detail: `Invalid JSON: ${e}` });
    return finalize(checks);
  }

  // 3. Validate provenance schema
  checks.push(checkSchema(provenance));

  // 4. Verify package.json hash
  const pkgPath = join(auditDir, '..', 'package.json');
  if (existsSync(pkgPath)) {
    const actualHash = sha256Of(pkgPath);
    const match = actualHash === provenance.files.packageJsonSha256;
    checks.push({
      name: 'package-json-hash',
      passed: match,
      detail: match
        ? `package.json SHA-256 matches: ${actualHash.slice(0, 16)}...`
        : `package.json SHA-256 mismatch: expected ${provenance.files.packageJsonSha256.slice(0, 16)}..., got ${actualHash.slice(0, 16)}...`,
    });
  }

  // 5. Verify lockfile hash
  const lockPath = join(auditDir, '..', 'pnpm-lock.yaml');
  if (existsSync(lockPath)) {
    const actualHash = sha256Of(lockPath);
    const match = actualHash === provenance.files.lockfileSha256;
    checks.push({
      name: 'lockfile-hash',
      passed: match,
      detail: match
        ? `pnpm-lock.yaml SHA-256 matches: ${actualHash.slice(0, 16)}...`
        : `pnpm-lock.yaml SHA-256 mismatch`,
    });
  }

  // 6. Verify command results
  if (existsSync(resultsPath)) {
    try {
      const lines = readFileSync(resultsPath, 'utf-8').trim().split('\n').filter(Boolean);
      let allMatch = true;
      let notRunCount = 0;
      let failCount = 0;

      for (const line of lines) {
        const r = JSON.parse(line);
        if (r.buildId !== provenance.buildId) allMatch = false;
        if (r.status === 'NOT_RUN') notRunCount++;
        if (r.status === 'FAILED') failCount++;
      }

      checks.push({
        name: 'command-results-build-id',
        passed: allMatch,
        detail: allMatch
          ? `All ${lines.length} commands share build ID ${provenance.buildId.slice(0, 20)}...`
          : 'Command results have mismatched build IDs',
      });

      if (notRunCount > 0) {
        checks.push({
          name: 'no-not-run-commands',
          passed: false,
          detail: `${notRunCount} command(s) marked NOT_RUN`,
        });
      }

      if (failCount > 0) {
        checks.push({
          name: 'no-failed-commands',
          passed: false,
          detail: `${failCount} command(s) failed`,
        });
      }
    } catch {
      checks.push({ name: 'command-results-parse', passed: false, detail: 'Cannot parse command-results.jsonl' });
    }
  }

  // 7. Verify audit-evidence manifest
  if (existsSync(manifestPath)) {
    try {
      const manifest = parseManifest(manifestPath);
      const verifyErrors = verifyManifest(auditDir, manifest);
      checks.push({
        name: 'audit-evidence-manifest',
        passed: verifyErrors.length === 0,
        detail: verifyErrors.length === 0
          ? `All ${manifest.length} manifest entries verified`
          : `Manifest errors: ${verifyErrors.join('; ')}`,
      });
    } catch {
      checks.push({ name: 'audit-evidence-manifest', passed: false, detail: 'Cannot parse manifest file' });
    }
  }

  // 8. Check release readiness
  const isRelease = !provenance.nonRelease;
  checks.push({
    name: 'release-status',
    passed: isRelease,
    detail: isRelease ? 'Release build (no dirty tree)' : 'Non-release build (--allow-dirty or dirty tree)',
  });

  return finalize(checks);
}

function checkFile(name: string, path: string): VerifyCheck {
  return {
    name: `file-exists-${name}`,
    passed: existsSync(path),
    detail: existsSync(path) ? `${name} exists` : `${name} is missing`,
  };
}

function checkSchema(p: BuildIdentity): VerifyCheck {
  const errs: string[] = [];
  if (!p.schemaVersion) errs.push('schemaVersion missing');
  if (!p.buildId) errs.push('buildId missing');
  if (!p.projectName) errs.push('projectName missing');
  if (!p.projectVersion) errs.push('projectVersion missing');
  if (!p.git?.commit) errs.push('git.commit missing');
  if (typeof p.git?.dirty !== 'boolean') errs.push('git.dirty must be boolean');
  if (!p.files?.packageJsonSha256) errs.push('files.packageJsonSha256 missing');
  if (!p.files?.lockfileSha256) errs.push('files.lockfileSha256 missing');
  if (!p.timing?.startedAt) errs.push('timing.startedAt missing');
  if (!p.timing?.finishedAt) errs.push('timing.finishedAt missing');
  return {
    name: 'provenance-schema',
    passed: errs.length === 0,
    detail: errs.length === 0 ? 'All required fields present' : errs.join('; '),
  };
}

function parseManifest(path: string): ManifestEntry[] {
  const text = readFileSync(path, 'utf-8');
  return text.trim().split('\n').filter(Boolean).map(line => {
    const parts = line.split(/\s{2,}/);
    if (parts.length < 3) throw new Error(`Invalid manifest line: ${line}`);
    return { sha256: parts[0], size: parseInt(parts[1], 10), path: parts.slice(2).join('  ') };
  });
}

function sha256Of(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function finalize(checks: VerifyCheck[]): VerifyReport {
  return { passed: checks.every(c => c.passed), checks };
}
