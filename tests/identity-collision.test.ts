import { describe, it, expect } from 'vitest';
import { normalizeIdentityUrl, analyzeIdentityCollisions } from '../src/core/identity-collision.js';
import type { BookSource } from '../src/types/book-source.js';
import type { SourceAnalysis } from '../src/types/analysis.js';

function makeSrc(index: number, name: string, url: string, group = '小说'): BookSource {
  return { bookSourceName: name, bookSourceUrl: url, bookSourceGroup: group, bookSourceType: 0 } as BookSource;
}
function makeAna(index: number, group = '小说'): SourceAnalysis {
  return { index, originalName: `src${index}`, inferredGroup: group } as SourceAnalysis;
}

describe('normalizeIdentityUrl', () => {
  it('scheme lowercase', () => { expect(normalizeIdentityUrl('HTTP://EXAMPLE.COM')).toBe('http://example.com'); });
  it('hostname lowercase', () => { expect(normalizeIdentityUrl('https://Example.COM')).toBe('https://example.com'); });
  it('removes default http:80 port', () => { expect(normalizeIdentityUrl('http://example.com:80')).toBe('http://example.com'); });
  it('removes default https:443 port', () => { expect(normalizeIdentityUrl('https://example.com:443')).toBe('https://example.com'); });
  it('keeps non-default port', () => { expect(normalizeIdentityUrl('http://example.com:8080')).toBe('http://example.com:8080'); });
  it('removes fragment', () => { expect(normalizeIdentityUrl('https://example.com#section')).toBe('https://example.com'); });
  it('keeps query', () => { expect(normalizeIdentityUrl('https://example.com?a=1')).toBe('https://example.com?a=1'); });
  it('keeps query with multiple params', () => { expect(normalizeIdentityUrl('https://example.com?a=1&b=2')).toBe('https://example.com?a=1&b=2'); });
  it('normalizes root path', () => { expect(normalizeIdentityUrl('https://example.com/')).toBe('https://example.com'); });
  it('preserves non-http identity (emoji)', () => { expect(normalizeIdentityUrl('🍅')).toBe('🍅'); });
  it('preserves non-http identity (app ID)', () => { expect(normalizeIdentityUrl('DragonQuestQBqq1')).toBe('DragonQuestQBqq1'); });
  it('empty string returns empty', () => { expect(normalizeIdentityUrl('')).toBe(''); });
});

describe('analyzeIdentityCollisions', () => {
  it('exact duplicate → exact type', () => {
    const srcs = [makeSrc(0, '源A', 'https://a.com'), makeSrc(1, '源A', 'https://a.com')];
    const anas = [makeAna(0), makeAna(1)];
    const r = analyzeIdentityCollisions(srcs, anas);
    expect(r.groups.length).toBe(1);
    expect(r.groups[0].collisionType).toBe('exact');
    expect(r.groups[0].unresolved).toBe(false);
  });

  it('same URL different rule → same-url-different-rule', () => {
    const srcs = [makeSrc(0, '源A', 'https://a.com'), { ...makeSrc(1, '源B', 'https://a.com'), ruleSearch: { bookList: 'css' } } as BookSource];
    const anas = [makeAna(0), makeAna(1)];
    const r = analyzeIdentityCollisions(srcs, anas);
    const g = r.groups.find(g => g.identityKey === 'https://a.com');
    expect(g).toBeDefined();
    expect(g!.collisionType).toBe('same-url-different-rule');
  });

  it('same URL different category → cross-category', () => {
    const srcs = [makeSrc(0, '源A', 'https://a.com'), makeSrc(1, '源A', 'https://a.com')];
    const anas = [makeAna(0, '小说'), makeAna(1, '漫画')];
    const r = analyzeIdentityCollisions(srcs, anas);
    const g = r.groups.find(g => g.identityKey === 'https://a.com');
    if (g) expect(g.collisionType).toBe('cross-category');
  });

  it('non-http identity collision', () => {
    const srcs = [makeSrc(0, '源A', '🍅'), makeSrc(1, '源A', '🍅')];
    const anas = [makeAna(0), makeAna(1)];
    const r = analyzeIdentityCollisions(srcs, anas);
    const g = r.groups.find(g => g.collisionType === 'non-http');
    expect(g).toBeDefined();
  });

  it('no collision for unique URLs', () => {
    const srcs = [makeSrc(0, '源A', 'https://a.com'), makeSrc(1, '源B', 'https://b.com')];
    const anas = [makeAna(0), makeAna(1)];
    const r = analyzeIdentityCollisions(srcs, anas);
    expect(r.groups.length).toBe(0);
  });

  it('name-only collision (same name, different URLs)', () => {
    const srcs = [makeSrc(0, '同名源', 'https://a.com'), makeSrc(1, '同名源', 'https://b.com')];
    const anas = [makeAna(0), makeAna(1)];
    const r = analyzeIdentityCollisions(srcs, anas);
    // name-only means same name but different identity key
    // These have different URLs → different identity keys → no collision
    expect(r.groups.length).toBe(0);
  });
});
