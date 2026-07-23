import { describe, expect, it } from 'vitest';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { assessUrlRewrite, type UrlValidationEvidence } from '../src/core/url-rewrite.js';

const passed = (checkedUrl: string): UrlValidationEvidence => ({ checkedUrl, connectivity: { status: 'passed', summary: { statusCode: 200 } }, search: { status: 'passed', summary: { resultCount: 1, extractedFields: ['items'] } }, detail: { status: 'passed', summary: { extractedFields: ['name', 'tocUrl'] } }, toc: { status: 'passed', summary: { tocCount: 2 } }, content: { status: 'passed', summary: { contentLength: 200 } }, redirects: [], elapsedMs: 1 });
function snapshot() {
  const snapshot = buildValidationSnapshot([{ originalIndex: 0, sourceId: 'source', status: 'verified', originalSource: { bookSourceUrl: 'HTTP://EXAMPLE.COM:80/#fragment' }, assessment: { sourceId: 'source', status: 'verified', primaryReason: 'VERIFIED_FULL_CHAIN', reasons: ['VERIFIED_FULL_CHAIN'], evidence: [], capabilities: { structurePassed: true, connectivityPassed: true, searchPassed: true, detailPassed: true, tocPassed: true, contentPassed: true }, checkedAt: '2026-07-20T00:00:00.000Z' } }]);
  return { snapshot, source: snapshot.sources[0] };
}

describe('URL rewrite full-chain equivalence', () => {
  it('only marks verified-safe when original and candidate pass the same full chain', async () => {
    const { snapshot: value, source } = snapshot();
    const calls: string[] = [];
    const result = await assessUrlRewrite(value, source, new Date('2026-07-20T00:00:00.000Z'), 60_000, async (_source, url) => { calls.push(url); return passed(url); });
    expect(calls).toEqual(['HTTP://EXAMPLE.COM:80/#fragment', 'http://example.com/']);
    expect(result).toMatchObject({ status: 'verified-safe', verificationLevel: 'full-chain', reasonCode: 'FULL_CHAIN_EQUIVALENT', candidateUrl: 'http://example.com/' });
  });

  it.each([
    ['search', 'CANDIDATE_SEARCH_FAILED'],
    ['detail', 'CANDIDATE_DETAIL_FAILED'],
    ['toc', 'CANDIDATE_TOC_FAILED'],
    ['content', 'CANDIDATE_CONTENT_FAILED'],
  ] as const)('rejects regression when candidate %s fails', async (stage, reasonCode) => {
    const { snapshot: value, source } = snapshot();
    const result = await assessUrlRewrite(value, source, new Date('2026-07-20T00:00:00.000Z'), 60_000, async (_source, url) => {
      const evidence = passed(url);
      if (url === 'http://example.com/') (evidence[stage] as NonNullable<typeof evidence.search>).status = 'failed';
      return evidence;
    });
    expect(result).toMatchObject({ status: 'rejected-regression', reasonCode, verificationLevel: 'full-chain' });
    expect(result.transformationEvent).toBeUndefined();
  });

  it.each([
    ['timeout', 'NETWORK_TIMEOUT'],
    ['403', 'HTTP_FORBIDDEN'],
    ['429', 'HTTP_RATE_LIMITED'],
    ['connection reset', 'CANDIDATE_CONNECTION_FAILED'],
  ] as const)('fails closed as unknown for candidate %s', async (kind, reasonCode) => {
    const { snapshot: value, source } = snapshot();
    const result = await assessUrlRewrite(value, source, new Date('2026-07-20T00:00:00.000Z'), 60_000, async (_source, url) => {
      if (url !== 'http://example.com/') return passed(url);
      return { checkedUrl: url, connectivity: { status: 'failed', reasonCode: kind === 'timeout' ? 'timeout' : kind === '403' ? '403' : kind === '429' ? '429' : 'ECONNRESET' }, redirects: [] };
    });
    expect(result).toMatchObject({ status: 'unknown', reasonCode });
  });

  it('rejects an otherwise-passing candidate when structural evidence is not equivalent', async () => {
    const { snapshot: value, source } = snapshot();
    const result = await assessUrlRewrite(value, source, new Date('2026-07-20T00:00:00.000Z'), 60_000, async (_source, url) => {
      const evidence = passed(url);
      if (url === 'http://example.com/') evidence.toc!.summary!.tocCount = 3;
      return evidence;
    });
    expect(result).toMatchObject({ status: 'rejected-regression', reasonCode: 'CANDIDATE_RESULT_MISMATCH' });
  });

  it('keeps original URL when current original baseline fails', async () => {
    const { snapshot: value, source } = snapshot();
    const result = await assessUrlRewrite(value, source, new Date('2026-07-20T00:00:00.000Z'), 60_000, async (_source, url) => ({ checkedUrl: url, connectivity: { status: 'failed', reasonCode: 'timeout' }, redirects: [] }));
    expect(result).toMatchObject({ status: 'unknown', reasonCode: 'NETWORK_TIMEOUT' });
  });
});
