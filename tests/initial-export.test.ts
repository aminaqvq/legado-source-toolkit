import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import { readValidationSnapshot } from '../src/core/validation-retention.js';
import { reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import type { BookSource, ProcessOptions } from '../src/types/book-source.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function source(name: string): BookSource {
  return {
    bookSourceName: name,
    bookSourceUrl: 'https://same.example.com/source',
    bookSourceType: 0,
    ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
  };
}

function options(inputPath: string, outDir: string): ProcessOptions {
  return {
    inputPath, outDir, online: false, dedupeLevel: 'conservative', groupMode: 'category-first', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0,
    dryRun: false, writeMeta: false, outputFormat: 'pretty', keepDisabled: true, onlyEnabled: false, filterDead: false, includeNonHttp: true,
    keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: false, includeComplex: false, includeUnavailable: false,
    outputScope: 'maximum', writeNormalizedUrl: false, strict: true,
  };
}

describe('initial snapshot export pipeline', () => {
  it('keeps a hard-filtered source in the snapshot without restoring it to snapshot-v2 export', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-initial-filter-'));
    roots.push(root);
    const inputPath = join(root, 'input.json');
    const outDir = join(root, 'out');
    writeFileSync(inputPath, JSON.stringify([{ ...source('已禁用'), enabled: false }, source('可导出')]));
    const report = await processSources({
      ...options(inputPath, outDir),
      keepDisabled: false,
      initialExportProfile: { profileName: '首次结果', resultName: '首次结果', outputScope: 'maximum', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false },
    });
    expect(report.validationSnapshot?.sources).toHaveLength(2);
    expect(report.validationSnapshot?.sources.map(item => item.hardFilterPassed)).toEqual([false, true]);
    expect(report.initialExport?.manifest.summary.finalOutputCount).toBe(1);
  });

  it('saves a complete snapshot before producing the first dedupe-v2 export and matches reexport business content', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-initial-export-'));
    roots.push(root);
    const inputPath = join(root, 'input.json');
    const outDir = join(root, 'out');
    writeFileSync(inputPath, JSON.stringify([source('镜像 A'), source('镜像 B')]));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('EXPORT_MUST_STAY_OFFLINE'));

    const report = await processSources({
      ...options(inputPath, outDir),
      initialExportProfile: { profileName: '首次结果', resultName: '首次结果', outputScope: 'maximum', dedupeMode: 'same-url-best', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false },
    } as ProcessOptions);

    const initial = (report as typeof report & { initialExport?: { profile: any; manifest: any } }).initialExport;
    expect(initial).toBeDefined();
    expect(readValidationSnapshot(join(outDir, 'reports', 'validation-snapshot.json')).sources).toHaveLength(2);
    expect(initial?.manifest.summary.finalOutputCount).toBe(1);
    expect(initial?.manifest.pipelineMode).toBe('snapshot-v2');
    expect(JSON.parse(readFileSync(join(outDir, 'cleaned-sources.json'), 'utf8'))).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(outDir, 'export-index.json'), 'utf8'))).toHaveLength(1);
    expect(readdirSync(join(outDir, 'export-profiles'))).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    const snapshot = readValidationSnapshot(join(outDir, 'reports', 'validation-snapshot.json'));
    const replay = reexportFromSnapshot(snapshot, initial!.profile, { runDir: outDir, networkPolicy: 'forbid' });
    expect(replay.contentHash).toBe(initial?.manifest.contentHash);
    expect(JSON.parse(readFileSync(join(outDir, 'exports', replay.exportId, 'sources.json'), 'utf8')))
      .toEqual(JSON.parse(readFileSync(join(outDir, 'exports', initial!.manifest.exportId, 'sources.json'), 'utf8')));
  });
});
