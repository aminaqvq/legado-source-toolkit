/**
 * fetch-remote-edge.test.ts — Edge-case tests for fetch-remote.ts v2.0 and fusion.ts
 *
 * NOTE: *.example.com resolves to 127.0.0.1 in this test environment, triggering SSRF blocks.
 * All redirect tests pass { allowPrivate: true } to bypass this. SSRF is tested separately.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

afterEach(() => { vi.restoreAllMocks(); });

// ═══════════════════════════════════════════════════════
//  Redirect status code tests
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta — redirect status codes', () => {
  const testData = [{ bookSourceName: 'Test', bookSourceUrl: 'https://test.com' }];
  const finalBody = JSON.stringify(testData);

  function testRedirectCode(status: number, label: string) {
    it(`should follow ${status} (${label}) redirect`, async () => {
      const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

      let callCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return new Response('', { status, headers: { location: 'https://cdn.example.com/data.json' } });
        }
        return new Response(finalBody, { status: 200, headers: { 'content-type': 'application/json' } });
      });

      const result = await fetchWithMeta('https://original.example.com/data.json', 15000, { allowPrivate: true });
      expect(result.redirected).toBe(true);
      expect(result.redirectCount).toBe(1);
      expect(result.resolvedUrl).toBe('https://cdn.example.com/data.json');
      expect(result.status).toBe(200);
      expect(result.jsonOk).toBe(true);
      expect(result.requestedUrl).toBe('https://original.example.com/data.json');
    });
  }

  testRedirectCode(301, 'Moved Permanently');
  testRedirectCode(303, 'See Other');
  testRedirectCode(307, 'Temporary Redirect');
  testRedirectCode(308, 'Permanent Redirect');

  it('should not follow non-redirect 3xx status (300 Multiple Choices)', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"a":1}', { status: 300, headers: { 'content-type': 'application/json' } }),
    );
    const result = await fetchWithMeta('https://example.com/data.json', 15000, { allowPrivate: true });
    expect(result.status).toBe(300);
    expect(result.redirected).toBe(false);
    expect(result.redirectCount).toBe(0);
  });

  it('should return error on redirect without Location header', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 302, headers: {} }),
    );
    const result = await fetchWithMeta('https://example.com/data.json', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(false);
    expect(result.redirectCount).toBe(0);
    expect(result.error).toContain('Empty');
  });
});

// ═══════════════════════════════════════════════════════
//  Redirect → error page tests
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta — redirect to error pages', () => {
  it('should report 404 after redirect', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://cdn.example.com/missing.json' } });
      }
      return new Response('<html><body>Not Found</body></html>', {
        status: 404, headers: { 'content-type': 'text/html' },
      });
    });

    const result = await fetchWithMeta('https://original.example.com/data.json', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(true);
    expect(result.redirectCount).toBe(1);
    expect(result.resolvedUrl).toContain('cdn.example.com');
    expect(result.status).toBe(404);
    expect(result.jsonOk).toBe(false);
    expect(result.error).toContain('HTML');
  });

  it('should detect HTML-like 500 error after redirect', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://cdn.example.com/error.json' } });
      }
      return new Response('<html><body>Server Error</body></html>', {
        status: 500, headers: { 'content-type': 'text/html' },
      });
    });

    const result = await fetchWithMeta('https://original.example.com/data.json', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(true);
    expect(result.status).toBe(500);
    expect(result.jsonOk).toBe(false);
    expect(result.error).toContain('HTML');
  });

  it('should handle empty body after redirect', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://cdn.example.com/empty.json' } });
      }
      return new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const result = await fetchWithMeta('https://original.example.com/data.json', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(true);
    expect(result.jsonOk).toBe(false);
    expect(result.error).toContain('Empty');
  });

  it('should detect HTML content even with 200 OK', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://cdn.example.com/success.html' } });
      }
      return new Response('<html><body>Welcome</body></html>', {
        status: 200, headers: { 'content-type': 'text/html' },
      });
    });

    const result = await fetchWithMeta('https://original.example.com/data.json', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(true);
    expect(result.status).toBe(200);
    expect(result.jsonOk).toBe(false);
    expect(result.error).toContain('HTML');
  });
});

// ═══════════════════════════════════════════════════════
//  Cross-domain redirect
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta — cross-domain redirect', () => {
  it('should allow cross-domain redirect (different hostname)', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const testData = [{ bookSourceName: 'Test' }];

    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://cdn.other-domain.com/sources.json' } });
      }
      return new Response(JSON.stringify(testData), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const result = await fetchWithMeta('https://www.yckceo.com/yuedu/sources.json', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(true);
    expect(result.resolvedUrl).toContain('other-domain.com');
    expect(result.requestedUrl).toContain('yckceo.com');
    expect(result.jsonOk).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════
//  Redirect loop explicit error
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta — redirect loop', () => {
  it('should report "Too many redirects" instead of generic error', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 302, headers: { location: 'https://example.com/loop' } }),
    );

    const result = await fetchWithMeta('https://example.com/start', 15000, { allowPrivate: true });
    expect(result.redirected).toBe(true);
    expect(result.redirectCount).toBe(5);
    expect(result.error).toContain('Too many redirects');
    expect(result.jsonOk).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════
//  Content-Type & URL extension tolerance
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta — content tolerance', () => {
  const testData = [{ bookSourceName: 'Test' }];

  it('should parse JSON with no Content-Type header', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(testData), { status: 200, headers: {} }),
    );
    const result = await fetchWithMeta('https://example.com/sources', 15000, { allowPrivate: true });
    expect(result.jsonOk).toBe(true);
    expect(result.data).toEqual(testData);
  });

  it('should parse JSON from URL not ending in .json', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(testData), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const result = await fetchWithMeta('https://example.com/api/sources?id=123', 15000, { allowPrivate: true });
    expect(result.jsonOk).toBe(true);
    expect(result.data).toEqual(testData);
  });

  it('should parse JSON from URL with .txt extension but valid JSON body', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(testData), { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }),
    );
    const result = await fetchWithMeta('https://example.com/sources.txt', 15000, { allowPrivate: true });
    expect(result.jsonOk).toBe(true);
    expect(result.data).toEqual(testData);
  });
});

// ═══════════════════════════════════════════════════════
//  Content-Type with charset variations
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta — Content-Type variations', () => {
  const testData = [{ bookSourceName: 'Test' }];

  it('should handle Content-Type: application/json; charset=utf-8', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(testData), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }),
    );
    const result = await fetchWithMeta('https://example.com/s.json', 15000, { allowPrivate: true });
    expect(result.jsonOk).toBe(true);
    expect(result.contentType).toContain('application/json');
  });

  it('should handle Content-Type: application/octet-stream with valid JSON', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(testData), { status: 200, headers: { 'content-type': 'application/octet-stream' } }),
    );
    const result = await fetchWithMeta('https://example.com/data.bin', 15000, { allowPrivate: true });
    expect(result.jsonOk).toBe(true);
    expect(result.data).toEqual(testData);
  });
});

// ═══════════════════════════════════════════════════════
//  extractBookSources — extra wrappers
// ═══════════════════════════════════════════════════════

describe('extractBookSources — extra wrappers', () => {
  it('should extract from {book_source: [...]}', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { book_source: [{ bookSourceName: 'A' }] };
    expect(extractBookSources(data)).toHaveLength(1);
  });

  it('should extract from {items: [...]}', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { items: [{ bookSourceName: 'A' }] };
    expect(extractBookSources(data)).toHaveLength(1);
  });

  it('should prefer data over other wrappers', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { data: [{ bookSourceName: 'FromData' }], sources: [{ bookSourceName: 'FromSources' }] };
    const result = extractBookSources(data);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ bookSourceName: 'FromData' });
  });

  it('should return empty for empty wrappers', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    expect(extractBookSources({ data: [] })).toEqual([]);
  });

  it('should return empty for non-source top-level object', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    expect(extractBookSources({ description: 'just metadata', count: 5 })).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════
//  parseRemotePaths — edge cases
// ═══════════════════════════════════════════════════════

describe('parseRemotePaths — edge cases', () => {
  it('should preserve URL with commas when separated by newline', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://example.com/path,with,comma\nhttps://other.com';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(2);
    expect(result[0]).toBe('https://example.com/path,with,comma');
    expect(result[1]).toBe('https://other.com');
  });

  it('should keep query parameters as part of URL', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://example.com/data.json?token=abc&key=val';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe('https://example.com/data.json?token=abc&key=val');
  });

  it('should handle URL with encoded characters', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://example.com/%E4%B8%AD%E6%96%87.json';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe('https://example.com/%E4%B8%AD%E6%96%87.json');
  });

  it('should handle mixed newline and comma in same input', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://a.com\nhttps://b.com\nhttps://c.com';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(3);
  });
});

// ═══════════════════════════════════════════════════════
//  batchFetchAndExtractSources tests
// ═══════════════════════════════════════════════════════

describe('batchFetchAndExtractSources', () => {
  const respBody = JSON.stringify([{ bookSourceName: 'Test', bookSourceUrl: 'https://test.com' }]);

  it('should extract sources from multiple URLs (serial concurrency)', async () => {
    const { batchFetchAndExtractSources } = await import('../src/core/fetch-remote.js');
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(new Response(respBody, { status: 200, headers: { 'content-type': 'application/json' } })),
    );
    const result = await batchFetchAndExtractSources([
      'https://example.com/1.json',
      'https://example.com/2.json',
    ], { concurrency: 1, allowPrivate: true });
    expect(result.fetchResults).toHaveLength(2);
    expect(result.totalRaw).toBe(2);
    expect(result.totalValid).toBe(2);
    expect(result.allSources).toHaveLength(2);
  });

  it('should handle wrapper responses in batch', async () => {
    const { batchFetchAndExtractSources } = await import('../src/core/fetch-remote.js');
    const wrapperBody = JSON.stringify({ data: [{ bookSourceName: 'Wrapped', bookSourceUrl: 'https://w.com' }] });
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(new Response(wrapperBody, { status: 200, headers: { 'content-type': 'application/json' } })),
    );
    const result = await batchFetchAndExtractSources(['https://example.com/data.json'], { concurrency: 1, allowPrivate: true });
    expect(result.totalRaw).toBe(1);
    expect(result.fetchResults[0].sourceCount).toBe(1);
  });

  it('should track per-URL errors', async () => {
    const { batchFetchAndExtractSources } = await import('../src/core/fetch-remote.js');
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 2) {
        return new Response('not json', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      return new Response(respBody, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const result = await batchFetchAndExtractSources([
      'https://example.com/ok.json',
      'https://example.com/bad.txt',
      'https://example.com/ok2.json',
    ], { concurrency: 1, allowPrivate: true });
    expect(result.fetchResults).toHaveLength(3);
    expect(result.fetchResults[0].jsonOk).toBe(true);
    expect(result.fetchResults[1].jsonOk).toBe(false);
    expect(result.fetchResults[2].jsonOk).toBe(true);
    expect(result.totalValid).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════
//  Fusion — edge cases
// ═══════════════════════════════════════════════════════

describe('mergeBookSources — edge cases', () => {
  it('should handle empty input gracefully', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([]);
    expect(result.mergedSources).toHaveLength(0);
    expect(result.stats.finalMergedCount).toBe(0);
    expect(result.stats.rawSourceCount).toBe(0);
    expect(result.stats.inputUrlCount).toBe(0);
  });

  it('should handle empty source arrays per URL', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      { sourceUrl: 'https://example.com/1.json', sources: [] },
      { sourceUrl: 'https://example.com/2.json', sources: [] },
    ]);
    expect(result.mergedSources).toHaveLength(0);
    expect(result.stats.finalMergedCount).toBe(0);
  });

  it('should NOT silently overwrite conflicts (first-kept strategy)', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      { sourceUrl: 'https://example.com/1.json', sources: [{ bookSourceName: 'Original', bookSourceUrl: 'https://a.com', bookSourceType: 0, bookSourceGroup: '小说' }] },
      { sourceUrl: 'https://example.com/2.json', sources: [{ bookSourceName: 'Duplicate', bookSourceUrl: 'https://a.com', bookSourceType: 1, bookSourceGroup: '漫画' }] },
    ]);
    expect(result.conflicts).toHaveLength(1);
    const conflict = result.conflicts[0];
    expect(result.mergedSources[0].bookSourceName).toBe('Original');
    expect(conflict.keptName).toBe('Original');
    expect(conflict.removedName).toBe('Duplicate');
    expect(conflict.fieldDiffs).toContain('bookSourceName');
    expect(conflict.resolution).toBe('keep_first');
    expect(result.stats.conflictCount).toBe(1);
    expect(result.stats.finalMergedCount).toBe(1);
  });

  it('should use fallback dedup key when both bookSourceUrl missing', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      { sourceUrl: 'https://example.com/1.json', sources: [{ bookSourceName: 'My Source', bookSourceUrl: undefined, bookSourceType: 0 }] },
      { sourceUrl: 'https://example.com/2.json', sources: [{ bookSourceName: 'My Source', bookSourceUrl: undefined, bookSourceType: 0 }] },
    ]);
    expect(result.stats.finalMergedCount).toBe(1);
    expect(result.stats.rawSourceCount).toBe(2);
  });

  it('should keep sources with empty bookSourceUrl as separate if names differ', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      { sourceUrl: 'https://example.com/1.json', sources: [{ bookSourceName: 'SourceA', bookSourceUrl: '', bookSourceType: 0 }] },
      { sourceUrl: 'https://example.com/2.json', sources: [{ bookSourceName: 'SourceB', bookSourceUrl: '', bookSourceType: 0 }] },
    ]);
    expect(result.stats.finalMergedCount).toBe(2);
  });

  it('should process sources from 5 URLs without conflicts', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      { sourceUrl: 'https://yckceo.com/1190.json', sources: [{ bookSourceName: 'A', bookSourceUrl: 'https://a.com', bookSourceType: 0 }] },
      { sourceUrl: 'https://yckceo.com/1189.json', sources: [{ bookSourceName: 'B', bookSourceUrl: 'https://b.com', bookSourceType: 0 }] },
      { sourceUrl: 'https://yckceo.com/1188.json', sources: [{ bookSourceName: 'C', bookSourceUrl: 'https://c.com', bookSourceType: 1 }] },
      { sourceUrl: 'https://yckceo.com/1187.json', sources: [{ bookSourceName: 'D', bookSourceUrl: 'https://d.com', bookSourceType: 0 }] },
      { sourceUrl: 'https://yckceo.com/1186.json', sources: [{ bookSourceName: 'E', bookSourceUrl: 'https://e.com', bookSourceType: 2 }] },
    ]);
    expect(result.stats.inputUrlCount).toBe(5);
    expect(result.stats.finalMergedCount).toBe(5);
    expect(result.stats.rawSourceCount).toBe(5);
    expect(result.stats.conflictCount).toBe(0);
  });

  it('should deduplicate across 5 URLs with overlapping sources', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      { sourceUrl: 'https://yckceo.com/1190.json', sources: [{ bookSourceName: 'ShareA', bookSourceUrl: 'https://shared.com', bookSourceType: 0 }, { bookSourceName: 'U1', bookSourceUrl: 'https://u1.com', bookSourceType: 0 }] },
      { sourceUrl: 'https://yckceo.com/1189.json', sources: [{ bookSourceName: 'ShareA-dup', bookSourceUrl: 'https://shared.com', bookSourceType: 0 }, { bookSourceName: 'U2', bookSourceUrl: 'https://u2.com', bookSourceType: 0 }] },
      { sourceUrl: 'https://yckceo.com/1188.json', sources: [{ bookSourceName: 'U3', bookSourceUrl: 'https://u3.com', bookSourceType: 0 }] },
      { sourceUrl: 'https://yckceo.com/1187.json', sources: [{ bookSourceName: 'ShareA-dup2', bookSourceUrl: 'https://shared.com', bookSourceType: 1 }] },
      { sourceUrl: 'https://yckceo.com/1186.json', sources: [{ bookSourceName: 'ShareB', bookSourceUrl: 'https://shared.com', bookSourceType: 0 }] },
    ]);
    expect(result.stats.rawSourceCount).toBe(7);
    expect(result.stats.finalMergedCount).toBe(4);
    expect(result.stats.dedupRemovedCount).toBe(3);
    expect(result.stats.conflictCount).toBe(3);
    const conflict1 = result.conflicts.find(c => c.dedupKey === 'https://shared.com');
    expect(conflict1).toBeDefined();
    expect(conflict1!.keptName).toBe('ShareA');
  });
});

// ═══════════════════════════════════════════════════════
//  readBookSourcesFromUrl — wrapper & single-object
// ═══════════════════════════════════════════════════════

describe('readBookSourcesFromUrl — wrapper support', () => {
  it('should extract from {data: [...]} wrapper', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: [{ bookSourceName: 'Wrapped', bookSourceUrl: 'https://a.com' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    );
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const result = await readBookSourcesFromUrl('https://example.com/api/wrapped.json', 15000);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].bookSourceName).toBe('Wrapped');
    expect(result.fetchMeta).toBeDefined();
  });

  it('should extract from {sources: [...]} wrapper', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ sources: [{ bookSourceName: 'SrcWrapped', bookSourceUrl: 'https://b.com' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    );
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const result = await readBookSourcesFromUrl('https://example.com/sources.json', 15000);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].bookSourceName).toBe('SrcWrapped');
    expect(result.fetchMeta!.requestedUrl).toBe('https://example.com/sources.json');
  });

  it('should wrap single object', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ bookSourceName: 'Single', bookSourceUrl: 'https://c.com' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    );
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const result = await readBookSourcesFromUrl('https://example.com/single.json', 15000);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].bookSourceName).toBe('Single');
  });

  it('should throw on valid JSON without book source fields', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ total: 100, items: [] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    );
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    await expect(readBookSourcesFromUrl('https://example.com/nosources.json', 15000))
      .rejects.toThrow('no book source data found');
  });

  it('should return fetchMeta with redirect info', async () => {
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://cdn.example.com/data.json' } });
      }
      return new Response(JSON.stringify([{ bookSourceName: 'Test', bookSourceUrl: 'https://t.com' }]), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    });

    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const result = await readBookSourcesFromUrl('https://www.yckceo.com/sources.json', 15000, { allowPrivate: true });
    expect(result.sources).toHaveLength(1);
    expect(result.fetchMeta).toBeDefined();
    expect(result.fetchMeta!.requestedUrl).toBe('https://www.yckceo.com/sources.json');
    expect(result.fetchMeta!.redirected).toBe(true);
    expect(result.fetchMeta!.resolvedUrl).toContain('cdn.example.com');
    expect(result.fetchMeta!.redirectCount).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════
//  Fusion — full pipeline with fetch metadata
// ═══════════════════════════════════════════════════════

describe('batchFetchAndExtractSources + mergeBookSources pipeline', () => {
  it('should run full pipeline: fetch → extract → merge', async () => {
    const { batchFetchAndExtractSources } = await import('../src/core/fetch-remote.js');
    const { mergeBookSources } = await import('../src/core/fusion.js');

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => Promise.resolve(new Response(
        JSON.stringify([{ bookSourceName: 'A', bookSourceUrl: 'https://a.com', bookSourceType: 0 }, { bookSourceName: 'B', bookSourceUrl: 'https://b.com', bookSourceType: 0 }]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )),
    );

    const extract = await batchFetchAndExtractSources(['https://example.com/1.json'], { concurrency: 1, allowPrivate: true });
    const urlResults = extract.fetchResults.filter(fr => fr.jsonOk).map(fr => ({
      sourceUrl: fr.requestedUrl,
      sources: fr.data ? (Array.isArray(fr.data) ? fr.data as Record<string,unknown>[] : [fr.data as Record<string,unknown>]) : [],
    }));
    const fusion = mergeBookSources(urlResults);
    expect(fusion.stats.rawSourceCount).toBe(2);
    expect(fusion.stats.inputUrlCount).toBe(1);
    expect(fusion.mergedSources.length).toBe(2);
  });

  it('should handle 5-URL pipeline with redirects (serial per URL)', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const { mergeBookSources } = await import('../src/core/fusion.js');

    const urls = [
      'https://yckceo.com/1190.json', 'https://yckceo.com/1189.json',
      'https://yckceo.com/1188.json', 'https://yckceo.com/1187.json',
      'https://yckceo.com/1186.json',
    ];

    const results = [];
    for (const url of urls) {
      let isRedirect = true;
      vi.restoreAllMocks();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        if (isRedirect) { isRedirect = false; return new Response('', { status: 302, headers: { location: 'https://cdn.example.com/final.json' } }); }
        return new Response(JSON.stringify([{ bookSourceName: `S_${urls.indexOf(url)}`, bookSourceUrl: `https://s${urls.indexOf(url)}.com`, bookSourceType: 0 }]), { status: 200, headers: { 'content-type': 'application/json' } });
      });
      const meta = await fetchWithMeta(url, 5000, { allowPrivate: true });
      results.push(meta);
    }

    expect(results).toHaveLength(5);
    for (const r of results) {
      expect(r.redirected).toBe(true);
      expect(r.requestedUrl).toContain('yckceo.com');
      expect(r.resolvedUrl).toContain('cdn.example.com');
      expect(r.jsonOk).toBe(true);
    }

    const urlResults = results.filter(r => r.jsonOk).map(r => ({
      sourceUrl: r.requestedUrl,
      sources: (r.data && Array.isArray(r.data)) ? r.data : (r.data ? [r.data] : []),
    }));
    const fusion = mergeBookSources(urlResults);
    expect(fusion.stats.inputUrlCount).toBe(5);
    expect(fusion.stats.finalMergedCount).toBe(5);
    expect(fusion.stats.rawSourceCount).toBe(5);
  });
});

// ═══════════════════════════════════════════════════════
//  getDedupKey — URL normalization
// ═══════════════════════════════════════════════════════

describe('getDedupKey — URL case sensitivity', () => {
  it('should treat same hostname as same key regardless of scheme case', async () => {
    const { getDedupKey } = await import('../src/core/fusion.js');
    const a = { bookSourceName: 'A', bookSourceUrl: 'HTTPS://EXAMPLE.com/API/source', bookSourceType: 0 };
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://example.com/API/source', bookSourceType: 0 };
    expect(getDedupKey(a as import('../src/types/book-source.js').BookSource)).toBe(getDedupKey(b as import('../src/types/book-source.js').BookSource));
  });

  it('should treat different path case as different keys', async () => {
    const { getDedupKey } = await import('../src/core/fusion.js');
    const a = { bookSourceName: 'A', bookSourceUrl: 'https://example.com/API/source', bookSourceType: 0 };
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://example.com/api/source', bookSourceType: 0 };
    expect(getDedupKey(a as import('../src/types/book-source.js').BookSource)).not.toBe(getDedupKey(b as import('../src/types/book-source.js').BookSource));
  });

  it('should normalize trailing slash on root URL', async () => {
    const { getDedupKey } = await import('../src/core/fusion.js');
    const a = { bookSourceName: 'A', bookSourceUrl: 'https://example.com', bookSourceType: 0 };
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://example.com/', bookSourceType: 0 };
    expect(getDedupKey(a as import('../src/types/book-source.js').BookSource)).toBe(getDedupKey(b as import('../src/types/book-source.js').BookSource));
  });

  it('should NOT normalize trailing slash on non-root path', async () => {
    const { getDedupKey } = await import('../src/core/fusion.js');
    const a = { bookSourceName: 'A', bookSourceUrl: 'https://example.com/api/', bookSourceType: 0 };
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://example.com/api', bookSourceType: 0 };
    expect(getDedupKey(a as import('../src/types/book-source.js').BookSource)).not.toBe(getDedupKey(b as import('../src/types/book-source.js').BookSource));
  });

  it('should normalize default ports', async () => {
    const { getDedupKey } = await import('../src/core/fusion.js');
    const a = { bookSourceName: 'A', bookSourceUrl: 'https://example.com:443/path', bookSourceType: 0 };
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://example.com/path', bookSourceType: 0 };
    expect(getDedupKey(a as import('../src/types/book-source.js').BookSource)).toBe(getDedupKey(b as import('../src/types/book-source.js').BookSource));
  });

  it('should preserve query string case', async () => {
    const { getDedupKey } = await import('../src/core/fusion.js');
    const a = { bookSourceName: 'A', bookSourceUrl: 'https://example.com/search?q=Test', bookSourceType: 0 };
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://example.com/search?q=test', bookSourceType: 0 };
    expect(getDedupKey(a as import('../src/types/book-source.js').BookSource)).not.toBe(getDedupKey(b as import('../src/types/book-source.js').BookSource));
  });
});

// ═══════════════════════════════════════════════════════
//  Direct array input via readBookSourcesFromUrl
// ═══════════════════════════════════════════════════════

describe('readBookSourcesFromUrl — direct array', () => {
  it('should parse a direct JSON array of sources', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([
        { bookSourceName: 'A', bookSourceUrl: 'https://a.com' },
        { bookSourceName: 'B', bookSourceUrl: 'https://b.com' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    const result = await readBookSourcesFromUrl('https://example.com/list.json', 15000);
    expect(result.sources).toHaveLength(2);
  });

  it('should throw on empty array (no book sources found)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const { readBookSourcesFromUrl } = await import('../src/core/parse.js');
    await expect(readBookSourcesFromUrl('https://example.com/empty.json', 15000))
      .rejects.toThrow('no book source data found');
  });
});
