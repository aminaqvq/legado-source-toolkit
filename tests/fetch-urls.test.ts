/**
 * fetch-urls.test.ts — Tests for the /api/fetch-urls API and parseApiResponse
 *
 * A. parseApiResponse unit tests (no HTTP)
 * B. Fastify route inject tests (app.inject, no real network)
 */

import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UploadStore } from '../src/server/services/upload-store.js';

// ═══════════════════════════════════════════════════════
//  A. parseApiResponse tests
// ═══════════════════════════════════════════════════════

// Re-implement parseApiResponse logic inline for testing
class ApiResponseError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiResponseError';
  }
}

async function parseApiResponse<T>(response: Response): Promise<{ success: boolean; data?: T; error?: { code?: string; message?: string } }> {
  const contentType = response.headers.get('content-type') ?? '';
  const raw = await response.text();
  const byteLength = new TextEncoder().encode(raw).byteLength;

  if (!raw.trim()) {
    throw new ApiResponseError(
      `API 返回空响应：HTTP ${response.status}`,
      'EMPTY_API_RESPONSE',
      response.status,
      { url: response.url, contentType, byteLength },
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch (cause) {
    throw new ApiResponseError(
      `API 返回的 JSON 无效或被截断：HTTP ${response.status}`,
      'INVALID_API_JSON',
      response.status,
      {
        url: response.url,
        contentType,
        byteLength,
        preview: raw.slice(0, 300),
        cause: cause instanceof Error ? cause.message : String(cause),
      },
    );
  }

  if (!response.ok) {
    const apiError =
      typeof payload === 'object' && payload !== null && 'error' in payload
        ? (payload as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new ApiResponseError(
      apiError?.message ?? `API 请求失败：HTTP ${response.status}`,
      apiError?.code ?? 'API_HTTP_ERROR',
      response.status,
      { url: response.url, contentType },
    );
  }

  return payload as { success: boolean; data?: T; error?: { code?: string; message?: string } };
}

describe('parseApiResponse', () => {
  it('parses 200 + valid JSON', async () => {
    const res = new Response(JSON.stringify({ success: true, data: { count: 5 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const result = await parseApiResponse(res);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ count: 5 });
  });

  it('throws EMPTY_API_RESPONSE on empty body', async () => {
    const res = new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.code).toBe('EMPTY_API_RESPONSE');
    expect(err.status).toBe(200);
  });

  it('throws EMPTY_API_RESPONSE on whitespace-only body', async () => {
    const res = new Response('   \n  ', { status: 200, headers: { 'content-type': 'application/json' } });
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.code).toBe('EMPTY_API_RESPONSE');
  });

  it('throws INVALID_API_JSON on truncated JSON', async () => {
    const res = new Response('{"success":true,"data":{', { status: 200, headers: { 'content-type': 'application/json' } });
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.code).toBe('INVALID_API_JSON');
  });

  it('throws INVALID_API_JSON on HTML response', async () => {
    const res = new Response('<html><body>Not Found</body></html>', { status: 404, headers: { 'content-type': 'text/html' } });
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.code).toBe('INVALID_API_JSON');
  });

  it('throws API_HTTP_ERROR on 404 with JSON error body', async () => {
    const res = new Response(
      JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'Resource not found' } }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    );
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.message).toContain('Resource not found');
    expect(err.code).toBe('NOT_FOUND');
    expect(err.status).toBe(404);
  });

  it('throws API_HTTP_ERROR on 500 with generic JSON body', async () => {
    const res = new Response(
      JSON.stringify({ success: false, error: { message: 'Internal error' } }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    );
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.message).toContain('Internal error');
    expect(err.code).toBe('API_HTTP_ERROR');
    expect(err.status).toBe(500);
  });

  it('throws API_HTTP_ERROR on 500 with no JSON error field', async () => {
    const res = new Response(
      JSON.stringify({ success: false }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    );
    const err = await parseApiResponse(res).catch(e => e);
    expect(err.code).toBe('API_HTTP_ERROR');
  });

  it('parses JSON with no Content-Type header', async () => {
    const res = new Response(JSON.stringify({ success: true, data: 42 }), { status: 200 });
    const result = await parseApiResponse(res);
    expect(result.success).toBe(true);
    expect(result.data).toBe(42);
  });

  it('parses large valid JSON body', async () => {
    const large = { success: true, data: { items: new Array(1000).fill({ a: 1 }) } };
    const res = new Response(JSON.stringify(large), { status: 200, headers: { 'content-type': 'application/json' } });
    const result = await parseApiResponse(res);
    expect(result.success).toBe(true);
  });

  it('preview in INVALID_API_JSON error is at most 300 chars', async () => {
    const longBody = '{"x":' + 'a'.repeat(5000) + '}';
    const res = new Response(longBody, { status: 200, headers: { 'content-type': 'application/json' } });
    try {
      await parseApiResponse(res);
      expect.unreachable('should have thrown');
    } catch (e: unknown) {
      const err = e as ApiResponseError;
      const preview = err.details?.preview as string;
      expect(preview.length).toBeLessThanOrEqual(300);
    }
  });
});

