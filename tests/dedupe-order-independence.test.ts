import { describe, expect, it } from 'vitest';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';

const seeds = [
  { sourceId: 'a', originalIndex: 0, status: 'verified' as const, score: 3, originalSource: { bookSourceName: 'A', bookSourceUrl: 'https://same.example.test/' } },
  { sourceId: 'b', originalIndex: 1, status: 'verified' as const, score: 2, originalSource: { bookSourceName: 'B', bookSourceUrl: 'https://same.example.test/' } },
  { sourceId: 'c', originalIndex: 2, status: 'verified' as const, score: 1, originalSource: { bookSourceName: 'C', bookSourceUrl: 'https://same.example.test/' } },
];

describe('dedupe ordering and manual safety', () => {
  it('produces the same retained ids across 20 input permutations', () => {
    const signatures = new Set<string>();
    for (let rotation = 0; rotation < 20; rotation++) {
      const ordered = seeds.map((_, index) => seeds[(index + rotation) % seeds.length]);
      const snapshot = buildValidationSnapshot(ordered);
      const plan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'comprehensive-best' });
      signatures.add(JSON.stringify({ kept: plan.members.filter(member => member.finalKeep).map(member => member.sourceId).sort(), events: plan.events.map(event => event.metadata.reasonCodes) }));
    }
    expect(signatures.size).toBe(1);
  });

  it('honors a manual not-duplicate decision', () => {
    const snapshot = buildValidationSnapshot(seeds);
    const automatic = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'comprehensive-best' });
    const group = automatic.groups[0];
    const plan = buildDedupePlan(snapshot, {
      outputScope: 'verified-only',
      dedupeMode: 'comprehensive-best',
      decisions: [{ schemaVersion: 1, snapshotId: snapshot.snapshotId, groupId: group.groupId, algorithmVersion: group.algorithmVersion, dedupeMode: 'comprehensive-best', decision: { type: 'not-duplicate' }, memberSourceIds: group.members.map(member => member.sourceId), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
    });
    expect(plan.members.every(member => member.finalKeep)).toBe(true);
  });
});
