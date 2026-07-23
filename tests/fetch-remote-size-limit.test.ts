import { describe, expect, it, vi } from 'vitest';
import { FakeSecureHttpTransport } from './helpers/fake-secure-http-transport.js';

const TEST_LIMIT = 100 * 1024;

vi.mock('../src/constants/defaults.js', async importOriginal => ({
  ...(await importOriginal()),
  DEFAULT_MAX_REMOTE_SOURCE_BYTES: TEST_LIMIT,
  MAX_REMOTE_SOURCE_BYTES_HARD_CAP: 500 * 1024,
  resolveMaxRemoteSourceBytes: () => TEST_LIMIT,
  DEFAULT_BATCH_FETCH_CONCURRENCY: 2,
  BATCH_FETCH_CONCURRENCY_HARD_CAP: 4,
}));

function jsonPayload(byteCount: number): string {
  return `["${'x'.repeat(Math.max(0, byteCount - 4))}"]`;
}

function transportFor(body: string, extra: Record<string, unknown> = {}) {
  return new FakeSecureHttpTransport(() => ({ body, ...extra }));
}

describe('fetch-remote size limits', () => {
  it('accepts responses at or below the configured byte limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    for (const size of [5_000, TEST_LIMIT - 1, TEST_LIMIT]) {
      const result = await fetchWithMeta(`https://fixture.invalid/${size}.json`, 1_000, { transport: transportFor(jsonPayload(size)) });
      expect(result.error).toBeNull();
      expect(result.jsonOk).toBe(true);
    }
  });

  it('rejects a decoded response one byte above the configured limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const result = await fetchWithMeta('https://fixture.invalid/over.json', 1_000, { transport: transportFor(jsonPayload(TEST_LIMIT + 1)) });
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.errorDetails).toMatchObject({ actualBytes: TEST_LIMIT + 1, maxBytes: TEST_LIMIT });
    expect(result.body).toBe('');
  });

  it('counts UTF-8 bytes instead of JavaScript characters', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const body = `["${'€'.repeat(3_000)}"]`;
    const result = await fetchWithMeta('https://fixture.invalid/utf8.json', 1_000, { transport: transportFor(body) });
    expect(result.error).toBeNull();
    expect(Buffer.byteLength(result.body)).toBe(Buffer.byteLength(body));
  });

  it('propagates transport body-limit errors as structured remote errors', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const transport = transportFor('', { error: `response body exceeds ${TEST_LIMIT} bytes`, errorCode: 'BODY_TOO_LARGE' });
    const result = await fetchWithMeta('https://fixture.invalid/limited.json', 1_000, { transport });
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.errorDetails?.maxBytes).toBe(TEST_LIMIT);
  });

  it('limits batch concurrency while preserving all results', async () => {
    const { batchFetchRemote } = await import('../src/core/fetch-remote.js');
    let current = 0;
    let maximum = 0;
    const transport = new FakeSecureHttpTransport(async () => {
      current++;
      maximum = Math.max(maximum, current);
      await new Promise(resolve => setTimeout(resolve, 10));
      current--;
      return { body: '[{"bookSourceName":"fixture"}]' };
    });
    const result = await batchFetchRemote(Array.from({ length: 6 }, (_, i) => `https://fixture.invalid/${i}.json`), { concurrency: 3, transport });
    expect(maximum).toBeLessThanOrEqual(4);
    expect(result.successCount).toBe(6);
  });

  it('raises FetchRemoteError with the body-limit metadata through readBookSourcesFromUrl', async () => {
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const transport = transportFor(jsonPayload(TEST_LIMIT + 1));
    await expect(readBookSourcesFromUrl('https://fixture.invalid/throw.json', 1_000, { transport }))
      .rejects.toMatchObject({ name: 'FetchRemoteError', errorCode: 'REMOTE_SOURCE_TOO_LARGE' });
  });
});
