import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import { readValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, listExportRuns, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import type { BookSource, ProcessOptions } from '../src/types/book-source.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

function source(): BookSource {
  return {
    bookSourceName: '恢复测试源', bookSourceUrl: 'https://recovery.example.com/source', bookSourceType: 0,
    ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' },
    ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
  };
}

function options(inputPath: string, outDir: string): ProcessOptions {
  return {
    inputPath, outDir, online: false, dedupeLevel: 'conservative', groupMode: 'preserve', nameMode: 'standard', concurrency: 1, timeout: 1000, retry: 0,
    dryRun: false, writeMeta: false, outputFormat: 'pretty', keepDisabled: true, onlyEnabled: false, filterDead: false, includeNonHttp: true,
    keepLatinWhenNeeded: false, allowRiskyDedupe: false, includeUnknown: false, includeComplex: false, includeUnavailable: false,
    outputScope: 'maximum', writeNormalizedUrl: false, strict: true,
    initialExportProfile: { profileName: '首次结果', resultName: '首次结果', outputScope: 'maximum', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false },
  };
}

describe('initial export failure recovery', () => {
  it('preserves the saved snapshot and creates no completed run when the first ExportRun commit fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-export-failure-'));
    roots.push(root);
    const input = join(root, 'input.json');
    const outDir = join(root, 'out');
    writeFileSync(input, JSON.stringify([source()]));
    // A pre-existing file at the export directory boundary makes the first
    // atomic ExportRun write fail after the snapshot has been persisted.
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'exports'), 'not-a-directory');
    await expect(processSources(options(input, outDir))).rejects.toThrow();
    const snapshotPath = join(outDir, 'reports', 'validation-snapshot.json');
    expect(existsSync(snapshotPath)).toBe(true);
    const snapshot = readValidationSnapshot(snapshotPath);
    expect(snapshot.sources).toHaveLength(1);
    expect(listExportRuns(outDir)).toEqual([]);

    unlinkSync(join(outDir, 'exports'));
    const profile = createExportProfile(snapshot, options(input, outDir).initialExportProfile!);
    const recovered = reexportFromSnapshot(snapshot, profile, { runDir: outDir, networkPolicy: 'forbid' });
    expect(recovered.status).toBe('completed');
    expect(JSON.parse(readFileSync(join(outDir, 'exports', recovered.exportId, 'sources.json'), 'utf8'))).toHaveLength(1);
  });
});
