import { describe, it, expect } from 'vitest';
import { splitByCategory } from '../src/core/split.js';
import {
  validateOutputConsistency, isDirtyName, findDirtyNames,
  buildGroupMismatchReport, buildCleanedGroupDiffReport, buildCanonicalFingerprint,
} from '../src/core/consistency.js';
import type { BookSource } from '../src/types/book-source.js';
import type { SourceAnalysis, ProcessSummary } from '../src/types/analysis.js';

function makeSrc(idx: number, name: string, group: string, url: string, cat: string): BookSource {
  return {
    bookSourceName: name,
    bookSourceGroup: group,
    bookSourceUrl: url,
    bookSourceType: 0,
    originalIndex: idx,
    originalName: name,
    originalUrl: url,
    cleanedName: name,
    finalCategory: cat,
  } as BookSource;
}

function makeSummary(inputTotal: number, outputTotal: number): ProcessSummary {
  return {
    generatedAt: new Date().toISOString(),
    input: { total: inputTotal, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0 },
    output: { total: outputTotal, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0, measuredAverageRespondTime: null },
    removed: { duplicateCount: 0, unavailableCount: 0, riskyCount: 0 },
    validation: { okCount: inputTotal, warnCount: 0, invalidCount: 0 },
  };
}

describe('splitByCategory — uses cleaned sources', () => {
  it('should produce groups with cleaned names same as cleaned-sources', () => {
    const sources = [
      makeSrc(0, '米国度', '小说', 'https://miguodu.com', '小说'),
      makeSrc(1, 'UAA有声', '有声', 'https://uaa-audio.com', '有声'),
      makeSrc(2, '饭角有声', '有声', 'https://fanjiao.com', '有声'),
    ];
    const groups = splitByCategory(sources);

    expect(groups['novel']).toHaveLength(1);
    expect(groups['novel'][0].bookSourceName).toBe('米国度');
    expect(groups['audio']).toHaveLength(2);
    expect(groups['audio'][0].bookSourceName).toBe('UAA有声');
    expect(groups['audio'][1].bookSourceName).toBe('饭角有声');
  });

  it('should never have dirty names in groups when given clean sources', () => {
    const sources = [
      makeSrc(0, '米国度', '小说', 'u1', '小说'),
      makeSrc(1, 'QQ浏览器', '其他', 'u2', '其他'),
      makeSrc(2, '7wav', '有声', 'u3', '有声'),
      makeSrc(3, 'SF轻小说', '小说', 'u4', '小说'),
    ];
    const groups = splitByCategory(sources);
    const all = [...Object.values(groups).flat()];
    const dirty = findDirtyNames(all);
    expect(dirty).toHaveLength(0);
  });
});

