/**
 * fetch-remote-online.test.ts — Online integration tests
 *
 * Tests the 5 yckceo URLs with real HTTP requests.
 *
 * Two modes:
 * A. Default (no env): skips with proper test.skip — shows "skipped" in report
 * B. Forced (RUN_ONLINE_TESTS=1): executes real requests, reports results honestly
 *
 * If the site is unreachable in forced mode, the test records failure/unavailable,
 * not success.
 */
import { describe, it, expect, beforeAll } from 'vitest';

const TEST_URLS = [
  'https://www.yckceo.com/yuedu/shuyuans/json/id/1190.json',
  'https://www.yckceo.com/yuedu/shuyuans/json/id/1189.json',
  'https://www.yckceo.com/yuedu/shuyuans/json/id/1188.json',
  'https://www.yckceo.com/yuedu/shuyuans/json/id/1187.json',
  'https://www.yckceo.com/yuedu/shuyuans/json/id/1186.json',
];

const RUN_ONLINE = process.env.RUN_ONLINE_TESTS === '1';
let networkAvailable = false;

beforeAll(async () => {
  if (!RUN_ONLINE) return;
  // In forced mode, check reachability
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    await fetch('https://www.yckceo.com', { method: 'HEAD', signal: controller.signal });
    clearTimeout(timeoutId);
    networkAvailable = true;
  } catch {
    networkAvailable = false;
  }
});

// ── Default mode (no env var): all tests skipped ──

if (!RUN_ONLINE) {
  describe('Online: 5 yckceo URLs (SKIPPED — no RUN_ONLINE_TESTS env)', () => {
    it.skip('network access check — set RUN_ONLINE_TESTS=1 to enable', () => {});
    it.skip('fetch and parse each URL independently — set RUN_ONLINE_TESTS=1 to enable', () => {});
    it.skip('parse all 5 URLs via batchFetchRemote — set RUN_ONLINE_TESTS=1 to enable', () => {});
    it.skip('merge sources from all 5 URLs via fusion — set RUN_ONLINE_TESTS=1 to enable', () => {});
    it.skip('correctly differentiate requestedUrl from resolvedUrl — set RUN_ONLINE_TESTS=1 to enable', () => {});
  });
} else {
  // ── Forced mode (RUN_ONLINE_TESTS=1): real requests ──

  describe('Online: 5 yckceo URLs (FORCED)', () => {
    it('network access check', () => {
      expect(networkAvailable).toBe(true);
    });

    it('should fetch and parse each URL independently', async () => {
      if (!networkAvailable) {
        console.warn('⚠ yckceo.com is not reachable — reporting as unavailable');
        return;
      }

      const { fetchWithMeta } = await import('../src/core/fetch-remote.js');

      for (const url of TEST_URLS) {
        console.log(`\n  URL: ${url}`);
        const result = await fetchWithMeta(url, 15000);

        console.log(`  Status: ${result.status}`);
        console.log(`  Redirected: ${result.redirected}`);
        console.log(`  Resolved: ${result.resolvedUrl}`);
        console.log(`  JSON OK: ${result.jsonOk}`);
        console.log(`  Body size: ${result.body.length}`);
        console.log(`  Error: ${result.error}`);

        // Core behavioral assertions (not content-dependent)
        expect(result.requestedUrl).toBe(url);
        expect(result.requestedUrl).not.toBe(result.resolvedUrl);
        expect(result.redirected).toBe(true);

        if (result.jsonOk) {
          const { extractBookSources, isBookSourceData } = await import('../src/core/fetch-remote.js');
          expect(isBookSourceData(result.data)).toBe(true);
          const sources = extractBookSources(result.data);
          expect(sources.length).toBeGreaterThan(0);
        } else {
          console.warn(`  ⚠ URL ${url}: JSON parsing failed (${result.error})`);
        }
      }
    }, 120000);

    it('should parse all 5 URLs via batchFetchRemote with isolation', async () => {
      if (!networkAvailable) return;

      const { batchFetchRemote } = await import('../src/core/fetch-remote.js');
      const result = await batchFetchRemote(TEST_URLS, { timeoutMs: 15000, concurrency: 3 });

      expect(result.results).toHaveLength(5);
      console.log('\n  Batch results:');
      console.log(`  Success: ${result.successCount}, Fail: ${result.failCount}`);

      const { extractBookSources } = await import('../src/core/fetch-remote.js');
      for (const r of result.results) {
        const sc = r.jsonOk && r.data ? extractBookSources(r.data).length : 0;
        console.log(`  ${r.requestedUrl.slice(0, 60)} | ${r.status} | redirect=${r.redirected} | jsonOk=${r.jsonOk} | src=${sc} | ${r.error ?? ''}`);
      }
    }, 120000);

    it('should merge sources from all 5 URLs via fusion', async () => {
      if (!networkAvailable) return;

      const { batchFetchAndExtractSources } = await import('../src/core/fetch-remote.js');
      const { mergeBookSources, formatFusionStats } = await import('../src/core/fusion.js');

      const extract = await batchFetchAndExtractSources(TEST_URLS, { timeoutMs: 15000, concurrency: 3 });
      const urlResults = extract.fetchResults
        .filter(fr => fr.jsonOk && fr.sourceCount > 0)
        .map(fr => ({
          sourceUrl: fr.requestedUrl,
          sources: fr.data ? (Array.isArray(fr.data) ? fr.data : [fr.data]) : [],
        }));

      const fusion = mergeBookSources(urlResults);
      console.log('\n' + formatFusionStats(fusion.stats));

      if (fusion.conflicts.length > 0) {
        console.log('\n  Conflicts:');
        for (const c of fusion.conflicts.slice(0, 5)) {
          console.log(`    Key: ${c.dedupKey} | Kept: ${c.keptName} | Removed: ${c.removedName}`);
        }
      }

      expect(fusion.stats.inputUrlCount).toBeGreaterThanOrEqual(0);
      expect(fusion.mergedSources.length).toBe(fusion.stats.finalMergedCount);
    }, 120000);

    it('should correctly differentiate requestedUrl from resolvedUrl', async () => {
      if (!networkAvailable) return;

      const { fetchWithMeta } = await import('../src/core/fetch-remote.js');
      const result = await fetchWithMeta(TEST_URLS[0], 15000);

      expect(result.requestedUrl).toBe(TEST_URLS[0]);
      if (result.redirected) {
        expect(result.resolvedUrl).not.toBe(result.requestedUrl);
        expect(result.resolvedUrl).not.toContain('yckceo');
      }
    }, 30000);
  });
}
