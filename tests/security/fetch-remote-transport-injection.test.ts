import { describe, expect, it } from 'vitest';
import type { SecureHttpTransport } from '../../src/core/secure-http-client.js';
import { fetchRemoteJson, fetchWithMeta } from '../../src/core/fetch-remote.js';

describe('fetchWithMeta secure transport boundary', () => {
  it('uses an injected secure transport instead of global fetch', async () => {
    const calls: string[] = [];
    const transport: SecureHttpTransport = {
      async fetch(url) {
        calls.push(url);
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '[{"bookSourceName":"fixture"}]',
          requestedUrl: url,
          resolvedUrl: url,
          redirected: false,
          redirectCount: 0,
          error: null,
          timing: { dnsLookupMs: 0, connectMs: 0, tlsHandshakeMs: 0, firstByteMs: 0, totalMs: 0 },
        };
      },
    };

    const result = await fetchWithMeta('https://fixture.invalid/sources.json', 1_000, { transport });

    expect(calls).toEqual(['https://fixture.invalid/sources.json']);
    expect(result.status).toBe(200);
    expect(result.jsonOk).toBe(true);
    expect(result.data).toEqual([{ bookSourceName: 'fixture' }]);
  });

  it('converts an injected transport rejection into structured fetch metadata', async () => {
    const transport: SecureHttpTransport = {
      async fetch() { throw new Error('offline fixture connection failed'); },
    };

    await expect(fetchWithMeta('https://fixture.invalid/failure.json', 1_000, { transport }))
      .resolves.toMatchObject({ error: 'offline fixture connection failed', errorCode: 'REMOTE_FETCH_FAILED', status: 0 });
  });

  it('passes the injected transport through fetchRemoteJson', async () => {
    const transport: SecureHttpTransport = {
      async fetch(url) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '[{"bookSourceName":"fixture"}]',
          requestedUrl: url,
          resolvedUrl: url,
          redirected: false,
          redirectCount: 0,
          error: null,
          timing: { dnsLookupMs: 0, connectMs: 0, tlsHandshakeMs: 0, firstByteMs: 0, totalMs: 0 },
        };
      },
    };

    await expect(fetchRemoteJson('https://fixture.invalid/sources.json', 1_000, { transport }))
      .resolves.toEqual([{ bookSourceName: 'fixture' }]);
  });
});
