import { describe, expect, it } from 'vitest';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { assessUrlRewrite, isUrlRewriteSecurityConnectivityFailure } from '../src/core/url-rewrite.js';

function source(url: string) {
  const snapshot = buildValidationSnapshot([{ originalIndex: 0, sourceId: 'source', status: 'verified', originalSource: { bookSourceUrl: url }, assessment: { sourceId: 'source', status: 'verified', primaryReason: 'VERIFIED_FULL_CHAIN', reasons: ['VERIFIED_FULL_CHAIN'], evidence: [], capabilities: { structurePassed: true, connectivityPassed: true, searchPassed: true, detailPassed: true, tocPassed: true, contentPassed: true }, checkedAt: '2026-07-20T00:00:00.000Z' } }]);
  return { snapshot, source: snapshot.sources[0] };
}

describe('URL rewrite security fail-closed guards', () => {
  it.each([
    ['secure client private-address block', 'Error: DNS resolved to private address'],
    ['redirect security block', 'Error: request blocked by SSRF policy'],
    ['remote address binding failure', 'Error: Remote address 10.0.0.1 differs from resolved address 198.51.100.1'],
  ])('preserves security meaning from connectivity detail: %s', (_label, detail) => {
    expect(isUrlRewriteSecurityConnectivityFailure(detail)).toBe(true);
    expect(isUrlRewriteSecurityConnectivityFailure('Error: ECONNRESET')).toBe(false);
  });
  it.each([
    ['localhost', 'HTTP://LOCALHOST:80/#x'],
    ['IPv4 loopback', 'HTTP://127.0.0.1:80/#x'],
    ['IPv6 loopback', 'HTTP://[::1]:80/#x'],
    ['link local', 'HTTP://169.254.169.254:80/#x'],
    ['cloud metadata', 'HTTP://169.254.169.254:80/#fragment'],
  ])('rejects generated candidate on %s before it can be validated or applied', async (_label, url) => {
    const { snapshot, source: snapshotSource } = source(url);
    const result = await assessUrlRewrite(snapshot, snapshotSource);
    expect(result.status).toBe('rejected-security');
    expect(result.verificationLevel).toBe('none');
  });

  it('allows the proxy/TUN compatibility range as a literal candidate', async () => {
    const { snapshot, source: snapshotSource } = source('HTTP://198.18.0.58:80/#x');
    const result = await assessUrlRewrite(snapshot, snapshotSource, new Date('2026-07-20T00:00:00.000Z'), 60_000, async checkedUrl => ({
      checkedUrl,
      connectivity: { status: 'passed' as const },
      search: { status: 'passed' as const, summary: { resultCount: 1 } },
      detail: { status: 'passed' as const },
      toc: { status: 'passed' as const, summary: { tocCount: 1 } },
      content: { status: 'passed' as const, summary: { contentLength: 100 } },
      redirects: [],
    }));
    expect(result.status).toBe('verified-safe');
  });

  it.each(['file:///tmp/x', 'data:text/plain,x', 'javascript:alert(1)', 'https://name:password@example.com/path'])('does not create a writeable candidate for %s', async url => {
    const { snapshot, source: snapshotSource } = source(url);
    const result = await assessUrlRewrite(snapshot, snapshotSource);
    expect(result.status).toBe('rejected-security');
    expect(result.candidateUrl).toBeUndefined();
  });

  it('classifies an SSRF-blocked candidate request as rejected-security rather than unknown', async () => {
    const { snapshot, source: snapshotSource } = source('HTTP://EXAMPLE.COM:80/#x');
    const fullChain = (checkedUrl: string) => ({
      checkedUrl,
      connectivity: { status: 'passed' as const },
      search: { status: 'passed' as const, summary: { resultCount: 1, extractedFields: ['items'] } },
      detail: { status: 'passed' as const, summary: { extractedFields: ['name', 'tocUrl'] } },
      toc: { status: 'passed' as const, summary: { tocCount: 1 } },
      content: { status: 'passed' as const, summary: { contentLength: 100 } },
      redirects: [],
    });
    const result = await assessUrlRewrite(snapshot, snapshotSource, new Date('2026-07-20T00:00:00.000Z'), 60_000, async (_source, checkedUrl) => checkedUrl === 'http://example.com/'
      ? { checkedUrl, connectivity: { status: 'failed' as const, reasonCode: 'ssrf_blocked' }, redirects: [] }
      : fullChain(checkedUrl));

    expect(result).toMatchObject({ status: 'rejected-security', reasonCode: 'CANDIDATE_REDIRECT_UNSAFE' });
    expect(result.transformationEvent).toBeUndefined();
  });

  it.each([
    ['cookie jar', { enabledCookieJar: true }],
    ['login', { loginUrl: 'https://login.example.com' }],
    ['webview', { searchUrl: 'https://example.com/search,{{key}},webView:true' }],
  ])('keeps original URL when %s prevents full-chain proof', async (_label, extra) => {
    const { snapshot, source: snapshotSource } = source('HTTP://EXAMPLE.COM:80/#x');
    Object.assign(snapshotSource.originalSource, extra);
    const result = await assessUrlRewrite(snapshot, snapshotSource);
    expect(result.status).toBe('unknown');
    expect(result.verificationLevel).toBe('none');
  });

  it.each(['unknown', 'complex_unverified', 'hard_invalid'] as const)('requires a verified full-chain baseline, not %s', async status => {
    const { snapshot, source: snapshotSource } = source('HTTP://EXAMPLE.COM:80/#x');
    snapshotSource.assessment.status = status;
    const result = await assessUrlRewrite(snapshot, snapshotSource);
    expect(result.status).toBe('unknown');
    expect(result.verificationLevel).toBe('none');
  });
});
