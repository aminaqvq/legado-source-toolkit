import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot, writeValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, previewExportFromSnapshot, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('snapshot file byte immutability', () => {
  it('preserves snapshot bytes across preview, successful export, and rejected export', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-snapshot-bytes-'));
    roots.push(root);
    const snapshotPath = join(root, 'snapshot.json');
    const snapshot = buildValidationSnapshot([{ originalIndex: 0, status: 'verified', originalSource: { bookSourceName: 'Immutable', bookSourceUrl: 'https://immutable.example.test', ruleSearch: { page: 123, nested: { value: 456 } } } }]);
    const profile = createExportProfile(snapshot, { profileName: 'bytes', resultName: 'bytes', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false });
    writeValidationSnapshot(snapshotPath, snapshot);
    const before = readFileSync(snapshotPath);

    previewExportFromSnapshot(snapshot, profile);
    reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
    expect(() => reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'allow' as never })).toThrow();

    expect(readFileSync(snapshotPath).equals(before)).toBe(true);
  });
});
