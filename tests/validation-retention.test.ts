import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildValidationSnapshot,
  createExportPreview,
  normalizeLegacyValidationStatus,
  readValidationSnapshot,
  resolveOutputScope,
  shouldIncludeByScope,
  writeValidationSnapshot,
} from '../src/core/validation-retention.js';

const statuses = ['verified', 'complex_unverified', 'unknown', 'hard_invalid'] as const;

describe('validation retention', () => {
  it('maps the three output scopes without mutating validation facts', () => {
    expect(statuses.filter(status => shouldIncludeByScope(status, 'verified-only'))).toEqual(['verified']);
    expect(statuses.filter(status => shouldIncludeByScope(status, 'recommended'))).toEqual(['verified', 'complex_unverified']);
    expect(statuses.filter(status => shouldIncludeByScope(status, 'maximum'))).toEqual(['verified', 'complex_unverified', 'unknown']);
  });

  it('maps legacy include flags centrally while explicit outputScope wins', () => {
    expect(resolveOutputScope({})).toBe('verified-only');
    expect(resolveOutputScope({ includeComplex: true })).toBe('recommended');
    expect(resolveOutputScope({ includeUnknown: true, includeComplex: false })).toBe('maximum');
    expect(resolveOutputScope({ outputScope: 'recommended', includeUnknown: true })).toBe('recommended');
  });

  it.each([
    ['timeout', [], 'unknown', 'NETWORK_TIMEOUT'],
    ['forbidden', [], 'unknown', 'HTTP_FORBIDDEN'],
    ['dead', [], 'unknown', 'CONNECTION_RESET'],
    ['needs_login', [], 'complex_unverified', 'REQUIRES_LOGIN'],
    ['complex_unverified', [], 'complex_unverified', 'UNSUPPORTED_JAVASCRIPT'],
    ['invalid', ['missing ruleSearch'], 'hard_invalid', 'BROKEN_REQUIRED_RULE'],
  ] as const)('migrates legacy %s conservatively', (legacy, reasons, status, primaryReason) => {
    expect(normalizeLegacyValidationStatus(legacy, reasons)).toMatchObject({ status, primaryReason });
  });

  it('keeps every source in a 4,000-source snapshot and scopes only its export preview', () => {
    const entries = [
      ...Array.from({ length: 250 }, (_, originalIndex) => ({ originalIndex, status: 'verified' as const })),
      ...Array.from({ length: 350 }, (_, offset) => ({ originalIndex: offset + 250, status: 'complex_unverified' as const })),
      ...Array.from({ length: 3200 }, (_, offset) => ({ originalIndex: offset + 600, status: 'unknown' as const })),
      ...Array.from({ length: 200 }, (_, offset) => ({ originalIndex: offset + 3800, status: 'hard_invalid' as const })),
    ];
    const snapshot = buildValidationSnapshot(entries);
    expect(snapshot.sourceCount).toBe(4000);
    expect(snapshot.sources).toHaveLength(4000);
    expect(snapshot.summary).toEqual({ verified: 250, complexUnverified: 350, unknown: 3200, hardInvalid: 200 });
    expect(createExportPreview(snapshot, 'verified-only').exportCount).toBe(250);
    expect(createExportPreview(snapshot, 'recommended').exportCount).toBe(600);
    expect(createExportPreview(snapshot, 'maximum').exportCount).toBe(3800);
    expect(snapshot.sources.filter(item => item.assessment.status === 'unknown')).toHaveLength(3200);
  });

  it('redacts credentials embedded in Legado header JSON before snapshot persistence', () => {
    const snapshot = buildValidationSnapshot([{ originalIndex: 0, status: 'verified', originalSource: { header: JSON.stringify({ Cookie: 'session-secret', Authorization: 'Bearer secret', Accept: 'application/json' }) } }]);
    expect(snapshot.sources[0].originalSource.header).toBe(JSON.stringify({ Cookie: '[REDACTED]', Authorization: '[REDACTED]', Accept: 'application/json' }));
  });

  it('writes atomically, detects corruption, and leaves snapshots unchanged while previews vary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lst-validation-snapshot-'));
    const file = join(dir, 'validation-snapshot.json');
    try {
      const snapshot = buildValidationSnapshot([{ originalIndex: 0, status: 'unknown' }]);
      writeValidationSnapshot(file, snapshot);
      const before = readFileSync(file, 'utf8');
      expect(readValidationSnapshot(file).sources[0].assessment.primaryReason).toBe('NOT_TESTED');
      expect(createExportPreview(snapshot, 'recommended').exportCount).toBe(0);
      expect(createExportPreview(snapshot, 'maximum').exportCount).toBe(1);
      expect(readFileSync(file, 'utf8')).toBe(before);
      writeFileSync(file, '{bad json', 'utf8');
      expect(() => readValidationSnapshot(file)).toThrow('无法读取校验快照');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
