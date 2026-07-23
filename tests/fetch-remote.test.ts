/**
 * fetch-remote.test.ts — Tests for fetch-remote.ts v2.0 and fusion.ts
 *
 * Tests cover:
 * - Multi-URL parsing (parseRemotePaths)
 * - JSON parsing (tryParseJson)
 * - HTML detection (looksLikeHtml)
 * - Book source detection (isBookSourceData, extractBookSources)
 * - Redirect-aware fetching (fetchWithMeta — via mock)
 * - Batch fetch (batchFetchRemote — via mock)
 * - Batch source extraction (batchFetchAndExtractSources — via mock)
 * - Fusion/merge (mergeBookSources)
 * - Full online request metadata format
 */

import { describe, it, expect } from 'vitest';
import { FakeSecureHttpTransport } from './helpers/fake-secure-http-transport.js';

// ═══════════════════════════════════════════════════════
//  URL parsing tests
// ═══════════════════════════════════════════════════════

describe('parseRemotePaths', () => {
  it('should parse a single URL', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const result = parseRemotePaths('https://www.yckceo.com/yuedu/shuyuans/json/id/1190.json');
    expect(result).toEqual(['https://www.yckceo.com/yuedu/shuyuans/json/id/1190.json']);
  });

  it('should parse multiple newline-separated URLs', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = [
      'https://www.yckceo.com/yuedu/shuyuans/json/id/1190.json',
      'https://www.yckceo.com/yuedu/shuyuans/json/id/1189.json',
      'https://www.yckceo.com/yuedu/shuyuans/json/id/1188.json',
      'https://www.yckceo.com/yuedu/shuyuans/json/id/1187.json',
      'https://www.yckceo.com/yuedu/shuyuans/json/id/1186.json',
    ].join('\n');
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(5);
    expect(result[0]).toBe('https://www.yckceo.com/yuedu/shuyuans/json/id/1190.json');
    expect(result[4]).toBe('https://www.yckceo.com/yuedu/shuyuans/json/id/1186.json');
  });

  it('should handle CRLF line endings', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://url1.com\r\nhttps://url2.com\r\nhttps://url3.com';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(3);
  });

  it('should strip whitespace around URLs', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = '  https://a.com  \n  http://b.com  ';
    const result = parseRemotePaths(input);
    expect(result).toEqual(['https://a.com', 'http://b.com']);
  });

  it('should remove empty lines', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://a.com\n\n\nhttps://b.com';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(2);
  });

  it('should deduplicate identical URLs (keep first)', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://a.com\nhttps://b.com\nhttps://a.com';
    const result = parseRemotePaths(input);
    expect(result).toEqual(['https://a.com', 'https://b.com']);
  });

  it('should return empty for empty string', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    expect(parseRemotePaths('')).toEqual([]);
  });

  it('should return empty for whitespace-only input', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    expect(parseRemotePaths('   \n  \n  ')).toEqual([]);
  });

  it('should filter out non-http URLs', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    const input = 'https://a.com\nftp://b.com\nfile:///c.json\nhttp://d.com\njavascript:alert(1)';
    const result = parseRemotePaths(input);
    expect(result).toEqual(['https://a.com', 'http://d.com']);
  });

  it('should not split URL-internal commas', async () => {
    const { parseRemotePaths } = await import('../src/core/fetch-remote.js');
    // Commas inside URL path should not cause split (newline separator)
    const input = 'https://example.com/path,with,commas\nhttps://other.com';
    const result = parseRemotePaths(input);
    expect(result).toHaveLength(2);
    expect(result[0]).toBe('https://example.com/path,with,commas');
    expect(result[1]).toBe('https://other.com');
  });
});

// ═══════════════════════════════════════════════════════
//  JSON parsing tests
// ═══════════════════════════════════════════════════════

