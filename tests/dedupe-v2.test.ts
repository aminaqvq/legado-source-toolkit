import { describe, expect, it } from 'vitest';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import {
  DEDUPE_ALGORITHM_VERSION,
  buildDedupePlan,
  normalizeSourceUrlForDedupeComparison,
  rankDuplicateMembers,
} from '../src/core/dedupe-v2.js';

function snapshot() {
  return buildValidationSnapshot([
    { originalIndex: 0, sourceId: 'verified', status: 'verified', score: 80, originalSource: { bookSourceName: '源 A', bookSourceUrl: 'https://EXAMPLE.com:443#top', ruleSearch: { bookList: '.item' } } },
    { originalIndex: 1, sourceId: 'complex', status: 'complex_unverified', score: 95, originalSource: { bookSourceName: '源 B', bookSourceUrl: 'https://example.com/', ruleSearch: { bookList: '.item' } } },
    { originalIndex: 2, sourceId: 'unknown', status: 'unknown', score: 100, originalSource: { bookSourceName: '源 C', bookSourceUrl: 'https://example.com/', ruleSearch: { bookList: '.item' } } },
    { originalIndex: 3, sourceId: 'invalid', status: 'hard_invalid', score: 999, originalSource: { bookSourceName: '无效', bookSourceUrl: 'https://example.com/' } },
  ]);
}

describe('phase 4 offline dedupe', () => {
  it('uses conservative comparison keys without changing the source URL', () => {
    expect(normalizeSourceUrlForDedupeComparison('https://EXAMPLE.com:443#top')).toBe('https://example.com/');
    expect(normalizeSourceUrlForDedupeComparison('http://example.com')).not.toBe(normalizeSourceUrlForDedupeComparison('https://example.com'));
    expect(normalizeSourceUrlForDedupeComparison('https://example.com/a?line=1')).not.toBe(normalizeSourceUrlForDedupeComparison('https://example.com/a?line=2'));
    expect(normalizeSourceUrlForDedupeComparison('not a url')).toBeNull();
  });

  it('keeps every in-scope source in keep-all but records an explainable candidate group', () => {
    const plan = buildDedupePlan(snapshot(), { outputScope: 'maximum', dedupeMode: 'keep-all' });
    expect(plan.members.filter(member => member.finalKeep)).toHaveLength(3);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].confidence).toBe('high');
    expect(plan.groups[0].autoAction).toBe('keep-all');
  });

  it('ranks validation status before score and makes group ids stable across input order', () => {
    const first = buildDedupePlan(snapshot(), { outputScope: 'maximum', dedupeMode: 'same-url-best' });
    const reversed = buildDedupePlan(buildValidationSnapshot([...snapshot().sources].reverse()), { outputScope: 'maximum', dedupeMode: 'same-url-best' });
    expect(first.groups[0].suggestedWinnerId).toBe('verified');
    expect(first.groups[0].groupId).toBe(reversed.groups[0].groupId);
    expect(first.members.filter(member => member.finalKeep).map(member => member.sourceId)).toEqual(['verified']);
    expect(DEDUPE_ALGORITHM_VERSION).toBe('2');
  });

  it('only automatically removes high-confidence comprehensive groups and honours a keep-all override', () => {
    const current = snapshot();
    const groupId = buildDedupePlan(current, { outputScope: 'maximum', dedupeMode: 'comprehensive-best' }).groups[0].groupId;
    const plan = buildDedupePlan(current, {
      outputScope: 'maximum',
      dedupeMode: 'comprehensive-best',
      decisions: [{ schemaVersion: 1, snapshotId: current.snapshotId, groupId, algorithmVersion: DEDUPE_ALGORITHM_VERSION, dedupeMode: 'comprehensive-best', decision: { type: 'keep-all' }, memberSourceIds: ['verified', 'complex', 'unknown'], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
    });
    expect(plan.members.filter(member => member.finalKeep)).toHaveLength(3);
    expect(plan.members.find(member => member.sourceId === 'invalid')).toBeUndefined();
  });

  it('orders members independently of input order', () => {
    const members = buildDedupePlan(snapshot(), { outputScope: 'maximum', dedupeMode: 'same-url-best' }).groups[0].members;
    expect(rankDuplicateMembers([...members].reverse()).map(member => member.sourceId)).toEqual(['verified', 'complex', 'unknown']);
  });
});
