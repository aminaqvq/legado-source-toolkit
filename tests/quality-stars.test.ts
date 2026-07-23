import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import { groupFingerprint, sourceFingerprint } from '../src/core/source-fingerprint.js';
import type { BookSource } from '../src/types/book-source.js';

function source(_index: number): BookSource {
  return { bookSourceName: '优·笔趣阁（备用）', bookSourceUrl: 'https://same.example.com', bookSourceType: 0, ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' } };
}

async function processWith(count: number, appendQualityStars: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'ls-tk-stars-'));
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify(Array.from({ length: count }, (_, index) => source(index))));
  try {
    const inputs = Array.from({ length: count }, (_, index) => source(index));
    return await processSources({ inputPath, outDir: join(dir, 'out'), online: false, dedupeLevel: 'conservative', groupMode: 'category-first', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0, dryRun: true, writeMeta: false, outputFormat: 'pretty', keepDisabled: false, onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: true, includeComplex: true, includeUnavailable: true, writeNormalizedUrl: false, strict: false, appendQualityStars, dedupeDecisions: [{ groupId: 0, retainedIndices: Array.from({ length: count }, (_, index) => index), reason: '人工保留多个镜像', groupFingerprint: groupFingerprint(inputs.map(sourceFingerprint)) }] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('quality star display names', () => {
  it.each([
    [1, ['笔趣阁']],
    [2, ['笔趣阁★', '笔趣阁']],
    [3, ['笔趣阁★★', '笔趣阁★', '笔趣阁']],
    [4, ['笔趣阁★★★', '笔趣阁★★', '笔趣阁★', '笔趣阁']],
    [5, ['笔趣阁★★★', '笔趣阁★★', '笔趣阁★', '笔趣阁', '笔趣阁']],
  ])('assigns a deterministic capped star ladder for %s retained members', async (count, expected) => {
    const report = await processWith(count, true);
    expect(report.sources.map((item) => item.displayName)).toEqual(expected);
    expect(report.sources.map((item) => item.baseCleanName)).toEqual(Array(count).fill('笔趣阁'));
  });

  it('does not decorate display names when the switch is off', async () => {
    const report = await processWith(4, false);
    expect(report.sources.map((item) => item.displayName)).toEqual(Array(4).fill('笔趣阁'));
  });

  it('restores eligible duplicate members but never restores or stars a pre-filtered member', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ls-tk-stars-filter-disposition-'));
    const inputPath = join(dir, 'input.json');
    const inputs = [source(0), source(1), { ...source(2), enabled: false }];
    writeFileSync(inputPath, JSON.stringify(inputs));
    try {
      const report = await processSources({ inputPath, outDir: join(dir, 'out'), online: false, dedupeLevel: 'conservative', groupMode: 'category-first', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0, dryRun: true, writeMeta: false, outputFormat: 'pretty', keepDisabled: false, onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: true, includeComplex: true, includeUnavailable: true, writeNormalizedUrl: false, strict: false, appendQualityStars: true, dedupeDecisions: [{ groupId: 0, retainedIndices: [0, 1, 2], reason: '错误尝试恢复过滤项', groupFingerprint: groupFingerprint(inputs.slice(0, 2).map(sourceFingerprint)) }] });
      expect(report.sources.map((item) => item.kept)).toEqual([true, true, false]);
      expect(report.sources.map((item) => item.displayName)).toEqual(['笔趣阁★', '笔趣阁', '笔趣阁']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

});
