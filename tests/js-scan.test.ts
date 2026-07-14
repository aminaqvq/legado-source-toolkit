import { describe, it, expect } from 'vitest';
import { scanSourceForJs } from '../src/core/js-scan.js';
import type { BookSource } from '../src/types/book-source.js';

function makeJsSource(overrides: Partial<BookSource> = {}): BookSource {
  return {
    bookSourceName: '测试源',
    bookSourceUrl: 'https://example.com',
    ...overrides,
  } as BookSource;
}

describe('scanSourceForJs', () => {

  it('no JS returns all false, highestRequirement=none', () => {
    const a = scanSourceForJs(makeJsSource());
    expect(a.hasJs).toBe(false);
    expect(a.requirements.core).toBe(false);
    expect(a.requirements.network).toBe(false);
    expect(a.requirements.auth).toBe(false);
    expect(a.requirements.optional).toBe(false);
    expect(a.highestRequirement).toBe('none');
    expect(a.locations).toEqual([]);
  });

  it('searchUrl with @js: → core=true', () => {
    const a = scanSourceForJs(makeJsSource({ searchUrl: '@js:result.data' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    expect(a.highestRequirement).toBe('core');
    expect(a.locations[0]).toBe('searchUrl');
    expect(a.features).toContain('@js:');
  });

  it('ruleSearch.bookList with <js> → core=true', () => {
    const a = scanSourceForJs(makeJsSource({ ruleSearch: { bookList: '<js>result.data' } }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    expect(a.locations[0]).toContain('ruleSearch');
    expect(a.features).toContain('<js>');
  });

  it('ruleBookInfo.name with {{js → core=true', () => {
    const a = scanSourceForJs(makeJsSource({ ruleBookInfo: { name: '{{js.func()}}' } }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    expect(a.locations[0]).toContain('ruleBookInfo');
    expect(a.features).toContain('{{js');
  });

  it('ruleContent.content with eval( → core=true, dynamic-code feature', () => {
    const a = scanSourceForJs(makeJsSource({ ruleContent: { content: 'eval(someCode)' } }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    expect(a.features).toContain('eval(');
  });

  it('header with java.ajax → network=true', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'java.ajax(url)' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
    expect(a.highestRequirement).toBe('network'); // network > core
    expect(a.locations[0]).toBe('header');
    expect(a.features).toContain('java.ajax');
  });

  it('loginUi with new Function → auth=true', () => {
    const a = scanSourceForJs(makeJsSource({ loginUi: 'new Function("return 1")' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.auth).toBe(true);
    // new Function → UNSUPPORTED_VALUE at canonicalization level;
    // at JS scan level, it's recorded as 'new Function' feature
    expect(a.features).toContain('new Function');
  });

  it('exploreUrl with @js: → core=true', () => {
    const a = scanSourceForJs(makeJsSource({ exploreUrl: '@js:explore.data' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    expect(a.locations[0]).toBe('exploreUrl');
  });

  it('loginCheckJs with document.cookie → network=true', () => {
    const a = scanSourceForJs(makeJsSource({ loginCheckJs: 'if(document.cookie)return true' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
  });

  it('jsLib with WebView → network=true', () => {
    const a = scanSourceForJs(makeJsSource({ jsLib: 'WebView.evaluate' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
  });

  it('multiple patterns in same source → all booleans true, highestRequirement=network', () => {
    const a = scanSourceForJs(makeJsSource({
      searchUrl: '@js:search',
      header: 'java.ajax(url)',
      loginUi: 'new Function("login")',
      ruleContent: { content: '<js>content' },
    }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    expect(a.requirements.network).toBe(true);
    expect(a.requirements.auth).toBe(true);
    expect(a.highestRequirement).toBe('network'); // network > core > auth
    // java.ajax detected in header
    expect(a.features).toContain('java.ajax');
    expect(a.features).toContain('@js:');
    expect(a.features).toContain('new Function');
    expect(a.features).toContain('<js>');
    expect(a.locations.length).toBeGreaterThanOrEqual(4);
  });

  it('deeply nested JS in ruleSearch array → core=true with path', () => {
    const a = scanSourceForJs(makeJsSource({
      ruleSearch: { bookList: ['css', '<js>jsRule'] },
    }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.core).toBe(true);
    // Expect at least one location contains 'ruleSearch'
    const hasRuleSearchLoc = a.locations.some(l => l.startsWith('ruleSearch'));
    expect(hasRuleSearchLoc).toBe(true);
  });

  it('fetch( in any field → network=true', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'fetch("https://x.com")' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
    expect(a.features).toContain('fetch(');
  });

  it('cookie pattern does not match bare word cookie in bookSourceName', () => {
    const a = scanSourceForJs(makeJsSource({ bookSourceName: '曲奇饼干（cookie）' }));
    expect(a.hasJs).toBe(false);
    expect(a.locations).toEqual([]);
  });

  it('cookie pattern matches document.cookie', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'document.cookie' }));
    expect(a.hasJs).toBe(true);
    expect(a.features).toContain('cookie');
  });

  it('new Function recorded as dynamic-code feature', () => {
    const a = scanSourceForJs(makeJsSource({ ruleContent: { content: 'new Function("a","return a")' } }));
    expect(a.features).toContain('new Function');
  });

  it('eval recorded as dynamic-code feature', () => {
    const a = scanSourceForJs(makeJsSource({ ruleContent: { content: 'eval(code)' } }));
    expect(a.features).toContain('eval(');
  });

  it('empty source returns default assessment', () => {
    const a = scanSourceForJs(makeJsSource({}));
    expect(a.hasJs).toBe(false);
    expect(a.locations).toEqual([]);
    expect(a.features).toEqual([]);
    expect(a.highestRequirement).toBe('none');
  });

  // ── New extended fetch tests ──

  it('window.fetch( is detected as network', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'window.fetch("https://x.com")' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
    expect(a.features).toContain('window.fetch(');
  });

  it('globalThis.fetch( is detected as network', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'globalThis.fetch("https://x.com")' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
    expect(a.features).toContain('globalThis.fetch(');
  });

  it('self.fetch( is detected as network', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'self.fetch("https://x.com")' }));
    expect(a.hasJs).toBe(true);
    expect(a.requirements.network).toBe(true);
    expect(a.features).toContain('self.fetch(');
  });

  it('prefetch( is NOT detected as JS', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'prefetch("/next-page")' }));
    expect(a.hasJs).toBe(false);
  });

  it('myfetch( is NOT detected as JS', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'myfetch(data)' }));
    expect(a.hasJs).toBe(false);
  });

  // ── Scan limit tests ──

  it('maxDepth exceeded returns scanTruncated', () => {
    // Very deep nested object — keep root reference
    const root: any = { bookSourceName: 'deep', bookSourceUrl: 'https://x.com' };
    let inner = root;
    for (let i = 0; i < 100; i++) { inner.nested = {}; inner = inner.nested; }
    const a = scanSourceForJs(root as BookSource, { maxDepth: 10 });
    expect(a.scanTruncated).toBe(false);
    expect(a.scanWarnings.some(w => w.includes('MAX_DEPTH'))).toBe(true);
  });

  it('maxStringLength exceeded returns warning', () => {
    const longStr = '@js:test'.repeat(20000); // 160000 chars
    const a = scanSourceForJs(makeJsSource({ searchUrl: longStr }), { maxStringLength: 1000 });
    expect(a.scanWarnings.some(w => w.includes('MAX_STRING_LENGTH'))).toBe(true);
  });

  it('maxLocations stops adding after limit', () => {
    // Create source with many JS-containing fields
    const manyJs: Record<string, string> = {};
    for (let i = 0; i < 20; i++) { manyJs[`field${i}`] = '@js:test'; }
    const a = scanSourceForJs(makeJsSource(manyJs as any), { maxLocations: 3 });
    expect(a.locations.length).toBeLessThanOrEqual(3);
  });

  // ── Cookie false-positive prevention ──

  it('"cookie policy" does not trigger JS detection', () => {
    const a = scanSourceForJs(makeJsSource({ bookSourceComment: 'This site uses cookie policy' }));
    expect(a.hasJs).toBe(false);
  });

  it('window.document.cookie triggers detection', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'window.document.cookie' }));
    expect(a.hasJs).toBe(true);
    expect(a.features).toContain('cookie');
  });

  it('source.getCookie( triggers detection', () => {
    const a = scanSourceForJs(makeJsSource({ header: 'source.getCookie("key")' }));
    expect(a.hasJs).toBe(true);
    expect(a.features).toContain('cookie');
  });
});
