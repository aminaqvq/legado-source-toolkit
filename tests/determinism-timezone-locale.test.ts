import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const seeds = [
  { sourceId: '源-乙', originalIndex: 0, status: 'verified' as const, score: 5, originalSource: { bookSourceName: '乙', bookSourceUrl: 'https://same.example.test/' } },
  { sourceId: 'source-A', originalIndex: 1, status: 'verified' as const, score: 4, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.test/' } },
  { sourceId: '源-甲', originalIndex: 2, status: 'unknown' as const, score: 3, originalSource: { bookSourceName: '甲', bookSourceUrl: 'https://other.example.test/' } },
] as const;

function businessRun() {
  const root = mkdtempSync(join(tmpdir(), 'lst-locale-'));
  roots.push(root);
  const snapshot = buildValidationSnapshot([...seeds]);
  const plan = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'comprehensive-best' });
  const profile = createExportProfile(snapshot, { profileName: 'locale', resultName: 'locale', outputScope: 'maximum', dedupeMode: 'comprehensive-best', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false });
  const manifest = reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });
  const output = readFileSync(join(root, 'exports', manifest.exportId, 'sources.json'), 'utf8');
  return {
    snapshotContentHash: snapshot.snapshotContentHash,
    summary: snapshot.summary,
    winners: plan.groups.map(group => group.suggestedWinnerId),
    removed: plan.members.filter(member => !member.finalKeep).map(member => member.sourceId),
    exportHash: createHash('sha256').update(output).digest('hex'),
    contentHash: manifest.contentHash,
  };
}

describe('timezone and locale deterministic business output', () => {
  it.each([
    ['UTC', 'en-US'],
    ['Asia/Shanghai', 'zh-CN'],
    ['America/Los_Angeles', 'en-US'],
  ])('keeps business hashes, ordering and winners stable under TZ=%s LANG=%s', (tz, lang) => {
    const previous = { TZ: process.env.TZ, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
    try {
      process.env.TZ = tz;
      process.env.LANG = lang;
      process.env.LC_ALL = lang;
      const current = businessRun();
      if (tz === 'UTC' && lang === 'en-US') (globalThis as typeof globalThis & { baseline?: typeof current }).baseline = current;
      else expect(current).toEqual((globalThis as typeof globalThis & { baseline?: typeof current }).baseline);
    } finally {
      process.env.TZ = previous.TZ;
      process.env.LANG = previous.LANG;
      process.env.LC_ALL = previous.LC_ALL;
    }
  });
});