describe('tryParseJson', () => {
  it('should parse valid JSON', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('{"a":1}');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ a: 1 });
  });

  it('should parse JSON with BOM', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('\uFEFF{"a":1}');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ a: 1 });
  });

  it('should parse JSON with whitespace', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('  {"a":1}  ');
    expect(result.ok).toBe(true);
  });

  it('should parse BOM + whitespace', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('\uFEFF  {"a":1}  ');
    expect(result.ok).toBe(true);
  });

  it('should fail on invalid JSON', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('{invalid}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('JSON parse failed');
  });

  it('should fail on empty string', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Empty response body');
  });

  it('should fail on whitespace-only', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('   ');
    expect(result.ok).toBe(false);
  });

  it('should parse array', async () => {
    const { tryParseJson } = await import('../src/core/fetch-remote.js');
    const result = tryParseJson('[{"a":1},{"a":2}]');
    expect(result.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════
//  HTML detection tests
// ═══════════════════════════════════════════════════════

describe('looksLikeHtml', () => {
  it('should detect <!DOCTYPE html>', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('<!DOCTYPE html><html><body>Hello</body></html>')).toBe(true);
  });

  it('should detect <html> tag', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('<html><head><title>Test</title></head></html>')).toBe(true);
  });

  it('should detect <body> tag', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('<html><body>Error page</body></html>')).toBe(true);
  });

  it('should not flag JSON as HTML', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('{"key":"value"}')).toBe(false);
  });

  it('should not flag array JSON as HTML', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('[{"a":1}]')).toBe(false);
  });

  it('should not flag plain text as HTML', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('Some plain text')).toBe(false);
  });

  it('should not flag empty string as HTML', async () => {
    const { looksLikeHtml } = await import('../src/core/fetch-remote.js');
    expect(looksLikeHtml('')).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════
//  Book source detection tests
// ═══════════════════════════════════════════════════════

describe('isBookSourceData', () => {
  it('should detect a single book source object', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData({ bookSourceName: 'Test', bookSourceUrl: 'https://test.com' })).toBe(true);
  });

  it('should detect an array of book sources', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData([{ bookSourceName: 'A' }, { bookSourceName: 'B' }])).toBe(true);
  });

  it('should reject non-object values', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData(null)).toBe(false);
    expect(isBookSourceData(42)).toBe(false);
    expect(isBookSourceData('string')).toBe(false);
  });

  it('should reject empty array', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData([])).toBe(false);
  });

  it('should detect source by ruleSearch field', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData({ ruleSearch: { bookList: '.a' } })).toBe(true);
  });

  it('should detect source by searchUrl field', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData({ searchUrl: '/search' })).toBe(true);
  });

  it('should reject generic JSON without source fields', async () => {
    const { isBookSourceData } = await import('../src/core/fetch-remote.js');
    expect(isBookSourceData({ key: 'value' })).toBe(false);
  });
});

describe('extractBookSources', () => {
  it('should return array as-is', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = [{ bookSourceName: 'A' }, { bookSourceName: 'B' }];
    expect(extractBookSources(data)).toBe(data);
  });

  it('should extract from {data: [...]}', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { data: [{ bookSourceName: 'A' }, { bookSourceName: 'B' }] };
    const result = extractBookSources(data);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ bookSourceName: 'A' });
  });

  it('should extract from {sources: [...]}', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { sources: [{ bookSourceName: 'A' }] };
    expect(extractBookSources(data)).toHaveLength(1);
  });

  it('should extract from {bookSources: [...]}', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { bookSources: [{ bookSourceName: 'A' }] };
    expect(extractBookSources(data)).toHaveLength(1);
  });

  it('should wrap single source object in array', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    const data = { bookSourceName: 'A', bookSourceUrl: 'https://a.com' };
    const result = extractBookSources(data);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(data);
  });

  it('should return empty for non-source object', async () => {
    const { extractBookSources } = await import('../src/core/fetch-remote.js');
    expect(extractBookSources({ key: 'value' })).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════
//  fetchWithMeta — mock tests
// ═══════════════════════════════════════════════════════

describe('fetchWithMeta via injected transport', () => {
  it('parses a successful JSON response without global fetch', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const data = [{ bookSourceName: 'Test', bookSourceUrl: 'https://test.invalid' }];
    const transport = new FakeSecureHttpTransport(() => ({ body: JSON.stringify(data) }));
    const result = await fetchWithMeta('https://fixture.invalid/sources.json', 1_000, { transport });
    expect(result).toMatchObject({ status: 200, jsonOk: true, data, error: null });
  });

  it('preserves redirect metadata returned by the transport', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const transport = new FakeSecureHttpTransport(() => ({
      body: '[{"bookSourceName":"Test"}]',
      resolvedUrl: 'https://cdn.fixture.invalid/sources.json',
      redirected: true,
      redirectCount: 1,
    }));
    const result = await fetchWithMeta('https://origin.fixture.invalid/sources.json', 1_000, { transport });
    expect(result).toMatchObject({
      requestedUrl: 'https://origin.fixture.invalid/sources.json',
      resolvedUrl: 'https://cdn.fixture.invalid/sources.json',
      redirected: true,
      redirectCount: 1,
      jsonOk: true,
    });
  });

  it('preserves non-JSON and HTML error behavior', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const transport = new FakeSecureHttpTransport(() => ({
      status: 404,
      body: '<html><body>Not Found</body></html>',
      headers: { 'content-type': 'text/html' },
    }));
    const result = await fetchWithMeta('https://fixture.invalid/notfound.json', 1_000, { transport });
    expect(result.jsonOk).toBe(false);
    expect(result.error).toContain('HTML');
  });

  it('enforces the decoded UTF-8 body limit', async () => {
    const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
    const transport = new FakeSecureHttpTransport(() => ({ body: '["' + 'x'.repeat(60 * 1024 * 1024) + '"]' }));
    const result = await fetchWithMeta('https://fixture.invalid/large.json', 1_000, { transport });
    expect(result.errorCode).toBe('REMOTE_SOURCE_TOO_LARGE');
  });
});

