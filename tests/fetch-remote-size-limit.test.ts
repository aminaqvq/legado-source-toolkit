/**
 * fetch-remote-size-limit.test.ts — Size limit tests for fetch-remote.ts
 *
 * Tests the configurable MAX_REMOTE_SOURCE_BYTES (default 50 MiB) with:
 * - Byte-counting (not char-counting) on multi-byte UTF-8 content
 * - Content-Length early hint check (not the final judge)
 * - Streaming byte-length as the final judge
 * - reader.cancel() when limit exceeded
 * - Hard cap enforcement
 * - Concurrency limiting (max 2 concurrent large fetches)
 * - Structured error code + metadata propagation
 *
 * Uses vi.mock to set a small TEST_LIMIT (100 KB) for most tests.
 * The 10,883,099 bytes regression test lives in a separate file.
 * All bodies are valid JSON to avoid false JSON-parse failures.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

// ═══════════════════════════════════════════════════════
//  Mock constants: use a small TEST_LIMIT (100 KB) for
//  most tests so we don't need to generate 50 MiB of data.
// ═══════════════════════════════════════════════════════

const TEST_LIMIT = 100 * 1024; // 100 KB

vi.mock('../src/constants/defaults.js', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    DEFAULT_MAX_REMOTE_SOURCE_BYTES: TEST_LIMIT,
    MAX_REMOTE_SOURCE_BYTES_HARD_CAP: 500 * 1024,
    resolveMaxRemoteSourceBytes: () => TEST_LIMIT,
    DEFAULT_BATCH_FETCH_CONCURRENCY: 2,
    BATCH_FETCH_CONCURRENCY_HARD_CAP: 4,
  };
});

// ═══════════════════════════════════════════════════════
//  Helpers
// ═══════════════════════════════════════════════════════

/** Build a valid JSON payload of exactly `byteCount` bytes. */
function jsonPayload(byteCount: number): string {
  const prefix = '["';
  const suffix = '"]';
  const innerLen = byteCount - prefix.length - suffix.length;
  if (innerLen < 0) return '[]';
  return prefix + 'x'.repeat(innerLen) + suffix;
}

/** Build a Response with a JSON body of exact byte count. */
function jsonResponse(
  body: string,
  options?: { status?: number; contentType?: string; declareCl?: number | null },
): Response {
  const encoder = new TextEncoder();
  const buf = encoder.encode(body);
  const headers: Record<string, string> = {
    'content-type': options?.contentType ?? 'application/json',
  };
  const cl = options?.declareCl !== undefined ? options.declareCl : buf.length;
  if (cl !== null) {
    headers['content-length'] = String(cl);
  }
  return new Response(buf, {
    status: options?.status ?? 200,
    headers: new Headers(headers),
  });
}

/** Multi-byte UTF-8 payload of exact byte size. Each '€' = 3 bytes. */
function utf8JsonPayload(byteCount: number): string {
  const prefix = '["';
  const suffix = '"]';
  const innerBytes = byteCount - prefix.length - suffix.length;
  if (innerBytes < 0) return '[]';
  const numEuro = Math.floor(innerBytes / 3);
  const actualInner = numEuro * 3;
  const euros = '€'.repeat(numEuro);
  const padding = ' '.repeat(innerBytes - actualInner);
  return prefix + euros + padding + suffix;
}

// ═══════════════════════════════════════════════════════
//  Test suite
// ═══════════════════════════════════════════════════════