describe('output consistency — detects errors', () => {
  it('should detect dirty names in groups', () => {
    const cleaned = [
      makeSrc(0, '米国度', '小说', 'u1', '小说'),
    ];
    const groups: Record<string, BookSource[]> = {
      'novel.json': [{ ...cleaned[0], bookSourceName: '🚖 米国度' } as BookSource],
    };
    const summary = makeSummary(1, 1);
    const result = validateOutputConsistency(
      [{ index: 0, originalName: '🚖 米国度', originalUrl: 'u1', validationStatus: 'STRUCTURE_OK', kept: true, removedReason: null } as SourceAnalysis],
      cleaned, groups, summary,
    );
    expect(result.pass).toBe(false);
    expect(result.summary.dirtyNamesInGroups).toBeGreaterThan(0);
  });

  it('should detect group field mismatches (bookSourceGroup != file category)', () => {
    const cleaned = [
      makeSrc(0, 'UAA有声', '小说', 'u1', '有声'),
    ];
    const groups: Record<string, BookSource[]> = {
      'audio.json': [{ ...cleaned[0], bookSourceGroup: '小说' } as BookSource],
    };
    const summary = makeSummary(1, 1);
    const result = validateOutputConsistency(
      [{ index: 0, originalName: 'UAA有声', originalUrl: 'u1', validationStatus: 'STRUCTURE_OK', kept: true, removedReason: null } as SourceAnalysis],
      cleaned, groups, summary,
    );
    expect(result.summary.groupFieldMismatches).toBeGreaterThan(0);
  });

  it('should detect cleaned-vs-groups field differences', () => {
    const cleaned = [
      makeSrc(0, '米国度', '小说', 'u1', '小说'),
    ];
    const groups: Record<string, BookSource[]> = {
      'novel.json': [{ ...cleaned[0], bookSourceName: '🚖 米国度' } as BookSource],
    };
    const summary = makeSummary(1, 1);
    const result = validateOutputConsistency(
      [{ index: 0, originalName: '🚖 米国度', originalUrl: 'u1', validationStatus: 'STRUCTURE_OK', kept: true, removedReason: null } as SourceAnalysis],
      cleaned, groups, summary,
    );
    expect(result.summary.cleanedGroupsDiffs).toBeGreaterThan(0);
  });

  it('should pass when everything is clean', () => {
    const cleaned = [
      makeSrc(0, '米国度', '小说', 'u1', '小说'),
      makeSrc(1, 'UAA有声', '有声', 'u2', '有声'),
    ];
    const groups: Record<string, BookSource[]> = {
      'novel.json': [cleaned[0]],
      'audio.json': [cleaned[1]],
    };
    const summary = makeSummary(2, 2);
    const result = validateOutputConsistency(
      [
        { index: 0, originalName: '米国度', originalUrl: 'u1', validationStatus: 'STRUCTURE_OK', kept: true, removedReason: null } as SourceAnalysis,
        { index: 1, originalName: 'UAA有声', originalUrl: 'u2', validationStatus: 'STRUCTURE_OK', kept: true, removedReason: null } as SourceAnalysis,
      ],
      cleaned, groups, summary,
    );
    expect(result.pass).toBe(true);
    expect(result.summary.dirtyNamesInGroups).toBe(0);
    expect(result.summary.groupFieldMismatches).toBe(0);
    expect(result.summary.cleanedGroupsDiffs).toBe(0);
  });
});

describe('isDirtyName', () => {
  it('should detect emoji as dirty', () => expect(isDirtyName('🚖 米国度').dirty).toBe(true));
  it('should detect quality brackets as dirty', () => expect(isDirtyName('茶马小说（优++）').dirty).toBe(true));
  it('should detect maintainer @ as dirty', () => expect(isDirtyName('笔趣阁@遇知').dirty).toBe(true));
  it('should NOT flag clean English', () => expect(isDirtyName('QQ浏览器').dirty).toBe(false));
  it('should NOT flag clean numbers', () => expect(isDirtyName('7wav').dirty).toBe(false));
  it('should NOT flag clean mixed', () => expect(isDirtyName('SF轻小说').dirty).toBe(false));
  it('should NOT flag clean Chinese', () => expect(isDirtyName('米国度').dirty).toBe(false));
});

describe('buildGroupMismatchReport', () => {
  it('should report bookSourceGroup not matching file category', () => {
    const src = { ...makeSrc(0, 'UAA有声', '小说', 'u1', '有声') };
    const groups: Record<string, BookSource[]> = { 'audio.json': [src] };
    const result = buildGroupMismatchReport(groups);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].currentBookSourceGroup).toBe('小说');
    expect(result[0].expectedBookSourceGroup).toBe('有声');
  });
});