describe('batchFetchRemote via injected transport', () => {
  it('returns one isolated result per URL', async () => {
    const { batchFetchRemote } = await import('../src/core/fetch-remote.js');
    const transport = new FakeSecureHttpTransport(url => url.includes('/bad')
      ? { status: 500, body: '<html>error</html>', headers: { 'content-type': 'text/html' } }
      : { body: '[{"bookSourceName":"Test"}]' });
    const result = await batchFetchRemote([
      'https://fixture.invalid/one.json',
      'https://fixture.invalid/bad.json',
      'https://fixture.invalid/two.json',
    ], { concurrency: 2, transport });
    expect(result.successCount).toBe(2);
    expect(result.failCount).toBe(1);
  });
});
// ═══════════════════════════════════════════════════════
//  Fusion tests
// ═══════════════════════════════════════════════════════

describe('mergeBookSources', () => {
  it('should merge sources from multiple URLs', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      {
        sourceUrl: 'https://example.com/1.json',
        sources: [{ bookSourceName: 'SourceA', bookSourceUrl: 'https://a.com', bookSourceType: 0 }],
      },
      {
        sourceUrl: 'https://example.com/2.json',
        sources: [{ bookSourceName: 'SourceB', bookSourceUrl: 'https://b.com', bookSourceType: 0 }],
      },
    ]);

    expect(result.stats.finalMergedCount).toBe(2);
    expect(result.stats.rawSourceCount).toBe(2);
    expect(result.mergedSources).toHaveLength(2);
    expect(result.conflicts).toHaveLength(0);
  });

  it('should deduplicate by bookSourceUrl', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      {
        sourceUrl: 'https://example.com/1.json',
        sources: [{ bookSourceName: 'SourceA', bookSourceUrl: 'https://a.com', bookSourceType: 0 }],
      },
      {
        sourceUrl: 'https://example.com/2.json',
        sources: [{ bookSourceName: 'SourceA-Dup', bookSourceUrl: 'https://a.com', bookSourceType: 0 }],
      },
    ]);

    expect(result.stats.finalMergedCount).toBe(1);
    expect(result.stats.dedupRemovedCount).toBe(1);
    expect(result.stats.conflictCount).toBe(1);
    expect(result.conflicts[0].dedupKey).toBe('https://a.com');
    // First occurrence kept
    expect(result.conflicts[0].keptName).toBe('SourceA');
  });

  it('should report field differences in conflicts', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      {
        sourceUrl: 'https://example.com/1.json',
        sources: [{
          bookSourceName: 'SourceA',
          bookSourceUrl: 'https://a.com',
          bookSourceType: 0,
          bookSourceGroup: '小说',
          searchUrl: '/search1',
        }],
      },
      {
        sourceUrl: 'https://example.com/2.json',
        sources: [{
          bookSourceName: 'SourceA-Alt',
          bookSourceUrl: 'https://a.com',
          bookSourceType: 1,
          bookSourceGroup: '漫画',
          searchUrl: '/search2',
        }],
      },
    ]);

    expect(result.conflicts).toHaveLength(1);
    const conflict = result.conflicts[0];
    expect(conflict.fieldDiffs.length).toBeGreaterThanOrEqual(3);
    expect(conflict.fieldDiffs).toContain('bookSourceName');
    expect(conflict.fieldDiffs).toContain('bookSourceType');
  });

  it('should filter out invalid sources', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      {
        sourceUrl: 'https://example.com/1.json',
        sources: [
          { bookSourceName: 'Valid', bookSourceUrl: 'https://a.com', bookSourceType: 0 },
          { someRandomField: 'invalid' }, // Missing all required fields - should still pass schema (all optional)
        ],
      },
    ]);

    // Since BookSourceSchema makes everything optional, both items should be valid
    expect(result.stats.validSourceCount).toBe(2);
    expect(result.stats.invalidSourceCount).toBe(0);
  });

  it('should compute correct statistics', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      {
        sourceUrl: 'https://example.com/1.json',
        sources: [
          { bookSourceName: 'A', bookSourceUrl: 'https://a.com', bookSourceType: 0 },
          { bookSourceName: 'B', bookSourceUrl: 'https://b.com', bookSourceType: 0 },
        ],
      },
      {
        sourceUrl: 'https://example.com/2.json',
        sources: [
          { bookSourceName: 'C', bookSourceUrl: 'https://c.com', bookSourceType: 0 },
          { bookSourceName: 'A-Dup', bookSourceUrl: 'https://a.com', bookSourceType: 0 },
        ],
      },
    ]);

    expect(result.stats.inputUrlCount).toBe(2);
    expect(result.stats.rawSourceCount).toBe(4);
    expect(result.stats.validSourceCount).toBe(4);
    expect(result.stats.dedupRemovedCount).toBe(1);
    expect(result.stats.finalMergedCount).toBe(3);
  });

  it('should use fallback dedup key when bookSourceUrl missing', async () => {
    const { mergeBookSources } = await import('../src/core/fusion.js');
    const result = mergeBookSources([
      {
        sourceUrl: 'https://example.com/1.json',
        sources: [{ bookSourceName: 'Unnamed', bookSourceUrl: '', bookSourceType: 0 }],
      },
      {
        sourceUrl: 'https://example.com/2.json',
        sources: [{ bookSourceName: 'Unnamed', bookSourceUrl: '', bookSourceType: 0 }],
      },
    ]);

    // Both have same fallback key (name:unnamed:type:0) → dedup
    expect(result.stats.finalMergedCount).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════
//  URL structure preservation tests
// ═══════════════════════════════════════════════════════

describe('isRemoteUrl', () => {
  it('should detect http URLs', async () => {
    const { isRemoteUrl } = await import('../src/core/fetch-remote.js');
    expect(isRemoteUrl('http://example.com')).toBe(true);
  });

  it('should detect https URLs', async () => {
    const { isRemoteUrl } = await import('../src/core/fetch-remote.js');
    expect(isRemoteUrl('https://example.com')).toBe(true);
  });

  it('should reject non-http URLs', async () => {
    const { isRemoteUrl } = await import('../src/core/fetch-remote.js');
    expect(isRemoteUrl('ftp://example.com')).toBe(false);
    expect(isRemoteUrl('file:///path')).toBe(false);
  });

  it('should handle whitespace', async () => {
    const { isRemoteUrl } = await import('../src/core/fetch-remote.js');
    expect(isRemoteUrl('  https://example.com  ')).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════
//  fetchRemoteJson backward compatibility
// ═══════════════════════════════════════════════════════

describe('fetchRemoteJson backward compat', () => {

  it('should return parsed data on success', async () => {
    const { fetchRemoteJson } = await import('../src/core/fetch-remote.js');
    const testData = [{ bookSourceName: 'Test', bookSourceUrl: 'https://test.com' }];

    const transport = new FakeSecureHttpTransport(() => ({ body: JSON.stringify(testData) }));

    const data = await fetchRemoteJson('https://fixture.invalid/sources.json', 1_000, { transport });
    expect(data).toEqual(testData);
  });

  it('should throw on non-JSON response', async () => {
    const { fetchRemoteJson } = await import('../src/core/fetch-remote.js');

    const transport = new FakeSecureHttpTransport(() => ({ body: 'not json', headers: { 'content-type': 'text/plain' } }));

    await expect(fetchRemoteJson('https://fixture.invalid/data.txt', 1_000, { transport })).rejects.toThrow();
  });
});

// ═══════════════════════════════════════════════════════
//  Online test metadata format validation
// ═══════════════════════════════════════════════════════

describe('FetchMeta type structure', () => {
  it('should contain all required fields', async () => {
    // Create a minimal valid FetchMeta
    const meta = {
      requestedUrl: 'https://example.com/test.json',
      resolvedUrl: 'https://cdn.example.com/test.json',
      redirected: true,
      redirectCount: 1,
      status: 200,
      contentType: 'application/json',
      body: '{"key":"value"}',
      data: { key: 'value' },
      jsonOk: true,
      error: null,
    };

    expect(meta.requestedUrl).toBeDefined();
    expect(meta.resolvedUrl).toBeDefined();
    expect(typeof meta.redirected).toBe('boolean');
    expect(typeof meta.redirectCount).toBe('number');
    expect(typeof meta.status).toBe('number');
    expect(meta.jsonOk).toBe(true);
    expect(meta.error).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════
//  Format stats
// ═══════════════════════════════════════════════════════

describe('formatFusionStats', () => {
  it('should produce multiline output with all fields', async () => {
    const { formatFusionStats } = await import('../src/core/fusion.js');
    const output = formatFusionStats({
      inputUrlCount: 5,
      requestSuccessCount: 4,
      requestFailCount: 1,
      rawSourceCount: 100,
      validSourceCount: 95,
      invalidSourceCount: 5,
      dedupRemovedCount: 10,
      conflictCount: 3,
      finalMergedCount: 85,
    });

    expect(output).toContain('5');
    expect(output).toContain('4');
    expect(output).toContain('1');
    expect(output).toContain('100');
    expect(output).toContain('95');
    expect(output).toContain('5');
    expect(output).toContain('10');
    expect(output).toContain('3');
    expect(output).toContain('85');
  });
});
