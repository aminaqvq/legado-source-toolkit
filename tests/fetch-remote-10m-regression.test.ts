/**
 * fetch-remote-10m-regression.test.ts — 10,883,099 bytes regression test
 *
 * Tests the real default 50 MiB limit against a ~10.8 MiB response.
 * Lives in its own file because it must NOT use the vi.mock from
 * fetch-remote-size-limit.test.ts.
 */

import { describe, it, expect } from 'vitest';
import { FakeSecureHttpTransport } from './helpers/fake-secure-http-transport.js';

describe('fetch-remote 10.8 MiB regression', () => {
  it('should accept 10,883,099 bytes within the real 50 MiB default limit', async () => {
    // Import the real module (no mock active in this file)
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

    const bodySize = 10_883_099;
    const encoder = new TextEncoder();
    const prefix = '["';
    const suffix = '"]';
    const innerLen = bodySize - prefix.length - suffix.length;
    const inner = 'x'.repeat(Math.max(0, innerLen));
    const bodyStr = prefix + inner + suffix;
    const buf = encoder.encode(bodyStr);
    const actualBodySize = buf.length;

    const transport = new FakeSecureHttpTransport(() => ({
      status: 200,
      body: bodyStr,
      headers: { 'content-type': 'application/json', 'content-length': String(actualBodySize) },
    }));

    const result = await fetchWithMeta('https://fixture.invalid/10m-regression.json', 15_000, { transport });
    // No size-related error for a 10.8 MiB response under the 50 MiB limit
    expect(result.errorCode).toBeUndefined();
    expect(result.body.length).toBeGreaterThan(0);
  }, 60000);
});