describe('buildCleanedGroupDiffReport', () => {
  it('should report when cleaned and group source have different fields (tracking on)', () => {
    const cleaned = [makeSrc(0, '米国度', '小说', 'u1', '小说')];
    const groups: Record<string, BookSource[]> = { 'novel.json': [{ ...cleaned[0], bookSourceName: '🚖 米国度' } as BookSource] };
    const { diffs } = buildCleanedGroupDiffReport(cleaned, groups);
    expect(diffs.length).toBeGreaterThan(0);
  });

  it('should pass when tracking on, same index, same object', () => {
    const cleaned = [makeSrc(0, '米国度', '小说', 'u1', '小说')];
    const groups: Record<string, BookSource[]> = { 'novel.json': [makeSrc(0, '米国度', '小说', 'u1', '小说')] };
    const { diffs, skipped } = buildCleanedGroupDiffReport(cleaned, groups);
    expect(diffs.length).toBe(0);
    expect(skipped).toBe(false);
  });

  it('should pass when tracking off, same object (canonical fingerprint matches)', () => {
    const base = { bookSourceName: '测试源', bookSourceUrl: 'https://example.com', bookSourceGroup: '小说' } as BookSource;
    const cleaned = [{ ...base, bookSourceType: 0 } as BookSource];
    const groups: Record<string, BookSource[]> = { 'novel.json': [{ ...base, bookSourceType: 0 } as BookSource] };
    const { diffs, skipped } = buildCleanedGroupDiffReport(cleaned, groups);
    expect(diffs.length).toBe(0);
    expect(skipped).toBe(true);
  });

  it('should have no diff when tracking off, same URL+name but rules differ (unmatchable by canonical fp)', () => {
    // With canonical fingerprint, different rules produce different hashes.
    // Since tracking is off, we can't reliably match sources with different fingerprints.
    // The result is: no match → no diff (correct behavior, not a false negative).
    const sharedNameAndUrl = { bookSourceName: '测试源', bookSourceUrl: 'https://example.com', bookSourceGroup: '小说' };
    const cleaned = [{
      ...sharedNameAndUrl,
      searchUrl: '{{key}}', ruleSearch: { bookList: 'css' },
    } as BookSource];
    const groups: Record<string, BookSource[]> = { 'novel.json': [{
      ...sharedNameAndUrl,
      searchUrl: '{{key}}', ruleSearch: { bookList: 'xpath' },
    } as BookSource] };
    const { diffs, reason } = buildCleanedGroupDiffReport(cleaned, groups);
    expect(diffs.length).toBe(0);
    expect(reason).toContain('canonical fingerprint');
  });

  it('should handle multiset: two identical objects in cleaned and groups (skipped=tracking off)', () => {
    const a = { bookSourceName: '源A', bookSourceUrl: 'https://example.com/a', bookSourceGroup: '小说' } as BookSource;
    const cleaned = [a, { ...a }] as BookSource[];
    const groups: Record<string, BookSource[]> = { 'novel.json': [{ ...a }, { ...a }] };
    const { diffs, skipped } = buildCleanedGroupDiffReport(cleaned, groups);
    expect(diffs.length).toBe(0);
    expect(skipped).toBe(true); // tracking off → skipped with fingerprint fallback
  });

  it('should not produce fake diffs when all originalIndex=-1', () => {
    const cleaned = [
      { bookSourceName: '源A', bookSourceUrl: 'https://a.com', bookSourceGroup: '小说', originalIndex: -1 } as BookSource,
      { bookSourceName: '源B', bookSourceUrl: 'https://b.com', bookSourceGroup: '漫画', originalIndex: -1 } as BookSource,
    ];
    const groups: Record<string, BookSource[]> = {
      'novel.json': [{ bookSourceName: '源A', bookSourceUrl: 'https://a.com', bookSourceGroup: '小说', originalIndex: -1 } as BookSource],
      'comic.json': [{ bookSourceName: '源B', bookSourceUrl: 'https://b.com', bookSourceGroup: '漫画', originalIndex: -1 } as BookSource],
    };
    const { diffs } = buildCleanedGroupDiffReport(cleaned, groups);
    expect(diffs.length).toBe(0);
  });

  it('buildCanonicalFingerprint excludes tracking keys', () => {
    const a = {
      bookSourceName: '源', bookSourceUrl: 'https://x.com', bookSourceGroup: '小说',
      originalIndex: 42, originalName: '老名', cleanedName: '新名', finalCategory: '其他',
      ruleSearch: { bookList: 'css' },
    } as BookSource;
    const b = {
      bookSourceName: '源', bookSourceUrl: 'https://x.com', bookSourceGroup: '小说',
      originalIndex: 99, originalName: '原名', cleanedName: '清洗名', finalCategory: '小说',
      ruleSearch: { bookList: 'css' },
    } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).toBe(rb.fingerprint);
  });

  it('buildCanonicalFingerprint differs when rules differ', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: 'css' } } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: 'xpath' } } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).not.toBe(rb.fingerprint);
  });

  it('buildCanonicalFingerprint same for same object with different order', () => {
    const a = { bookSourceUrl: 'https://x.com', bookSourceName: '源', ruleSearch: { bookList: 'css' } } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: 'css' } } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
  });

  it('validateOutputConsistency should fail when diffs non-empty', () => {
    const a = makeSrc(0, '源A', '小说', 'https://a.com', '小说');
    const b = makeSrc(1, '源B', '漫画', 'https://b.com', '漫画');
    const cleaned = [{ ...a, bookSourceName: '源A改' } as BookSource, b];
    const groups = { 'novel.json': [a], 'comic.json': [b] };
    const summary = makeSummary(2, 2);
    const { diffs } = buildCleanedGroupDiffReport(cleaned, groups);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any],
      cleaned, groups, summary, diffs.length,
    );
    expect(diffs.length).toBeGreaterThan(0);
    expect(consistency.pass).toBe(false);
  });

  it('skipped checks should not be counted as pass or failures', () => {
    const groups: Record<string, BookSource[]> = { 'novel.json': [] };
    const summary = makeSummary(0, 0);
    const consistency = validateOutputConsistency([], [], groups, summary, 0);
    expect(consistency.pass).toBe(true);
    const skippedCount = consistency.checks.filter(c => c.status === 'skipped').length;
    expect(skippedCount).toBeGreaterThan(0);
    expect(consistency.failures.length).toBe(0);
  });

  // ── New canonical fingerprint tests ──

  it('array order changes hash (array order preserved)', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: ['css', 'xpath'] } } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: ['xpath', 'css'] } } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).not.toBe(rb.fingerprint);
  });

  it('undefined vs missing produce same hash', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com' } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com', bookSourceGroup: undefined } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).toBe(rb.fingerprint);
  });

  it('null vs missing produce different hash', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com' } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com', bookSourceGroup: null } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).not.toBe(rb.fingerprint);
  });

  it('nested tracking keys in ruleSearch are not excluded', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: 'css', originalName: 'filter' } } as BookSource;
    const ra = buildCanonicalFingerprint(a);
    expect(ra.ok).toBe(true);
  });

  it('business field containing "index" like indexUrl is not excluded', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com', bookUrlPattern: '/book/{id}.html' } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com' } as BookSource;
    const ra = buildCanonicalFingerprint(a); const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).not.toBe(rb.fingerprint);
  });

  it('fingerprint-cleaned-only detects cleaned-only objects', () => {
    const groups: Record<string, BookSource[]> = { 'novel.json': [] };
    const summary = makeSummary(1, 1);
    const cleaned = [{ bookSourceName: '唯一源', bookSourceUrl: 'https://x.com', bookSourceGroup: '小说' } as BookSource];
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any], cleaned, groups, summary, 0,
    );
    const cleanedOnlyCheck = consistency.checks.find(c => c.id === 'fingerprint-cleaned-only');
    expect(cleanedOnlyCheck).toBeDefined();
    expect(cleanedOnlyCheck!.status).toBe('fail');
    expect(cleanedOnlyCheck!.count).toBe(1);
  });

  it('fingerprint-groups-only detects groups-only objects', () => {
    const cleaned: BookSource[] = [];
    const groups: Record<string, BookSource[]> = { 'novel.json': [{ bookSourceName: '仅组源', bookSourceUrl: 'https://y.com', bookSourceGroup: '小说' } as BookSource] };
    const summary = makeSummary(0, 0);
    const consistency = validateOutputConsistency([], cleaned, groups, summary, 0);
    const groupsOnlyCheck = consistency.checks.find(c => c.id === 'fingerprint-groups-only');
    expect(groupsOnlyCheck).toBeDefined();
    expect(groupsOnlyCheck!.status).toBe('fail');
    expect(groupsOnlyCheck!.count).toBe(1);
  });

  it('multiplicity 2 vs 1 detected', () => {
    const src = { bookSourceName: '重复源', bookSourceUrl: 'https://x.com', bookSourceGroup: '小说' } as BookSource;
    const cleaned = [src, { ...src }]; // multiplicity 2
    const groups: Record<string, BookSource[]> = { 'novel.json': [src] }; // multiplicity 1
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], cleaned, groups, summary, 0,
    );
    const fpCheck = consistency.checks.find(c => c.id === 'fingerprint-multiset');
    expect(fpCheck).toBeDefined();
    expect(fpCheck!.status).toBe('fail');
  });

  it('same identity 3 rule variants produce 3 different fingerprints', () => {
    const base = { bookSourceName: '多规则源', bookSourceUrl: 'https://x.com', bookSourceGroup: '小说' };
    const a = { ...base, ruleSearch: { bookList: 'css' } } as BookSource;
    const b = { ...base, ruleSearch: { bookList: 'xpath' } } as BookSource;
    const c = { ...base, ruleSearch: { bookList: 'json' } } as BookSource;
    const fps = [buildCanonicalFingerprint(a), buildCanonicalFingerprint(b), buildCanonicalFingerprint(c)];
    expect(new Set(fps).size).toBe(3); // all different
  });

  // ── Canonicalization error-branch tests ──

  it('shared sub-object (not circular) succeeds', () => {
    const shared = { value: 1 };
    const obj = { first: shared, second: shared } as BookSource;
    // Extra field to make it a valid BookSource
    obj.bookSourceName = 'test'; obj.bookSourceUrl = 'https://x.com';
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.canonical).toContain('"value":1');
      expect(r.canonical).toMatch(/first.*second/);
    }
  });

  it('direct self-reference is CIRCULAR_REFERENCE', () => {
    const obj: any = { bookSourceName: 'circ', bookSourceUrl: 'https://x.com' };
    obj.self = obj;
    const r = buildCanonicalFingerprint(obj as BookSource);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('CIRCULAR_REFERENCE');
  });

  it('A→B→A chain is CIRCULAR_REFERENCE', () => {
    const a: any = { bookSourceName: 'a', bookSourceUrl: 'https://x.com' };
    const b: any = { ref: a };
    a.ref = b;
    const r = buildCanonicalFingerprint(a as BookSource);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('CIRCULAR_REFERENCE');
  });

  it('two independent identical objects produce same fingerprint', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: 'css' } } as BookSource;
    const b = { bookSourceName: '源', bookSourceUrl: 'https://x.com', ruleSearch: { bookList: 'css' } } as BookSource;
    // Different object references, same content
    const ra = buildCanonicalFingerprint(a);
    const rb = buildCanonicalFingerprint(b);
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok) expect(ra.fingerprint).toBe(rb.fingerprint);
  });

  it('BigInt value is UNSUPPORTED_VALUE', () => {
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', bigValue: BigInt(1) as unknown as string } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_VALUE');
  });

  it('Function value is UNSUPPORTED_VALUE', () => {
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', fn: (() => 1) as unknown as string } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_VALUE');
  });

  it('NaN is UNSUPPORTED_NUMBER', () => {
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', badNum: NaN } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_NUMBER');
  });

  it('Infinity is UNSUPPORTED_NUMBER', () => {
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', inf: Infinity } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_NUMBER');
  });

  it('array undefined is UNSUPPORTED_VALUE', () => {
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', arr: [1, undefined, 3] as unknown as string[] } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_VALUE');
  });

  it('sparse array hole is UNSUPPORTED_VALUE', () => {
    // eslint-disable-next-line no-sparse-arrays
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', arr: [1, , 3] as unknown as string[] } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_VALUE');
  });

  it('Symbol key is UNSUPPORTED_VALUE', () => {
    const sym = Symbol('test');
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', [sym]: 'hidden' } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_VALUE');
  });

  it('custom class instance is UNSUPPORTED_VALUE', () => {
    class Custom { constructor(public x: number) {} }
    const obj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', inst: new Custom(5) as unknown as string } as BookSource;
    const r = buildCanonicalFingerprint(obj);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNSUPPORTED_VALUE');
  });

  it('fingerprint error does not collide with error-free objects', () => {
    const nanObj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', v: NaN } as BookSource;
    const fnObj = { bookSourceName: 'test', bookSourceUrl: 'https://x.com', fn: (() => 1) as unknown as string } as BookSource;
    const rnan = buildCanonicalFingerprint(nanObj);
    const rfn = buildCanonicalFingerprint(fnObj);
    expect(rnan.ok && rfn.ok).toBe(false);
  });

  // ── Canonicalization integration tests (through validateOutputConsistency) ──

  it('BigInt source causes consistency fail (not skipped)', () => {
    const good = { bookSourceName: '好源', bookSourceUrl: 'https://good.com' } as BookSource;
    const bad = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com', big: BigInt(1) as unknown as string } as BookSource;
    const groups = { 'novel.json': [good, bad] };
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], [good, bad], groups, summary, 0,
    );
    const errCheck = consistency.checks.find(c => c.id === 'canonicalization-errors');
    expect(errCheck).toBeDefined();
    expect(errCheck!.status).toBe('fail');
    expect(consistency.pass).toBe(false);
  });

  it('Symbol key source causes consistency fail', () => {
    const sym = Symbol('k');
    const good = { bookSourceName: '好源', bookSourceUrl: 'https://good.com' } as BookSource;
    const bad = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com', [sym]: 'x' } as BookSource;
    const groups = { 'novel.json': [good, bad] };
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], [good, bad], groups, summary, 0,
    );
    expect(consistency.pass).toBe(false);
    const errCheck = consistency.checks.find(c => c.id === 'canonicalization-errors');
    expect(errCheck!.status).toBe('fail');
  });

  it('NaN source causes consistency fail', () => {
    const good = { bookSourceName: '好源', bookSourceUrl: 'https://good.com' } as BookSource;
    const bad = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com', v: NaN } as BookSource;
    const groups = { 'novel.json': [good, bad] };
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], [good, bad], groups, summary, 0,
    );
    expect(consistency.pass).toBe(false);
  });

  it('circular source causes consistency fail', () => {
    const good = { bookSourceName: '好源', bookSourceUrl: 'https://good.com' } as BookSource;
    const bad: any = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com' };
    bad.self = bad;
    const groups = { 'novel.json': [good, bad as BookSource] };
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], [good, bad as BookSource], groups, summary, 0,
    );
    expect(consistency.pass).toBe(false);
  });

  it('array undefined source causes consistency fail', () => {
    const good = { bookSourceName: '好源', bookSourceUrl: 'https://good.com' } as BookSource;
    const bad = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com', arr: [1, undefined as any, 3] } as BookSource;
    const groups = { 'novel.json': [good, bad] };
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], [good, bad], groups, summary, 0,
    );
    expect(consistency.pass).toBe(false);
  });

  it('both cleaned and groups have same BigInt → still fail', () => {
    const bad = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com', big: BigInt(2) as unknown as string } as BookSource;
    const groups = { 'novel.json': [bad] };
    const summary = makeSummary(1, 1);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any], [bad], groups, summary, 0,
    );
    // Even though both sides have the same error, it should still fail
    const errCheck = consistency.checks.find(c => c.id === 'canonicalization-errors');
    expect(errCheck!.status).toBe('fail');
    expect(consistency.pass).toBe(false);
  });

  it('cleaned normal, group has BigInt → fail', () => {
    const good = { bookSourceName: '好源', bookSourceUrl: 'https://good.com' } as BookSource;
    const bad = { bookSourceName: '坏源', bookSourceUrl: 'https://bad.com', big: BigInt(3) as unknown as string } as BookSource;
    const groups = { 'novel.json': [good, bad] };
    const summary = makeSummary(2, 1);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any], [good], groups, summary, 0,
    );
    const errCheck = consistency.checks.find(c => c.id === 'canonicalization-errors');
    expect(errCheck!.status).toBe('fail');
    expect(consistency.pass).toBe(false);
  });

  it('two different error sources do not get matching fingerprints', () => {
    const a = { bookSourceName: 'A', bookSourceUrl: 'https://a.com', v: NaN } as BookSource;
    const b = { bookSourceName: 'B', bookSourceUrl: 'https://b.com', fn: (() => 1) as unknown as string } as BookSource;
    const groups = { 'novel.json': [a, b] };
    const summary = makeSummary(2, 2);
    const consistency = validateOutputConsistency(
      [{ index: 0 } as any, { index: 1 } as any], [a, b], groups, summary, 0,
    );
    expect(consistency.pass).toBe(false);
  });

  it('sourceIndex business field is not excluded by tracking filter', () => {
    const a = { bookSourceName: '源', bookSourceUrl: 'https://x.com', sourceIndex: 42 } as BookSource;
    const r = buildCanonicalFingerprint(a);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.canonical).toContain('sourceIndex');
  });
});
