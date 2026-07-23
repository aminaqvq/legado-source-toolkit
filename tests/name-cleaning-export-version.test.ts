import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import { NAME_CLEANING_ALGORITHM_VERSION } from '../src/core/name-cleaning/index.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lst-name-export-'));
  roots.push(root);
  const snapshot = buildValidationSnapshot([{ sourceId: '0123456789abcdef:0', originalIndex: 0, status: 'verified', originalSource: { bookSourceName: '书源#123', bookSourceUrl: 'https://name.example.com', bookSourceType: 0 } }]);
  const profile = createExportProfile(snapshot, { profileName: '名称规则', resultName: '名称规则', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false });
  return { root, snapshot, profile };
}

describe('name-cleaning versioned offline reexport', () => {
  it('records the algorithm version in the manifest and content hash without network or snapshot mutation', () => {
    const { root, snapshot, profile } = setup();
    const before = JSON.stringify(snapshot);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    const manifest = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
    const exported = JSON.parse(readFileSync(join(root, 'exports', manifest.exportId, 'sources.json'), 'utf8'));

    expect(exported[0].bookSourceName).toBe('书源');
    expect(manifest.nameCleaningAlgorithmVersion).toBe(NAME_CLEANING_ALGORITHM_VERSION);
    expect(manifest.contentHash).not.toBe('');
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps a persisted manual name decision until it is removed', () => {
    const { root, snapshot, profile } = setup();
    mkdirSync(join(root, 'reports'), { recursive: true });
    writeFileSync(join(root, 'reports', 'name-decisions.json'), JSON.stringify([{ sourceIndex: 0, sourceFingerprint: '0123456789abcdef', selectedName: '书源一号', selectedMode: 'manual', reason: '人工确认' }]), 'utf8');
    const manifest = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
    const exported = JSON.parse(readFileSync(join(root, 'exports', manifest.exportId, 'sources.json'), 'utf8'));
    expect(exported[0].bookSourceName).toBe('书源一号');
  });
});
