/**
 * fetch-urls-service.test.ts — Tests for fetch-urls-service.ts
 *
 * Covers the full orchestration: fetch → parse → extract → merge → compose.
 * Each URL is fetched independently and failures are isolated.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

afterEach(() => { vi.restoreAllMocks(); });

// Mock SSRF check to always pass — test domains aren't reachable in CI
vi.mock('../src/core/validate-online.js', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    isSafeURL: async () => ({ safe: true, error: null }),
  };
});

// ── Helper: valid book source JSON ──

function sourceJson(...names: string[]): string {
  return JSON.stringify(names.map((name, i) => ({
    bookSourceName: name,
    bookSourceUrl: `https://source${i}.com`,
    bookSourceType: 0,
  })));
}

// ═══════════════════════════════════════════════════════
//  Test suite
// ═══════════════════════════════════════════════════════

describe('fetch-urls-service', () => {
  // ── Input validation ──

  describe('validateUrls', () => {
    it('should reject non-array input', async () => {
      const { validateUrls } = await import('../src/server/services/fetch-urls-service.js');
      expect(validateUrls('string').valid).toBe(false);
      expect(validateUrls(null).valid).toBe(false);
      expect(validateUrls(undefined).valid).toBe(false);
      expect(validateUrls({}).valid).toBe(false);
    });

    it('should reject empty array', async () => {
      const { validateUrls } = await import('../src/server/services/fetch-urls-service.js');
      expect(validateUrls([]).valid).toBe(false);
    });

    it('should reject non-http URLs', async () => {
      const { validateUrls } = await import('../src/server/services/fetch-urls-service.js');
      expect(validateUrls(['ftp://bad.com']).valid).toBe(false);
      expect(validateUrls(['file:///local.json']).valid).toBe(false);
    });

    it('should deduplicate and preserve order', async () => {
      const { validateUrls } = await import('../src/server/services/fetch-urls-service.js');
      const result = validateUrls([
        'https://a.com',
        'https://b.com',
        'https://a.com',
        'https://c.com',
      ]);
      expect(result.valid).toBe(true);
      expect(result.dedupedUrls).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
    });

    it('should reject more than 20 URLs', async () => {
      const { validateUrls } = await import('../src/server/services/fetch-urls-service.js');
      const urls = Array.from({ length: 21 }, (_, i) => `https://${i}.com`);
      expect(validateUrls(urls).valid).toBe(false);
    });

    it('should accept valid URLs', async () => {
      const { validateUrls } = await import('../src/server/services/fetch-urls-service.js');
      const urls = ['https://a.com', 'https://b.com'];
      const result = validateUrls(urls);
      expect(result.valid).toBe(true);
      expect(result.dedupedUrls).toEqual(urls);
    });
  });

  describe('validateConcurrency', () => {
    it('should clamp to 1–4 range', async () => {
      const { validateConcurrency } = await import('../src/server/services/fetch-urls-service.js');
      expect(validateConcurrency(0)).toBe(2);   // below min → default
      expect(validateConcurrency(1)).toBe(1);
      expect(validateConcurrency(2)).toBe(2);
      expect(validateConcurrency(4)).toBe(4);
      expect(validateConcurrency(100)).toBe(4); // capped
      expect(validateConcurrency('abc')).toBe(2); // invalid → default
    });
  });

  describe('validateTimeout', () => {
    it('should clamp to 5000–60000 range', async () => {
      const { validateTimeout } = await import('../src/server/services/fetch-urls-service.js');
      expect(validateTimeout(0)).toBe(5000);
      expect(validateTimeout(1000)).toBe(5000);
      expect(validateTimeout(5000)).toBe(5000);
      expect(validateTimeout(15000)).toBe(15000);
      expect(validateTimeout(60000)).toBe(60000);
      expect(validateTimeout(120000)).toBe(60000);
      expect(validateTimeout('abc')).toBe(15000);
    });
  });

  // ── batchFetchUrlItems — isolation ──

  describe('batchFetchUrlItems — isolation', () => {
    it('should return items for each URL, all failed', async () => {
      const { batchFetchUrlItems } = await import('../src/server/services/fetch-urls-service.js');

      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNRESET'));

      const urls = ['https://a.com/1.json', 'https://b.com/2.json', 'https://c.com/3.json'];
      const { items } = await batchFetchUrlItems(urls, { timeoutMs: 5000, concurrency: 2 });

      expect(items).toHaveLength(3);
      for (const item of items) {
        expect(item.attempted).toBe(true);
        expect(item.success).toBe(false);
        expect(item.error).toContain('Fetch failed');
      }
    });

    it('should not stop on first failure — all 5 URLs attempted', async () => {
      const { batchFetchUrlItems } = await import('../src/server/services/fetch-urls-service.js');

      let callCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        callCount++;
        throw new Error(`ECONNRESET ${callCount}`);
      });

      const urls = Array.from({ length: 5 }, (_, i) => `https://${i}.com/data.json`);
      const { items } = await batchFetchUrlItems(urls);

      expect(items).toHaveLength(5);
      expect(callCount).toBe(5);
      for (const item of items) {
        expect(item.success).toBe(false);
      }
    });

    it('should mix success and failure — 1 OK + 1 fail', async () => {
      const { batchFetchUrlItems } = await import('../src/server/services/fetch-urls-service.js');

      let callCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return new Response(sourceJson('SourceA'), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error('ECONNRESET');
      });

      const urls = ['https://cdn.example.com/sources.json', 'https://yckceo.com/bad.json'];
      const { items, rawSources } = await batchFetchUrlItems(urls);

      expect(items).toHaveLength(2);
      expect(items[0].success).toBe(true);
      expect(items[0].sourceCount).toBe(1);
      expect(items[0].error).toBeUndefined();
      expect(items[1].success).toBe(false);
      expect(items[1].error).toContain('Fetch failed');

      expect(rawSources).toHaveLength(1);
      expect(rawSources[0].sourceUrl).toBe('https://cdn.example.com/sources.json');
    });
  });

  // ── Full orchestration ──

  describe('full orchestration', () => {
    it('should merge sources from successful URLs only', async () => {
      const { batchFetchUrlItems, mergeFromItems, composeFetchUrlsResponse } = await import('../src/server/services/fetch-urls-service.js');

      let callCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return new Response(sourceJson('SourceA', 'SourceB'), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        throw new Error('ECONNRESET');
      });

      const urls = ['https://cdn.example.com/ok.json', 'https://yckceo.com/bad.json'];
      const { items, rawSources } = await batchFetchUrlItems(urls);
      const fusionResult = await mergeFromItems(rawSources);
      const response = composeFetchUrlsResponse(urls, items, fusionResult);

      expect(response.items).toHaveLength(2);
      expect(response.items[0].success).toBe(true);
      expect(response.items[1].success).toBe(false);
      expect(response.summary.mergedSourceCount).toBe(2);
      expect(response.summary.succeeded).toBe(1);
      expect(response.summary.failed).toBe(1);
      expect(response.summary.inputCount).toBe(2);
      expect(response.summary.uniqueCount).toBe(2);
      expect(response.summary.attempted).toBe(2);
      expect(response.summary.rawSourceCount).toBe(2);
      expect(response.partialSuccess).toBe(true);
    });

    it('should handle all failures — summary reflects 0 success', async () => {
      const { batchFetchUrlItems, mergeFromItems, composeFetchUrlsResponse } = await import('../src/server/services/fetch-urls-service.js');

      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

      const urls = ['https://a.com/1.json', 'https://b.com/2.json', 'https://c.com/3.json'];
      const { items, rawSources } = await batchFetchUrlItems(urls);
      const fusionResult = await mergeFromItems(rawSources);
      const response = composeFetchUrlsResponse(urls, items, fusionResult);

      expect(response.items).toHaveLength(3);
      expect(response.items.every(i => !i.success)).toBe(true);
      expect(response.summary.succeeded).toBe(0);
      expect(response.summary.failed).toBe(3);
      expect(response.summary.attempted).toBe(3);
      expect(response.summary.mergedSourceCount).toBe(0);
      expect(response.inputArtifact).toBeUndefined();
      expect(response.partialSuccess).toBeUndefined();
    });

    it('should handle empty rawSources gracefully', async () => {
      const { mergeFromItems } = await import('../src/server/services/fetch-urls-service.js');
      const result = await mergeFromItems([]);
      expect(result.mergedSources).toHaveLength(0);
      expect(result.conflicts).toHaveLength(0);
      expect(result.stats.finalMergedCount).toBe(0);
    });
  });
});
