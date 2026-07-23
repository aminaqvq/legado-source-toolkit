import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import {
  createExportProfile,
  listExportRuns,
  previewExportFromSnapshot,
  reexportFromSnapshot,
} from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lst-reexport-'));
  roots.push(root);
  const snapshot = buildValidationSnapshot([
    { originalIndex: 0, status: 'verified', originalSource: { bookSourceName: '确认源', bookSourceUrl: 'https://verified.example.com', bookSourceGroup: '原分组', bookSourceType: 0 } },
    { originalIndex: 1, status: 'complex_unverified', originalSource: { bookSourceName: '复杂源', bookSourceUrl: 'https://complex.example.com', bookSourceType: 0 } },
    { originalIndex: 2, status: 'unknown', originalSource: { bookSourceName: '未知源', bookSourceUrl: 'https://unknown.example.com', bookSourceType: 0 } },
    { originalIndex: 3, status: 'hard_invalid', originalSource: { bookSourceName: '无效源', bookSourceUrl: 'https://invalid.example.com', bookSourceType: 0 } },
  ]);
  const profile = createExportProfile(snapshot, {
    profileName: '最大保留', resultName: '最大保留结果', outputScope: 'maximum',
    dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false,
  });
  return { root, snapshot, profile };
}

describe('snapshot reexport', () => {
  it('previews and creates independent immutable offline exports without network calls', () => {
    const { root, snapshot, profile } = setup();
    const before = JSON.stringify(snapshot);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_CALL_FORBIDDEN_IN_REEXPORT'));

    const preview = previewExportFromSnapshot(snapshot, profile);
    const first = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
    const second = reexportFromSnapshot(snapshot, { ...profile, profileName: '仅确认可用', outputScope: 'verified-only' }, { runDir: root, networkPolicy: 'forbid' });

    expect(preview.counts.selectedByScope).toBe(3);
    expect(first.summary.finalOutputCount).toBe(3);
    expect(first.artifacts.some(artifact => artifact.name === '最大保留结果.json')).toBe(true);
    expect(second.summary.finalOutputCount).toBe(1);
    expect(first.exportId).not.toBe(second.exportId);
    expect(first.contentHash).not.toBe('');
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(join(root, 'exports', first.exportId, 'sources.json'), 'utf8'))).toHaveLength(3);
    expect(listExportRuns(root)).toHaveLength(2);
  });

  it('keeps deterministic business content and restores history when the index is corrupted', () => {
    const { root, snapshot, profile } = setup();
    const first = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
    const second = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });

    expect(first.contentHash).toBe(second.contentHash);
    expect(listExportRuns(root).map(run => run.exportId)).toEqual([second.exportId, first.exportId]);
    writeFileSync(join(root, 'export-index.json'), '{damaged', 'utf8');
    expect(listExportRuns(root).map(run => run.exportId)).toEqual([second.exportId, first.exportId]);
  });

  it('handles 4,000 snapshot sources with scope counts and no network activity', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-reexport-4000-'));
    roots.push(root);
    const snapshot = buildValidationSnapshot([
      ...Array.from({ length: 250 }, (_, originalIndex) => ({ originalIndex, status: 'verified' as const })),
      ...Array.from({ length: 350 }, (_, offset) => ({ originalIndex: 250 + offset, status: 'complex_unverified' as const })),
      ...Array.from({ length: 3200 }, (_, offset) => ({ originalIndex: 600 + offset, status: 'unknown' as const })),
      ...Array.from({ length: 200 }, (_, offset) => ({ originalIndex: 3800 + offset, status: 'hard_invalid' as const })),
    ]);
    const outputs = (['verified-only', 'recommended', 'maximum'] as const).map(outputScope =>
      reexportFromSnapshot(snapshot, createExportProfile(snapshot, { profileName: outputScope, resultName: outputScope, outputScope, dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false }), { runDir: root, networkPolicy: 'forbid' }),
    );
    expect(snapshot.sources).toHaveLength(4000);
    expect(outputs.map(output => output.summary.finalOutputCount)).toEqual([250, 600, 3800]);
    expect(new Set(outputs.map(output => output.exportId)).size).toBe(3);
  });
});
