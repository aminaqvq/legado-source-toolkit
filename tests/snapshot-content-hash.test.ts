import { describe, expect, it } from 'vitest';
import { assertValidationSnapshot, buildValidationSnapshot } from '../src/core/validation-retention.js';

describe('validation snapshot complete content hash', () => {
  it.each([
    ['assessment status', (snapshot: ReturnType<typeof buildValidationSnapshot>) => { snapshot.sources[0].assessment.status = 'hard_invalid'; }],
    ['hard filter', (snapshot: ReturnType<typeof buildValidationSnapshot>) => { snapshot.sources[0].hardFilterPassed = false; }],
    ['score', (snapshot: ReturnType<typeof buildValidationSnapshot>) => { snapshot.sources[0].score = 0; }],
    ['nested source rule', (snapshot: ReturnType<typeof buildValidationSnapshot>) => { snapshot.sources[0].originalSource.ruleSearch!.page = 99 as never; }],
    ['summary', (snapshot: ReturnType<typeof buildValidationSnapshot>) => { snapshot.summary.verified = 0; }],
    ['source count', (snapshot: ReturnType<typeof buildValidationSnapshot>) => { snapshot.sourceCount = 2; }],
  ])('rejects tampered %s', (_label, tamper) => {
    const snapshot = buildValidationSnapshot([{
      originalIndex: 0,
      status: 'verified',
      score: 99,
      originalSource: { bookSourceName: 'Hash', bookSourceUrl: 'https://hash.example.test', ruleSearch: { page: 1 } },
    }]);
    tamper(snapshot);
    expect(() => assertValidationSnapshot(snapshot)).toThrow(expect.objectContaining({ code: expect.stringMatching(/^SNAPSHOT_/) }));
  });

  it('uses a stable hash regardless of object key insertion order', () => {
    const first = buildValidationSnapshot([{ originalIndex: 0, sourceId: 'same', status: 'verified', originalSource: { bookSourceName: 'Hash', bookSourceUrl: 'https://hash.example.test', ruleSearch: { a: '1', b: '2' } } }]);
    const second = buildValidationSnapshot([{ originalIndex: 0, sourceId: 'same', status: 'verified', originalSource: { ruleSearch: { b: '2', a: '1' }, bookSourceUrl: 'https://hash.example.test', bookSourceName: 'Hash' } }]);
    expect(first.snapshotContentHash).toBe(second.snapshotContentHash);
  });
});
