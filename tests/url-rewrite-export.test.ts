import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

function setup() {
  const runDir = mkdtempSync(join(tmpdir(), 'lst-url-rewrite-'));
  roots.push(runDir);
  const snapshot = buildValidationSnapshot([{
    originalIndex: 0,
    status: 'verified',
    originalSource: {
      bookSourceName: '保留原地址',
      bookSourceUrl: ' HTTP://EXAMPLE.COM:80/path?token=Keep#fragment ',
      ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' },
      ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
    },
  }]);
  return { runDir, snapshot };
}

describe('safe URL rewrite export isolation', () => {
  it('does not apply an unverified candidate even when safeUrlRewrite is enabled', () => {
    const { runDir, snapshot } = setup();
    const before = JSON.stringify(snapshot);
    const profile = createExportProfile(snapshot, {
      profileName: 'safe', resultName: 'safe', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false,
      safeUrlRewrite: true,
    });
    const manifest = reexportFromSnapshot(snapshot, profile, { runDir, networkPolicy: 'forbid' });
    const [exported] = JSON.parse(readFileSync(join(runDir, 'exports', manifest.exportId, 'sources.json'), 'utf8'));

    expect(exported.bookSourceUrl).toBe(' HTTP://EXAMPLE.COM:80/path?token=Keep#fragment ');
    expect(manifest.urlRewriteSummary.applied).toBe(0);
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('rejects legacy writeNormalizedUrl instead of treating it as safe rewrite opt-in', () => {
    const { snapshot } = setup();
    expect(() => createExportProfile(snapshot, {
      profileName: 'legacy', resultName: 'legacy', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false,
      writeNormalizedUrl: true,
    } as never)).toThrow('不允许的字段');
  });
});
