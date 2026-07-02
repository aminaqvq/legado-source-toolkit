import { describe, it, expect } from 'vitest';
import {
  validateLegadoCompatibility,
  autoFixLegadoIssues,
  stripMetaFields,
} from '../src/core/legado-compat.js';
import type { BookSource } from '../src/types/book-source.js';

function makeSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bookSourceName: '测试源',
    bookSourceUrl: 'https://example.com',
    bookSourceType: 0,
    searchUrl: 'https://example.com/search/{{key}}',
    ruleSearch: { bookList: 'div', name: 'h3', bookUrl: 'a@href' },
    ruleBookInfo: { name: 'h1' },
    ruleToc: { chapterList: 'ul li', chapterName: 'a' },
    ruleContent: { content: 'div#content' },
    enabled: true,
    ...overrides,
  };
}

describe('validateLegadoCompatibility', () => {
  it('should pass a clean source', () => {
    const source = makeSource();
    const report = validateLegadoCompatibility(source);
    expect(report.pass).toBe(true);
    expect(report.errors).toBe(0);
  });

  it('should flag missing bookSourceName', () => {
    const source = makeSource({ bookSourceName: null });
    const report = validateLegadoCompatibility(source);
    expect(report.errors).toBeGreaterThanOrEqual(1);
    expect(report.issues.some((i) => i.field === 'bookSourceName' && i.severity === 'error')).toBe(true);
  });

  it('should flag non-string rule field values', () => {
    const source = makeSource({ ruleSearch: { bookList: 123, name: 'h3' } });
    const report = validateLegadoCompatibility(source);
    expect(report.warnings).toBeGreaterThanOrEqual(1);
    expect(report.issues.some((i) => i.field === 'ruleSearch.bookList')).toBe(true);
  });

  it('should flag string bookSourceType', () => {
    const source = makeSource({ bookSourceType: '2' });
    const report = validateLegadoCompatibility(source);
    expect(report.issues.some((i) => i.field === 'bookSourceType')).toBe(true);
  });

  it('should flag non-boolean enabled', () => {
    const source = makeSource({ enabled: 'true' });
    const report = validateLegadoCompatibility(source);
    expect(report.issues.some((i) => i.field === 'enabled')).toBe(true);
  });

  it('should flag non-string header', () => {
    const source = makeSource({ header: { 'User-Agent': 'test' } });
    const report = validateLegadoCompatibility(source);
    expect(report.issues.some((i) => i.field === 'header')).toBe(true);
  });
});

describe('autoFixLegadoIssues', () => {
  it('should strip meta fields', () => {
    const source = makeSource({ originalIndex: 0, originalName: 'test', cleanedName: 'test2' });
    const fixes = autoFixLegadoIssues(source);
    expect(fixes).toBe(3);
    expect(source.originalIndex).toBeUndefined();
    expect(source.originalName).toBeUndefined();
    expect(source.cleanedName).toBeUndefined();
  });

  it('should convert string bookSourceType to number', () => {
    const source = makeSource({ bookSourceType: '2' });
    autoFixLegadoIssues(source);
    expect(source.bookSourceType).toBe(2);
  });

  it('should convert boolean enabled to boolean from string', () => {
    const source = makeSource({ enabled: 'true' as unknown as boolean });
    autoFixLegadoIssues(source);
    expect(source.enabled).toBe(true);
  });

  it('should fix non-string rule field values', () => {
    const source = makeSource({ ruleSearch: { bookList: 123, name: 'h3' } });
    autoFixLegadoIssues(source);
    expect((source.ruleSearch as Record<string, unknown>).bookList).toBe('123');
  });

  it('should convert object header to JSON string', () => {
    const source = makeSource({ header: { 'User-Agent': 'test' } });
    autoFixLegadoIssues(source);
    expect(typeof source.header).toBe('string');
    expect(source.header).toContain('User-Agent');
  });
});

describe('stripMetaFields', () => {
  it('should remove all known meta fields', () => {
    const source: BookSource = {
      bookSourceName: 'test',
      bookSourceUrl: 'https://example.com',
      originalIndex: 0 as unknown as undefined,
      originalName: 'test',
      originalUrl: 'https://old.com',
      cleanedName: 'test2',
      finalCategory: '小说',
    } as BookSource;

    const result = stripMetaFields(source);
    expect(result.bookSourceName).toBe('test');
    expect((result as Record<string, unknown>).originalIndex).toBeUndefined();
    expect((result as Record<string, unknown>).originalName).toBeUndefined();
    expect((result as Record<string, unknown>).originalUrl).toBeUndefined();
    expect((result as Record<string, unknown>).cleanedName).toBeUndefined();
    expect((result as Record<string, unknown>).finalCategory).toBeUndefined();
  });
});
