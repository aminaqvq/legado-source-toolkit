import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import type { BookSource } from '../src/types/book-source.js';

function source(name: string, url: string): BookSource {
  return {
    bookSourceName: name,
    bookSourceUrl: url,
    bookSourceType: 0,
    ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1' },
    ruleToc: { chapterList: 'li', chapterName: 'a' },
    ruleContent: { content: '#content' },
  };
}

async function run(outputScope: 'recommended' | 'maximum') {
  const root = mkdtempSync(join(tmpdir(), 'lst-process-retention-'));
  const inputPath = join(root, 'input.json');
  writeFileSync(inputPath, JSON.stringify([source('未联网校验', 'https://unknown.example.com')]));
  try {
    return await processSources({
      inputPath,
      outDir: join(root, 'out'),
      online: false,
      dedupeLevel: 'none',
      groupMode: 'preserve',
      nameMode: 'standard',
      concurrency: 1,
      timeout: 1000,
      retry: 0,
      dryRun: true,
      writeMeta: false,
      outputFormat: 'pretty',
      keepDisabled: true,
      onlyEnabled: false,
      filterDead: false,
      includeNonHttp: true,
      keepLatinWhenNeeded: false,
      allowRiskyDedupe: false,
      includeUnknown: false,
      includeComplex: false,
      includeUnavailable: false,
      outputScope,
      writeNormalizedUrl: false,
      strict: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('process validation retention', () => {
  it('keeps unknown validation facts while recommended scope temporarily excludes them', async () => {
    const report = await run('recommended');
    expect(report.sources[0]).toMatchObject({
      kept: true,
      exportIncluded: false,
      validationAssessment: { status: 'unknown', primaryReason: 'NOT_TESTED' },
    });
    expect(report.validationSnapshot?.sources).toHaveLength(1);
    expect(report.summary.validationRetention).toMatchObject({ unknown: 1, exportCount: 0, scopeExcludedCount: 1 });
  });

  it('writes summary output counts that match scope-selected files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-process-retention-write-'));
    const inputPath = join(root, 'input.json');
    writeFileSync(inputPath, JSON.stringify([source('未联网校验', 'https://unknown.example.com')]));
    try {
      const outDir = join(root, 'out');
      const report = await processSources({
        inputPath, outDir, online: false, dedupeLevel: 'none', groupMode: 'preserve', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0,
        dryRun: false, writeMeta: false, outputFormat: 'pretty', keepDisabled: true, onlyEnabled: false, filterDead: false, includeNonHttp: true,
        keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: false, includeComplex: false, includeUnavailable: false,
        outputScope: 'recommended', writeNormalizedUrl: false, strict: true,
      });
      const exported = JSON.parse(readFileSync(join(outDir, 'cleaned-sources.json'), 'utf8'));
      expect(report.summary.output.total).toBe(exported.length);
      expect(report.summary.output.total).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('includes the identical unknown validation fact in maximum scope without online validation', async () => {
    const report = await run('maximum');
    expect(report.sources[0]).toMatchObject({ kept: true, exportIncluded: true, validationAssessment: { status: 'unknown' } });
    expect(report.summary.validationRetention).toMatchObject({ unknown: 1, exportCount: 1, scopeExcludedCount: 0 });
  });
});
