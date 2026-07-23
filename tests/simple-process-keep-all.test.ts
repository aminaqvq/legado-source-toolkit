import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processSources } from '../src/core/process.js';
import type { BookSource } from '../src/types/book-source.js';

function source(name: string, rule: string): BookSource {
  return {
    bookSourceName: name,
    bookSourceUrl: 'https://same.example.com/search',
    bookSourceType: 0,
    ruleSearch: { bookList: rule, name: '.name', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1' },
    ruleToc: { chapterList: 'li', chapterName: 'a' },
    ruleContent: { content: '#content' },
  };
}

describe('simple keep-all processing invariant', () => {
  it('does not remove unresolved identity variants when the simple keep-all mapping is used', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-simple-keep-all-'));
    try {
      const inputPath = join(root, 'input.json');
      writeFileSync(inputPath, JSON.stringify([source('镜像 A', '.first'), source('镜像 B', '.second')]));
      const report = await processSources({
        inputPath, outDir: join(root, 'out'), online: false, dedupeLevel: 'none', groupMode: 'preserve', nameMode: 'standard',
        concurrency: 1, timeout: 1000, retry: 0, dryRun: true, writeMeta: false, outputFormat: 'pretty', keepDisabled: true,
        onlyEnabled: false, filterDead: false, includeNonHttp: true, keepLatinWhenNeeded: false, allowRiskyDedupe: false,
        keepDuplicateVariants: true, includeUnknown: false, includeComplex: false, includeUnavailable: false,
        outputScope: 'maximum', writeNormalizedUrl: false, strict: true,
      });
      expect(report.sources.map(item => item.kept)).toEqual([true, true]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