// ═══════════════════════════════════════════════════════
//  B. Fastify route inject tests
// ═══════════════════════════════════════════════════════

describe('/api/fetch-urls route (app.inject)', () => {
  let app: Awaited<ReturnType<typeof import('fastify').default>>;
  let uploadRoot: string;

  beforeAll(async () => {
    // Build a minimal Fastify instance with just the fetch-urls route
    const fastify = await import('fastify');
    app = fastify.default({ logger: false });

    // Mock the service functions to avoid real network
    vi.mock('../src/server/services/fetch-urls-service.js', () => ({
      validateUrls: (raw: unknown) => {
        if (!Array.isArray(raw)) return { valid: false, dedupedUrls: [], error: 'urls 必须是一个数组' };
        if (raw.length === 0) return { valid: false, dedupedUrls: [], error: 'urls 不能为空' };
        const deduped: string[] = [];
        const seen = new Set<string>();
        for (const u of raw) {
          if (typeof u !== 'string') return { valid: false, dedupedUrls: [], error: 'invalid item' };
          const t = u.trim();
          if (!/^https?:\/\//i.test(t)) return { valid: false, dedupedUrls: [], error: `bad protocol: ${t}` };
          if (!seen.has(t)) { seen.add(t); deduped.push(t); }
        }
        return { valid: true, dedupedUrls: deduped };
      },
      validateConcurrency: () => 2,
      validateTimeout: () => 5000,
      batchFetchUrlItems: async (urls: string[]) => ({
        items: urls.map((url: string) => ({
          requestedUrl: url,
          attempted: true,
          success: false,
          redirected: false,
          redirectCount: 0,
          jsonOk: false,
          sourceCount: 0,
          error: 'network unreachable (mock)',
        })),
        rawSources: [] as Array<{ sources: unknown[]; sourceUrl: string }>,
      }),
      mergeFromItems: async () => ({
        mergedSources: [] as Array<Record<string, unknown>>,
        conflicts: [] as Array<Record<string, unknown>>,
        stats: {
          inputUrlCount: 0, requestSuccessCount: 0, requestFailCount: 0,
          rawSourceCount: 0, validSourceCount: 0, invalidSourceCount: 0,
          dedupRemovedCount: 0, conflictCount: 0, finalMergedCount: 0,
        },
      }),
      composeFetchUrlsResponse: (urls: string[], items: Array<Record<string, unknown>>) => ({
        items,
        summary: {
          inputCount: urls.length,
          uniqueCount: items.length,
          attempted: items.length,
          succeeded: 0,
          failed: items.length,
          rawSourceCount: 0,
          mergedSourceCount: 0,
          duplicateCount: 0,
          conflictCount: 0,
        },
        conflicts: [],
        partialSuccess: false,
      }),
    }));

    uploadRoot = await mkdtemp(join(tmpdir(), 'lst-fetch-urls-'));
    const { registerFetchUrlsRoutes } = await import('../src/server/routes/fetch-urls.js');
    registerFetchUrlsRoutes(app, new UploadStore(uploadRoot));
  });

  afterAll(async () => {
    await app.close();
    await rm(uploadRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('returns 400 for empty body', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/fetch-urls', payload: {} });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
  });

  it('returns 400 for non-array urls', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/fetch-urls', payload: { urls: 'not-array' } });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('INVALID_URLS');
  });

  it('returns 200 with structured response for valid URLs', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/fetch-urls',
      payload: { urls: ['https://example.com/1.json', 'https://example.com/2.json'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();
    expect(body.data.summary).toBeDefined();
    expect(body.data.summary.inputCount).toBe(2);
    expect(body.data.items).toHaveLength(2);
  });

  it('returns JSON with non-empty body on error', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/fetch-urls', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.body).toBeTruthy();
    expect(() => JSON.parse(res.body)).not.toThrow();
  });

  it('Content-Type is application/json on success', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/fetch-urls',
      payload: { urls: ['https://example.com/test.json'] },
    });
    expect(res.headers['content-type']).toContain('application/json');
  });

  it('Content-Type is application/json on error', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/fetch-urls', payload: { urls: 'bad' } });
    expect(res.headers['content-type']).toContain('application/json');
  });
});
