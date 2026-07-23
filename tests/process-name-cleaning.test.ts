import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import { sourceFingerprint } from '../src/core/source-fingerprint.js';
import type { BookSource } from '../src/types/book-source.js';

function makeSource(name: string, url: string, enabled = true): BookSource {
  return { bookSourceName: name, bookSourceUrl: url, enabled, bookSourceType: 0, ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' } };
}

async function run(sources: BookSource[], overrides: Partial<Parameters<typeof processSources>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ls-tk-name-'));
  const input = join(dir, 'input.json');
  writeFileSync(input, JSON.stringify(sources));
  try {
    return await processSources({ inputPath: input, outDir: join(dir, 'out'), online: false, dedupeLevel: 'conservative', groupMode: 'category-first', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0, dryRun: true, writeMeta: true, outputFormat: 'pretty', keepDisabled: false, onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: true, includeComplex: true, includeUnavailable: true, writeNormalizedUrl: false, strict: false, ...overrides });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('processSources name cleaning integration', () => {
  it('keeps originalName, uses base name for analysis, and records transformations', async () => {
    const report = await run([makeSource('◎①优·笔趣阁（备用） https://example.com', 'https://a.example.com')]);
    const analysis = report.sources[0];
    expect(analysis.originalName).toBe('◎①优·笔趣阁（备用） https://example.com');
    expect(analysis.baseCleanName).toBe('笔趣阁');
    expect(analysis.cleanedName).toBe('笔趣阁');
    expect(analysis.transformations?.map((event) => event.stage)).toContain('name-clean');
  });

  it('flags normalized name collisions for review without treating them as dedupe evidence', async () => {
    const report = await run([
      makeSource('①笔趣阁', 'https://one.example.com'),
      makeSource('优·笔趣阁', 'https://two.example.com'),
    ]);
    expect(report.sources.map((item) => item.baseCleanName)).toEqual(['笔趣阁', '笔趣阁']);
    expect(report.sources.map((item) => item.nameCleaning?.warnings)).toEqual([
      expect.arrayContaining(['NORMALIZED_NAME_COLLISION']),
      expect.arrayContaining(['NORMALIZED_NAME_COLLISION']),
    ]);
    expect(report.sources.map((item) => item.kept)).toEqual([true, true]);
  });

  it('applies a manual name decision after the automatic candidate', async () => {
    const report = await run([makeSource('优·笔趣阁', 'https://a.example.com')], {
      nameDecisions: [{ sourceIndex: 0, selectedName: '我的书阁', selectedMode: 'manual', reason: '人工确认品牌名', sourceFingerprint: sourceFingerprint(makeSource('优·笔趣阁', 'https://a.example.com')) }],
    });
    expect(report.sources[0].baseCleanName).toBe('我的书阁');
    expect(report.sources[0].nameCleaning?.manuallyConfirmed).toBe(true);
  });

  it('writes saved name decisions as an auditable report artifact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ls-tk-name-report-'));
    const input = join(dir, 'input.json');
    const outDir = join(dir, 'out');
    const inputSource = makeSource('优·笔趣阁', 'https://a.example.com');
    const decisions = [{ sourceIndex: 0, selectedName: '我的书阁', selectedMode: 'manual' as const, reason: '人工确认品牌名', sourceFingerprint: sourceFingerprint(inputSource) }];
    writeFileSync(input, JSON.stringify([inputSource]));
    try {
      await processSources({ inputPath: input, outDir, online: false, dedupeLevel: 'conservative', groupMode: 'category-first', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0, dryRun: false, writeMeta: false, outputFormat: 'pretty', keepDisabled: false, onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: true, includeComplex: true, includeUnavailable: true, writeNormalizedUrl: false, strict: false, nameDecisions: decisions });
      expect(JSON.parse(readFileSync(join(outDir, 'reports', 'name-decisions.json'), 'utf-8'))).toEqual(decisions);
      const csv = readFileSync(join(outDir, 'reports', 'sources.csv'), 'utf-8');
      const html = readFileSync(join(outDir, 'reports', 'report.html'), 'utf-8');
      expect(csv).toContain('baseCleanName');
      expect(csv).toContain('appliedRuleIds');
      expect(html).toContain('名称清洗事件');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('counts duplicate-fingerprint sources independently after their terminal decisions', async () => {
    const completions: string[] = [];
    await run([makeSource('重复内容一', 'https://same.example.com'), makeSource('重复内容二', 'https://same.example.com')], {
      onSourceComplete: sourceId => completions.push(sourceId),
    });
    expect(completions).toEqual([expect.stringMatching(/:0$/), expect.stringMatching(/:1$/)]);
    expect(new Set(completions).size).toBe(2);
  });

  it('stops queued online validation work after cooperative cancellation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ls-tk-cancel-progress-'));
    const input = join(dir, 'input.json');
    writeFileSync(input, JSON.stringify([makeSource('取消源一', 'https://one.example.com'), makeSource('取消源二', 'https://two.example.com')]));
    let cancelled = false;
    let progressCalls = 0;
    try {
      await expect(processSources({ inputPath: input, outDir: join(dir, 'out'), online: true, dedupeLevel: 'conservative', groupMode: 'category-first', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0, dryRun: true, writeMeta: false, outputFormat: 'pretty', keepDisabled: false, onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: true, includeComplex: true, includeUnavailable: true, writeNormalizedUrl: false, strict: false, shouldCancel: () => cancelled, onProgress: () => { progressCalls++; cancelled = true; } })).rejects.toThrow('JOB_CANCELLED');
      expect(progressCalls).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('does not overwrite persisted decisions when a later run omits them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ls-tk-name-preserve-'));
    const input = join(dir, 'input.json');
    const outDir = join(dir, 'out');
    const inputSource = makeSource('优·笔趣阁', 'https://a.example.com');
    const decisions = [{ sourceIndex: 0, selectedName: '我的书阁', selectedMode: 'manual' as const, reason: '人工确认品牌名', sourceFingerprint: sourceFingerprint(inputSource) }];
    writeFileSync(input, JSON.stringify([inputSource]));
    const options = { inputPath: input, outDir, online: false, dedupeLevel: 'conservative' as const, groupMode: 'category-first' as const, nameMode: 'standard' as const, concurrency: 1, timeout: 1000, retry: 0, dryRun: false, writeMeta: false, outputFormat: 'pretty' as const, keepDisabled: false, onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: true, includeComplex: true, includeUnavailable: true, writeNormalizedUrl: false, strict: false };
    try {
      await processSources({ ...options, nameDecisions: decisions });
      await processSources(options);
      expect(JSON.parse(readFileSync(join(outDir, 'reports', 'name-decisions.json'), 'utf-8'))).toEqual(decisions);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