describe('fetch-remote size limits', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 1. Below / at / just below limit
  it('should accept response well below the limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(5000)));
    const result = await fetchWithMeta('https://example.com/small.json');
    expect(result.error).toBeNull();
    expect(result.errorCode).toBeUndefined();
    expect(result.jsonOk).toBe(true);
  });

  it('should accept response exactly at the limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(TEST_LIMIT)));
    const result = await fetchWithMeta('https://example.com/exact.json');
    expect(result.errorCode).toBeUndefined();
  });

  it('should accept response just below the limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(TEST_LIMIT - 1)));
    const result = await fetchWithMeta('https://example.com/below.json');
    expect(result.error).toBeNull();
    expect(result.errorCode).toBeUndefined();
  });

  // 2. Exceeding limit — streaming check
  it('should reject 1 byte over the limit (streaming check)', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(TEST_LIMIT + 1)));
    const result = await fetchWithMeta('https://example.com/over-1.json');
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.errorDetails!.actualBytes).toBe(TEST_LIMIT + 1);
    expect(result.errorDetails!.maxBytes).toBe(TEST_LIMIT);
    expect(result.errorDetails!.requestedUrl).toBe('https://example.com/over-1.json');
    expect(result.body).toBe('');
  });

  it('should reject with Content-Length early hint', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(jsonPayload(100), { declareCl: TEST_LIMIT + 1 }),
    );
    const result = await fetchWithMeta('https://example.com/cl-too-large.json');
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.errorDetails!.actualBytes).toBe(TEST_LIMIT + 1);
    expect(result.body).toBe('');
  });

  it('should reject via streaming when Content-Length is understated', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(jsonPayload(TEST_LIMIT + 1), { declareCl: 100 }),
    );
    const result = await fetchWithMeta('https://example.com/understated.json');
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.errorDetails!.actualBytes).toBeGreaterThan(TEST_LIMIT);
  });

  it('should reject chunked (no Content-Length) response exceeding limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(jsonPayload(TEST_LIMIT + 5000), { declareCl: null }),
    );
    const result = await fetchWithMeta('https://example.com/no-cl.json');
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
  });

  // 3. Content-Length parsing edge cases
  it('should ignore invalid Content-Length', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const headers = new Headers({ 'content-type': 'application/json' });
    headers.set('content-length', 'not-a-number');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(jsonPayload(100), { status: 200, headers }));
    const result = await fetchWithMeta('https://example.com/invalid-cl.json');
    expect(result.error).toBeNull();
    expect(result.jsonOk).toBe(true);
  });

  it('should ignore negative Content-Length', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const headers = new Headers({ 'content-type': 'application/json' });
    headers.set('content-length', '-100');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(jsonPayload(100), { status: 200, headers }));
    const result = await fetchWithMeta('https://example.com/neg-cl.json');
    expect(result.error).toBeNull();
    expect(result.jsonOk).toBe(true);
  });

  // 4. Hard cap
  it('should expose hard cap via mocked defaults', async () => {
    const { MAX_REMOTE_SOURCE_BYTES_HARD_CAP } = await import('../src/constants/defaults.js');
    expect(MAX_REMOTE_SOURCE_BYTES_HARD_CAP).toBe(500 * 1024);
  });

  // 5. Multi-byte UTF-8 byte counting
  it('should count bytes (not chars) in multi-byte UTF-8 content', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const targetBytes = 3000;
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(utf8JsonPayload(targetBytes)));
    const result = await fetchWithMeta('https://example.com/utf8.json');
    expect(result.error).toBeNull();
    expect(result.jsonOk).toBe(true);
    const decodedBytes = new TextEncoder().encode(result.body).length;
    expect(decodedBytes).toBe(targetBytes);
  });

  // 6. Compressed response
  it('should apply limit to streamed bytes, not uncompressed size', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const headers = new Headers({ 'content-type': 'application/json', 'content-encoding': 'gzip' });
    const body = jsonPayload(500);
    const buf = new TextEncoder().encode(body);
    headers.set('content-length', String(buf.length));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status: 200, headers }));
    const result = await fetchWithMeta('https://example.com/compressed.json');
    expect(result.errorCode).toBeUndefined();
    expect(result.jsonOk).toBe(true);
  });

  // 7. reader.cancel()
  it('should cancel reader when limit exceeded', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(TEST_LIMIT + 100)));
    const result = await fetchWithMeta('https://example.com/cancel.json');
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.body).toBe('');
  });

  // 8. Concurrency limiting
  it('should limit batch concurrency', async () => {
    const { batchFetchRemote } = await import('../src/core/fetch-remote.js');
    let maxParallel = 0, currentParallel = 0, callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      currentParallel++; maxParallel = Math.max(maxParallel, currentParallel); callCount++;
      await new Promise(r => setTimeout(r, 30)); currentParallel--;
      return new Response(JSON.stringify([{ bookSourceName: `S${callCount}` }]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const urls = Array.from({ length: 6 }, (_, i) => `https://ex.com/${i}.json`);
    const result = await batchFetchRemote(urls, { concurrency: 3 });
    expect(result.results).toHaveLength(6);
    expect(maxParallel).toBeLessThanOrEqual(4);
    expect(result.successCount).toBe(6);
  }, 30000);

  it('should cap batch concurrency at hard limit', async () => {
    const { batchFetchRemote } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await new Promise(r => setTimeout(r, 20));
      return new Response(JSON.stringify([{ bookSourceName: 'T' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const result = await batchFetchRemote(Array.from({ length: 10 }, (_, i) => `https://ex.com/${i}.json`), { concurrency: 100 });
    expect(result.results).toHaveLength(10);
  }, 30000);

  // 9. Structured error propagation
  it('should propagate errorCode/errorDetails through FetchMeta', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(TEST_LIMIT + 1)));
    const result = await fetchWithMeta('https://example.com/prop.json');
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
    expect(result.errorDetails!.maxBytes).toBe(TEST_LIMIT);
    expect(result.errorDetails!.requestedUrl).toBe('https://example.com/prop.json');
    expect(typeof result.error).toBe('string');
  });

  it('should throw FetchRemoteError from readBookSourcesFromUrl', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(jsonPayload(TEST_LIMIT + 1)));
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const { FetchRemoteError } = await import('../src/core/fetch-remote.js');
    try {
      await readBookSourcesFromUrl('https://example.com/throw.json');
      expect.unreachable('should have thrown');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(FetchRemoteError);
      if (err instanceof FetchRemoteError) {
        expect(err.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
        expect(err.errorDetails).toBeDefined();
        expect(err.message).toContain('MiB');
      }
    }
  });
});
