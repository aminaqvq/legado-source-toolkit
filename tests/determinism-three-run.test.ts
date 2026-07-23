import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

const seeds = [
  { originalIndex: 0, sourceId: 'source-a', status: 'verified' as const, score: 9, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.test/' } },
  { originalIndex: 1, sourceId: 'source-b', status: 'verified' as const, score: 8, originalSource: { bookSourceName: 'B', bookSourceUrl: 'https://same.example.test/' } },
  { originalIndex: 2, sourceId: 'source-c', status: 'unknown' as const, score: 2, originalSource: { bookSourceName: 'C', bookSourceUrl: 'https://other.example.test/' } },
] as const;

function businessSnapshot(snapshot: ReturnType<typeof buildValidationSnapshot>) {
  return { inputHash: snapshot.inputHash, snapshotContentHash: snapshot.snapshotContentHash, summary: snapshot.summary, sources: snapshot.sources.map(source => ({ sourceId: source.sourceId, originalIndex: source.originalIndex, originalSource: source.originalSource, assessment: { ...source.assessment, checkedAt: undefined } })) };
}
function runIndependent() {
  const root = mkdtempSync(join(tmpdir(), 'lst-determinism-'));
  roots.push(root);
  const snapshot = buildValidationSnapshot([...seeds]);
  const profile = createExportProfile(snapshot, { profileName: 'determinism', resultName: 'determinism', outputScope: 'maximum', dedupeMode: 'comprehensive-best', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false });
  const manifest = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
  const exportJson = readFileSync(join(root, 'exports', manifest.exportId, 'sources.json'), 'utf8');
  return {
    snapshot: businessSnapshot(snapshot),
    exportJson,
    exportHash: createHash('sha256').update(exportJson).digest('hex'),
    manifest: { contentHash: manifest.contentHash, summary: manifest.summary, dedupe: manifest.dedupe, dedupeEvents: manifest.dedupeEvents, urlRewriteSummary: manifest.urlRewriteSummary },
  };
}

describe('three independent business runs', () => {
  it('produces identical snapshot business data, export bytes, dedupe and manifest business fields', () => {
    const runs = [runIndependent(), runIndependent(), runIndependent()];
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });
});
