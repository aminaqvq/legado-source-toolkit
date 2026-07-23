import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

type Status = 'verified' | 'complex_unverified' | 'unknown' | 'hard_invalid';

function statusFor(index: number): Status {
  if (index < 250) return 'verified';
  if (index < 600) return 'complex_unverified';
  if (index < 3800) return 'unknown';
  return 'hard_invalid';
}

function run(snapshot: ReturnType<typeof buildValidationSnapshot>, runDir: string, outputScope: 'verified-only' | 'recommended' | 'maximum', dedupeMode: 'keep-all' | 'same-url-best' | 'comprehensive-best') {
  return reexportFromSnapshot(snapshot, createExportProfile(snapshot, {
    profileName: `${outputScope}-${dedupeMode}`,
    resultName: `${outputScope}-${dedupeMode}`,
    outputScope,
    dedupeMode,
    nameMode: 'standard',
    groupingMode: 'preserve',
    appendQualityStars: false,
    safeUrlRewrite: false,
  }), { runDir, networkPolicy: 'forbid' });
}

describe('final acceptance: fixed 4,000-source status matrix', () => {
  it('retains every validation fact, applies scopes exactly, and only removes explicit high URL duplicates offline', () => {
    const runDir = mkdtempSync(join(tmpdir(), 'lst-final-4000-'));
    roots.push(runDir);
    const snapshot = buildValidationSnapshot(Array.from({ length: 4000 }, (_, index) => {
      const status = statusFor(index);
      const duplicateBucket = index < 30 ? Math.floor(index / 3) : undefined;
      return {
        originalIndex: index,
        sourceId: `final-${index}`,
        status,
        score: 4000 - index,
        originalSource: {
          bookSourceName: index === 0 ? '书源#123' : index === 1 ? '书源 ＃１２３' : index === 2 ? 'C#小说' : `书源-${index}`,
          bookSourceUrl: duplicateBucket === undefined ? `https://source-${index}.example.com/path?line=${index}` : `https://duplicate-${duplicateBucket}.example.com/path`,
          ruleSearch: status === 'hard_invalid' ? {} : { bookList: `.item-${index}` },
        },
      };
    }));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('FINAL_ACCEPTANCE_MUST_BE_OFFLINE'));
    const before = JSON.stringify(snapshot);

    expect(snapshot.sourceCount).toBe(4000);
    expect(snapshot.summary).toEqual({ verified: 250, complexUnverified: 350, unknown: 3200, hardInvalid: 200 });

    const verified = run(snapshot, runDir, 'verified-only', 'keep-all');
    const recommended = run(snapshot, runDir, 'recommended', 'keep-all');
    const maximum = run(snapshot, runDir, 'maximum', 'keep-all');
    const sameUrl = run(snapshot, runDir, 'maximum', 'same-url-best');
    const comprehensive = run(snapshot, runDir, 'maximum', 'comprehensive-best');

    expect(verified.summary.finalOutputCount).toBe(250);
    expect(recommended.summary.finalOutputCount).toBe(600);
    expect(maximum.summary.finalOutputCount).toBe(3800);
    expect(sameUrl.summary.finalOutputCount).toBe(3780);
    expect(comprehensive.summary.finalOutputCount).toBe(3780);
    expect(JSON.parse(readFileSync(join(runDir, 'exports', maximum.exportId, 'sources.json'), 'utf8'))).toHaveLength(3800);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 30_000);
});
