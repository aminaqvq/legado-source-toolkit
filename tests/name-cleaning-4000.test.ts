import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';

const categories = [
  ['ordinary', 500, (index: number) => `普通书源${index}`],
  ['ascii', 500, (index: number) => `ASCII书源${index}#${index}`],
  ['fullwidth', 500, (index: number) => `全角书源${index}＃１２３`],
  ['chain', 300, (index: number) => `链式书源${index}#123#456`],
  ['false-positive', 300, (index: number) => `C#小说${index}`],
  ['prefix', 300, (index: number) => `优·前缀书源${index}#7`],
  ['decorative', 300, (index: number) => `◎装饰书源${index}#8㊣`],
  ['bracket', 300, (index: number) => `括号书源${index}（备用）#9`],
  ['url', 300, (index: number) => `URL书源${index} https://example.com#10`],
  ['collision', 300, (index: number) => `冲突书源#${index}`],
] as const;

const sources = categories.flatMap(([, count, name], categoryIndex) => Array.from({ length: count }, (_, offset) => {
  const originalIndex = categories.slice(0, categoryIndex).reduce((total, [, size]) => total + size, 0) + offset;
  return { originalIndex, status: 'verified' as const, originalSource: { bookSourceName: name(originalIndex), bookSourceUrl: `https://name-${originalIndex}.example.com`, bookSourceType: 0 } };
}));
const remainder = 4000 - sources.length;
sources.push(...Array.from({ length: remainder }, (_, offset) => {
  const originalIndex = sources.length + offset;
  return { originalIndex, status: 'verified' as const, originalSource: { bookSourceName: `混合书源${offset}#${offset}`, bookSourceUrl: `https://name-${originalIndex}.example.com`, bookSourceType: 0 } };
}));

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('4,000-source offline name cleaning regression', () => {
  it('keeps snapshot/output counts and validation facts across all name modes with zero network calls', () => {
    expect(sources).toHaveLength(4000);
    const snapshot = buildValidationSnapshot(sources);
    const before = JSON.stringify(snapshot);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    const runDir = mkdtempSync(join(tmpdir(), 'lst-name-cleaning-4000-'));
    roots.push(runDir);

    const manifests = (['cautious', 'standard', 'pure'] as const).map(nameMode => {
      const profile = createExportProfile(snapshot, { profileName: `4000 ${nameMode}`, resultName: `4000 ${nameMode}`, outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode, groupingMode: 'preserve', appendQualityStars: false });
      return reexportFromSnapshot(snapshot, profile, { runDir, networkPolicy: 'forbid' });
    });

    expect(snapshot.sources).toHaveLength(4000);
    expect(manifests.map(manifest => manifest.summary.finalOutputCount)).toEqual([4000, 4000, 4000]);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();

    const standard = JSON.parse(readFileSync(join(runDir, 'exports', manifests[1].exportId, 'sources.json'), 'utf8')) as Array<{ bookSourceName: string }>;
    expect(standard.filter(source => /#\d+$/u.test(source.bookSourceName)).length).toBe(0);
    expect(standard.filter(source => /^C#小说/u.test(source.bookSourceName)).length).toBe(300);
  }, 15_000);
});
