import { describe, expect, it } from 'vitest';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { hashSourceContent, markAssessmentStale, type UrlRewriteAssessment } from '../src/core/url-rewrite.js';

function fixture() {
  const snapshot = buildValidationSnapshot([{ originalIndex: 0, sourceId: 's', status: 'verified', originalSource: { bookSourceUrl: 'https://example.com/a', searchUrl: 'https://example.com/search', ruleSearch: { bookList: '.x' }, ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li' }, ruleContent: { content: '#c' } } }]);
  const source = snapshot.sources[0];
  const assessment: UrlRewriteAssessment = { schemaVersion: 1, sourceId: 's', snapshotId: snapshot.snapshotId, sourceContentHash: hashSourceContent(source.originalSource), originalUrl: 'https://example.com/a', candidateUrl: 'https://example.com/a/', status: 'verified-safe', verificationLevel: 'full-chain', reasonCode: 'FULL_CHAIN_EQUIVALENT', reason: 'ok', validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1', ssrfPolicyVersion: 'secure-http-client-v1', createdAt: '2026-07-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' };
  return { snapshot, source, assessment };
}

describe('URL rewrite stale guards', () => {
  it.each([
    ['snapshotId', (a: UrlRewriteAssessment) => ({ ...a, snapshotId: 'other' }), undefined],
    ['originalUrl', (a: UrlRewriteAssessment) => ({ ...a, originalUrl: 'https://changed.example.com' }), undefined],
    ['source hash', (a: UrlRewriteAssessment) => ({ ...a, sourceContentHash: 'changed' }), undefined],
    ['validator version', (a: UrlRewriteAssessment) => ({ ...a, validatorVersion: 'old' }), undefined],
    ['candidate generator version', (a: UrlRewriteAssessment) => ({ ...a, candidateGeneratorVersion: 'old' }), undefined],
    ['SSRF policy version', (a: UrlRewriteAssessment) => ({ ...a, ssrfPolicyVersion: 'old' }), undefined],
    ['expiry', (a: UrlRewriteAssessment) => ({ ...a, expiresAt: '2000-01-01T00:00:00.000Z' }), undefined],
  ])('marks %s stale', (_label, mutate, _unused) => {
    const { snapshot, source, assessment } = fixture();
    const expectedSnapshot = assessment.snapshotId === snapshot.snapshotId ? snapshot.snapshotId : snapshot.snapshotId;
    expect(markAssessmentStale(mutate(assessment), source, expectedSnapshot)).toMatchObject({ status: 'stale', reasonCode: 'ASSESSMENT_STALE' });
  });
});
