import { describe, expect, it } from 'vitest';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';

describe('comprehensive dedupe direct evidence safety', () => {
  it('does not delete bridge-connected members without direct strong evidence from the winner', () => {
    const snapshot = buildValidationSnapshot([
      { originalIndex: 0, sourceId: 'winner', status: 'verified', score: 100, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.test/a', ruleSearch: { bookList: 'a' } } },
      { originalIndex: 1, sourceId: 'bridge', status: 'verified', score: 50, originalSource: { bookSourceName: 'B', bookSourceUrl: 'https://same.example.test/b', ruleSearch: { bookList: 'shared' } } },
      { originalIndex: 2, sourceId: 'tail', status: 'verified', score: 10, originalSource: { bookSourceName: 'C', bookSourceUrl: 'https://other.example.test/c', ruleSearch: { bookList: 'shared' } } },
    ]);

    const plan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'comprehensive-best' });

    expect(plan.groups).toHaveLength(1);
    expect(plan.members.filter(member => member.finalKeep).map(member => member.sourceId).sort())
      .toEqual(['bridge', 'tail', 'winner']);
    expect(plan.events).toEqual([]);
  });

  it('still removes a member with direct same-normalized-url evidence', () => {
    const snapshot = buildValidationSnapshot([
      { originalIndex: 0, sourceId: 'winner', status: 'verified', score: 100, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.test/a' } },
      { originalIndex: 1, sourceId: 'duplicate', status: 'verified', score: 1, originalSource: { bookSourceName: 'B', bookSourceUrl: 'https://same.example.test/a' } },
    ]);

    const plan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'comprehensive-best' });

    expect(plan.members.find(member => member.sourceId === 'duplicate')?.finalKeep).toBe(false);
  });
});
