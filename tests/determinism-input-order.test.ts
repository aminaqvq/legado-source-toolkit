import { describe, expect, it } from 'vitest';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';

const seeds = [
  { sourceId: 'z-source', originalIndex: 0, status: 'verified' as const, score: 3, originalSource: { bookSourceName: 'Z', bookSourceUrl: 'https://same.example.test/' } },
  { sourceId: 'a-source', originalIndex: 1, status: 'verified' as const, score: 2, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.test/' } },
  { sourceId: 'm-source', originalIndex: 2, status: 'verified' as const, score: 1, originalSource: { bookSourceName: 'M', bookSourceUrl: 'https://same.example.test/' } },
] as const;

describe('deterministic input ordering', () => {
  it('keeps identical winners, removals and direct evidence across 20 permutations', () => {
    const signatures = new Set<string>();
    for (let rotation = 0; rotation < 20; rotation++) {
      const snapshot = buildValidationSnapshot(seeds.map((_, index) => seeds[(index + rotation) % seeds.length]));
      const plan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'comprehensive-best' });
      signatures.add(JSON.stringify({
        winners: plan.groups.map(group => group.suggestedWinnerId).sort(),
        removed: plan.members.filter(member => !member.finalKeep).map(member => member.sourceId).sort(),
        evidence: plan.events.map(event => ({ sourceId: event.sourceId, winnerId: event.metadata.winnerId, codes: event.metadata.reasonCodes })),
      }));
    }
    expect(signatures.size).toBe(1);
  });
});
