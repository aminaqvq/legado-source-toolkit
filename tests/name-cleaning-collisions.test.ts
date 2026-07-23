import { describe, expect, it } from 'vitest';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { cleanSourceName } from '../src/core/name-cleaning/index.js';

describe('normalized name collision isolation', () => {
  it('does not turn equal cleaned names into automatic duplicate removals', () => {
    const names = ['书源', '书源#123', '书源#456'];
    expect(names.map(name => cleanSourceName(name, { mode: 'standard' }).baseCleanName)).toEqual(['书源', '书源', '书源']);

    const snapshot = buildValidationSnapshot(names.map((bookSourceName, originalIndex) => ({
      originalIndex,
      status: 'verified' as const,
      originalSource: { bookSourceName, bookSourceUrl: `https://collision-${originalIndex}.example.com`, bookSourceType: 0 },
    })));
    const plan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'keep-all', decisions: [] });

    expect(plan.members.filter(member => member.finalKeep)).toHaveLength(3);
    expect(plan.groups).toHaveLength(0);
    expect(snapshot.sources.map(source => source.assessment.status)).toEqual(['verified', 'verified', 'verified']);
  });
});
