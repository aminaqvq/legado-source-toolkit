import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import { readValidationSnapshot } from '../src/core/validation-retention.js';
import { reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import type { BookSource, ProcessOptions } from '../src/types/book-source.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

type Mode = 'keep-all' | 'same-url-best' | 'comprehensive-best';

function valid(index: number): BookSource {
  const duplicateGroup = index < 30 ? Math.floor(index / 3) : undefined;
  return {
    bookSourceName: `书源 ${index}`,
    bookSourceUrl: duplicateGroup === undefined ? `https://unique-${index}.example.com/source` : `https://duplicate-${duplicateGroup}.example.com/source`,
    bookSourceType: 0,
    // Do not make every independent source share a rule fingerprint; only URL
    // buckets are intended duplicate candidates in this controlled fixture.
    ruleSearch: { bookList: `.item-${index}`, name: '.name', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
  };
}

function hardInvalid(index: number): BookSource {
  return { bookSourceName: `无效 ${index}`, bookSourceUrl: `https://invalid-${index}.example.com`, bookSourceType: 0, ruleSearch: {} };
}

function options(inputPath: string, outDir: string, dedupeMode: Mode): ProcessOptions {
  return {
    inputPath, outDir, online: false, dedupeLevel: 'aggressive', groupMode: 'category-first', nameMode: 'standard', concurrency: 8, timeout: 1000, retry: 0,
    dryRun: false, writeMeta: false, outputFormat: 'minified', keepDisabled: true, onlyEnabled: false, filterDead: false, includeNonHttp: true,
    keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: false, includeComplex: false, includeUnavailable: false,
    outputScope: 'maximum', writeNormalizedUrl: false, strict: true,
    initialExportProfile: { profileName: `首次-${dedupeMode}`, resultName: `首次-${dedupeMode}`, outputScope: 'maximum', dedupeMode, nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false },
  };
}

describe('initial 4,000-source snapshot-v2 parity', () => {
  it('uses identical offline export semantics for every user dedupe mode without post-snapshot network calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-initial-4000-'));
    roots.push(root);
    const inputPath = join(root, 'input.json');
    writeFileSync(inputPath, JSON.stringify([...Array.from({ length: 3800 }, (_, index) => valid(index)), ...Array.from({ length: 200 }, (_, index) => hardInvalid(index))]));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('POST_SNAPSHOT_NETWORK_FORBIDDEN'));

    for (const mode of ['keep-all', 'same-url-best', 'comprehensive-best'] as const) {
      const outDir = join(root, mode);
      const report = await processSources(options(inputPath, outDir, mode));
      const initial = report.initialExport!;
      const snapshot = readValidationSnapshot(join(outDir, 'reports', 'validation-snapshot.json'));
      const replay = reexportFromSnapshot(snapshot, initial.profile, { runDir: outDir, networkPolicy: 'forbid' });
      const initialSources = JSON.parse(readFileSync(join(outDir, 'exports', initial.manifest.exportId, 'sources.json'), 'utf8'));
      const replaySources = JSON.parse(readFileSync(join(outDir, 'exports', replay.exportId, 'sources.json'), 'utf8'));

      expect(snapshot.sourceCount).toBe(4000);
      expect(snapshot.summary.hardInvalid).toBe(200);
      expect(initial.manifest.summary.selectedByScope).toBe(3800);
      expect(initial.manifest.summary.finalOutputCount).toBe(mode === 'keep-all' ? 3800 : 3780);
      expect(replay.summary.finalOutputCount).toBe(initial.manifest.summary.finalOutputCount);
      expect(replay.contentHash).toBe(initial.manifest.contentHash);
      expect(replay.dedupeEvents?.map(event => event.groupId)).toEqual(initial.manifest.dedupeEvents?.map(event => event.groupId));
      expect(replaySources).toEqual(initialSources);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 30_000);
});
