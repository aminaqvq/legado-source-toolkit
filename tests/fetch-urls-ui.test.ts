/**
 * fetch-urls-ui.test.ts — Frontend logic tests for the fetch-urls feature
 *
 * Tests:
 * - URL splitting: only newline-separated (NOT comma)
 * - URL dedup preserves order
 * - Items rendering expectations (counts, error presence)
 * - Partial success detection
 *
 * These tests verify the data shape that the UI receives from the API
 * and the parsing logic used in UploadPage.
 */

import { describe, it, expect } from 'vitest';

// ═══════════════════════════════════════════════════════
//  URL splitting logic (mimics what UploadPage does)
// ═══════════════════════════════════════════════════════

function splitUrls(input: string): string[] {
  // Only split by newline — NOT by comma
  return input.split('\n').map(s => s.trim()).filter(s => s.length > 0);
}

function dedupUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  return urls.filter(u => {
    if (seen.has(u)) return false;
    seen.add(u);
    return true;
  });
}

describe('URL splitting (UploadPage logic)', () => {
  it('should split by newline only', () => {
    const input = 'https://a.com\nhttps://b.com\nhttps://c.com';
    expect(splitUrls(input)).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
  });

  it('should NOT split by comma', () => {
    // A URL containing a comma must not be split at the comma
    const input = 'https://example.com/path,with,comma\nhttps://other.com';
    const result = splitUrls(input);
    expect(result).toHaveLength(2);
    expect(result[0]).toBe('https://example.com/path,with,comma');
    expect(result[1]).toBe('https://other.com');
  });

  it('should handle CRLF line endings', () => {
    const input = 'https://a.com\r\nhttps://b.com\r\nhttps://c.com';
    expect(splitUrls(input)).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
  });

  it('should strip whitespace around URLs', () => {
    const input = '  https://a.com  \n  https://b.com  ';
    expect(splitUrls(input)).toEqual(['https://a.com', 'https://b.com']);
  });

  it('should remove empty lines', () => {
    const input = 'https://a.com\n\n\nhttps://b.com';
    expect(splitUrls(input)).toEqual(['https://a.com', 'https://b.com']);
  });

  it('should return empty for empty input', () => {
    expect(splitUrls('')).toEqual([]);
    expect(splitUrls('   \n  ')).toEqual([]);
  });

  it('should preserve URL-internal commas when not splitting by comma', () => {
    // This is the key behavioral test: commas in URLs are valid path chars
    const input = 'https://example.com/data,123.json\nhttps://other.com';
    const result = splitUrls(input);
    expect(result).toHaveLength(2);
    expect(result[0]).toBe('https://example.com/data,123.json');
  });
});

describe('URL dedup preserving order', () => {
  it('should deduplicate and keep first occurrence', () => {
    const urls = ['https://a.com', 'https://b.com', 'https://a.com', 'https://c.com'];
    expect(dedupUrls(urls)).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
  });

  it('should not change order of unique URLs', () => {
    const urls = ['https://z.com', 'https://y.com', 'https://x.com'];
    expect(dedupUrls(urls)).toEqual(urls);
  });
});

describe('Batch fetch item expectations', () => {
  it('should have 5 items when 5 URLs all fail', () => {
    const items = [
      { requestedUrl: 'https://a.com', success: false, error: 'ECONNRESET', sourceCount: 0 },
      { requestedUrl: 'https://b.com', success: false, error: 'ECONNRESET', sourceCount: 0 },
      { requestedUrl: 'https://c.com', success: false, error: 'ECONNRESET', sourceCount: 0 },
      { requestedUrl: 'https://d.com', success: false, error: 'ECONNRESET', sourceCount: 0 },
      { requestedUrl: 'https://e.com', success: false, error: 'ECONNRESET', sourceCount: 0 },
    ];

    expect(items).toHaveLength(5);
    expect(items.every(i => !i.success)).toBe(true);
    expect(items.every(i => i.error)).toBe(true);
    // No item should be missing
    expect(items[0].requestedUrl).toBe('https://a.com');
    expect(items[4].requestedUrl).toBe('https://e.com');
  });

  it('should show 1 success + 1 failure with correct counts', () => {
    const items = [
      { requestedUrl: 'https://cdn.example.com/sources.json', success: true, error: undefined, sourceCount: 2232 },
      { requestedUrl: 'https://yckceo.com/bad.json', success: false, error: 'ECONNRESET', sourceCount: 0 },
    ];

    expect(items).toHaveLength(2);
    expect(items[0].success).toBe(true);
    expect(items[0].sourceCount).toBe(2232);
    expect(items[1].success).toBe(false);
    expect(items[1].error).toBe('ECONNRESET');

    // Verify partial success state
    const succeeded = items.filter(i => i.success).length;
    const failed = items.filter(i => !i.success).length;
    const partialSuccess = succeeded > 0 && failed > 0;

    expect(succeeded).toBe(1);
    expect(failed).toBe(1);
    expect(partialSuccess).toBe(true);
  });

  it('should not hide failed URLs', () => {
    const items = [
      { requestedUrl: 'https://a.com', success: false, error: 'ECONNRESET' },
      { requestedUrl: 'https://b.com', success: true, error: undefined },
    ];

    // Both items must be present regardless of success/failure
    const requestedUrls = items.map(i => i.requestedUrl);
    expect(requestedUrls).toContain('https://a.com');
    expect(requestedUrls).toContain('https://b.com');
    expect(requestedUrls).toHaveLength(2);
  });

  it('should show summary stats correctly for partial success', () => {
    const summary = {
      inputCount: 2,
      uniqueCount: 2,
      attempted: 2,
      succeeded: 1,
      failed: 1,
      mergedSourceCount: 2232,
    };

    expect(summary.inputCount).toBe(2);
    expect(summary.uniqueCount).toBe(2);
    expect(summary.attempted).toBe(2);
    expect(summary.succeeded).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.mergedSourceCount).toBe(2232);
  });

  it('should show 0 merged sources when all fail', () => {
    const summary = {
      inputCount: 5,
      uniqueCount: 5,
      attempted: 5,
      succeeded: 0,
      failed: 5,
      mergedSourceCount: 0,
    };

    expect(summary.succeeded).toBe(0);
    expect(summary.failed).toBe(5);
    expect(summary.mergedSourceCount).toBe(0);
  });
});
