import { describe, expect, it } from 'vitest';
import { FakeSecureHttpTransport } from './helpers/fake-secure-http-transport.js';

function fixture(body: string, options: { status?: number; headers?: Record<string, string>; redirected?: boolean; redirectCount?: number; resolvedUrl?: string } = {}) {
  return new FakeSecureHttpTransport(url => ({
    status: options.status ?? 200,
    body,
    headers: options.headers ?? { 'content-type': 'application/json' },
    redirected: options.redirected ?? false,
    redirectCount: options.redirectCount ?? 0,
    resolvedUrl: options.resolvedUrl ?? url,
  }));
}

describe('fetchWithMeta transport result semantics', () => {
  it.each([301, 302, 303, 307, 308])('preserves completed %i redirect metadata', async status => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const transport = fixture('[{"bookSourceName":"Test"}]', {
      status: 200,
      redirected: true,
      redirectCount: 1,
      resolvedUrl: 'https://cdn.fixture.invalid/data.json',
    });
    const result = await fetchWithMeta('https://origin.fixture.invalid/data.json', 1_000, { transport });
    expect(result).toMatchObject({ requestedUrl: 'https://origin.fixture.invalid/data.json', redirected: true, redirectCount: 1, resolvedUrl: 'https://cdn.fixture.invalid/data.json', jsonOk: true });
    expect(status).toBeGreaterThanOrEqual(301);
  });

  it('keeps non-redirect 3xx responses as final results', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const result = await fetchWithMeta('https://fixture.invalid/choices', 1_000, { transport: fixture('{"a":1}', { status: 300 }) });
    expect(result).toMatchObject({ status: 300, redirected: false, redirectCount: 0, jsonOk: true });
  });

  it('reports HTML errors after a completed redirect', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const result = await fetchWithMeta('https://origin.fixture.invalid/error', 1_000, {
      transport: fixture('<html><body>Not Found</body></html>', { status: 404, headers: { 'content-type': 'text/html' }, redirected: true, redirectCount: 1, resolvedUrl: 'https://cdn.fixture.invalid/error' }),
    });
    expect(result).toMatchObject({ status: 404, redirected: true, jsonOk: false });
    expect(result.error).toContain('HTML');
  });

  it('parses JSON independent of extension or Content-Type', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    for (const [path, contentType] of [['api/sources?id=1', 'application/json'], ['sources.txt', 'text/plain'], ['data.bin', 'application/octet-stream']] as const) {
      const result = await fetchWithMeta(`https://fixture.invalid/${path}`, 1_000, { transport: fixture('[{"bookSourceName":"Test"}]', { headers: { 'content-type': contentType } }) });
      expect(result.jsonOk).toBe(true);
    }
  });

  it('extracts supported wrapper shapes in batch without network access', async () => {
    const { batchFetchAndExtractSources } = await import('../src/core/fetch-remote.js');
    const transport = new FakeSecureHttpTransport(url => url.includes('/wrapped')
      ? { body: '{"data":[{"bookSourceName":"Wrapped","bookSourceUrl":"https://wrapped.invalid"}]}' }
      : { body: '[{"bookSourceName":"Direct","bookSourceUrl":"https://direct.invalid"}]' });
    const result = await batchFetchAndExtractSources(['https://fixture.invalid/wrapped', 'https://fixture.invalid/direct'], { concurrency: 1, transport });
    expect(result).toMatchObject({ totalRaw: 2, totalValid: 2, totalInvalid: 0 });
    expect(result.allSources).toHaveLength(2);
  });

  it('supports wrapper and direct-array imports through the injected transport', async () => {
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const wrapped = await readBookSourcesFromUrl('https://fixture.invalid/wrapped', 1_000, {
      transport: fixture('{"sources":[{"bookSourceName":"Wrapped","bookSourceUrl":"https://wrapped.invalid"}]}'),
    });
    const direct = await readBookSourcesFromUrl('https://fixture.invalid/direct', 1_000, {
      transport: fixture('[{"bookSourceName":"Direct","bookSourceUrl":"https://direct.invalid"}]'),
    });
    expect(wrapped.sources).toHaveLength(1);
    expect(direct.sources).toHaveLength(1);
  });

  it('reports an empty response body instead of treating it as JSON', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const result = await fetchWithMeta('https://fixture.invalid/empty', 1_000, { transport: fixture('') });
    expect(result.jsonOk).toBe(false);
    expect(result.error).toContain('Empty');
  });
});
