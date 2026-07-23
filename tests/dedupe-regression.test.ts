import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { buildDedupePlan, DEDUPE_ALGORITHM_VERSION, type PersistedDedupeDecision } from '../src/core/dedupe-v2.js';
import { createExportProfile, reexportFromSnapshot, writeDedupeDecisions } from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function duplicateSeeds(count: number, offset: number, status: 'verified' | 'complex_unverified' | 'unknown') {
  return Array.from({ length: count }, (_, index) => ({ originalIndex: offset + index, sourceId: `${status}-${offset + index}`, status, score: index, originalSource: { bookSourceName: `源 ${offset + index}`, bookSourceUrl: `https://unique-${offset + index}.example.com` } }));
}

function largeSnapshot() {
  const seeds = [
    ...duplicateSeeds(220, 0, 'verified'),
    ...duplicateSeeds(350, 220, 'complex_unverified'),
    ...duplicateSeeds(3200, 570, 'unknown'),
    ...Array.from({ length: 10 }, (_, group) => Array.from({ length: 3 }, (_, member) => ({ originalIndex: 3770 + group * 3 + member, sourceId: `url-${group}-${member}`, status: 'unknown' as const, score: member, originalSource: { bookSourceName: `URL ${group}-${member}`, bookSourceUrl: `https://same-${group}.example.com/` } }))).flat(),
    ...Array.from({ length: 200 }, (_, index) => ({ originalIndex: 3800 + index, sourceId: `invalid-${index}`, status: 'hard_invalid' as const, originalSource: { bookSourceName: `无效 ${index}`, bookSourceUrl: `https://invalid-${index}.example.com` } })),
  ];
  return buildValidationSnapshot(seeds);
}

function profile(snapshot: ReturnType<typeof largeSnapshot>, dedupeMode: 'keep-all' | 'same-url-best' | 'comprehensive-best') {
  return createExportProfile(snapshot, { profileName: dedupeMode, resultName: dedupeMode, outputScope: 'maximum', dedupeMode, nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false });
}

describe('phase 4 offline dedupe regression', () => {
  it('keeps 3,800 eligible sources in keep-all, removes only exact-url groups in same-url-best, and never calls network', () => {
    const snapshot = largeSnapshot();
    const before = JSON.stringify(snapshot);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    const keepAll = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'keep-all' });
    const sameUrl = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'same-url-best' });
    const comprehensive = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'comprehensive-best' });

    expect(snapshot.sourceCount).toBe(4000);
    expect(snapshot.summary.hardInvalid).toBe(200);
    expect(keepAll.summary.estimatedFinalCount).toBe(3800);
    expect(sameUrl.summary.estimatedFinalCount).toBe(3780);
    expect(comprehensive.summary.estimatedFinalCount).toBe(3780);
    expect(sameUrl.events).toHaveLength(20);
    expect(comprehensive.events).toHaveLength(20);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not add quality stars for unconfirmed keep-all candidate groups', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-dedupe-stars-'));
    roots.push(root);
    const snapshot = buildValidationSnapshot([
      { originalIndex: 0, sourceId: 'a', status: 'verified', score: 2, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.com' } },
      { originalIndex: 1, sourceId: 'b', status: 'verified', score: 1, originalSource: { bookSourceName: 'B', bookSourceUrl: 'https://same.example.com/' } },
    ]);
    const manifest = reexportFromSnapshot(snapshot, { ...profile(snapshot as ReturnType<typeof largeSnapshot>, 'keep-all'), appendQualityStars: true }, { runDir: root, networkPolicy: 'forbid' });
    const output = JSON.parse(readFileSync(join(root, 'exports', manifest.exportId, 'sources.json'), 'utf8')) as Array<{ bookSourceName: string }>;
    expect(output.map(source => source.bookSourceName)).toEqual(['A', 'B']);
  });

  it('persists a manual restoration across offline reexport and does not overwrite previous exports', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-dedupe-v2-'));
    roots.push(root);
    const snapshot = buildValidationSnapshot([
      { originalIndex: 0, sourceId: 'a', status: 'verified', score: 1, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.com' } },
      { originalIndex: 1, sourceId: 'b', status: 'unknown', score: 9, originalSource: { bookSourceName: 'B', bookSourceUrl: 'https://same.example.com/' } },
      { originalIndex: 2, sourceId: 'bad', status: 'hard_invalid', score: 99, originalSource: { bookSourceName: 'BAD', bookSourceUrl: 'https://same.example.com/' } },
    ]);
    const automatic = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'same-url-best' });
    const group = automatic.groups[0];
    const decision: PersistedDedupeDecision = { schemaVersion: 1, snapshotId: snapshot.snapshotId, groupId: group.groupId, algorithmVersion: DEDUPE_ALGORITHM_VERSION, dedupeMode: 'same-url-best', decision: { type: 'keep-selected', sourceIds: ['a', 'b'] }, memberSourceIds: ['a', 'b'], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    writeDedupeDecisions(root, [decision]);
    const first = reexportFromSnapshot(snapshot, profile(snapshot as ReturnType<typeof largeSnapshot>, 'same-url-best'), { runDir: root, networkPolicy: 'forbid' });
    const second = reexportFromSnapshot(snapshot, { ...profile(snapshot as ReturnType<typeof largeSnapshot>, 'keep-all'), resultName: '保留全部' }, { runDir: root, networkPolicy: 'forbid' });

    expect(JSON.parse(readFileSync(join(root, 'exports', first.exportId, 'sources.json'), 'utf8'))).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(root, 'exports', second.exportId, 'sources.json'), 'utf8'))).toHaveLength(2);
    expect(first.exportId).not.toBe(second.exportId);
    expect(first.dedupeEvents?.every(event => event.reversible)).toBe(true);
  });
});
