import { describe, it, expect } from 'vitest';
import { analyzeIdentityCollisions, buildCollisionReport, buildDuplicateVariantsReport, generateCollisionCsv } from '../src/core/identity-collision.js';
import type { BookSource } from '../src/types/book-source.js';
import type { SourceAnalysis } from '../src/types/analysis.js';

function makeSrc(index: number, name: string, url: string, group = '小说'): BookSource {
  return { bookSourceName: name, bookSourceUrl: url, bookSourceGroup: group, bookSourceType: 0 } as BookSource;
}
function makeAna(index: number, group = '小说'): SourceAnalysis {
  return { index, originalName: `src${index}`, inferredGroup: group } as SourceAnalysis;
}

describe('collision report generation', () => {

  it('no collision → empty reports with schemaVersion', () => {
    const srcs = [makeSrc(0, 'A', 'https://a.com'), makeSrc(1, 'B', 'https://b.com')];
    const anas = [makeAna(0), makeAna(1)];
    const { groups } = analyzeIdentityCollisions(srcs, anas);
    expect(groups.length).toBe(0);

    const report = buildCollisionReport(groups);
    expect(report.schemaVersion).toBe('1.0');
    expect(report.groups.length).toBe(0);
    expect(report.generatedAt).toBeTruthy();

    const variants = buildDuplicateVariantsReport(groups);
    expect(variants.groups.length).toBe(0);

    const csv = generateCollisionCsv(groups);
    expect(csv).toContain('groupId');
  });

  it('exact collision report', () => {
    const srcs = [makeSrc(0, 'A', 'https://a.com'), makeSrc(1, 'A', 'https://a.com')];
    const anas = [makeAna(0), makeAna(1)];
    const { groups } = analyzeIdentityCollisions(srcs, anas);
    expect(groups.length).toBe(1);

    const report = buildCollisionReport(groups);
    expect(report.groups[0].collisionType).toBe('exact');
    expect(report.groups[0].memberIndexes).toEqual([0, 1]);

    const variants = buildDuplicateVariantsReport(groups);
    // exact resolved → not in variants
    expect(variants.groups.length).toBe(0);
  });

  it('same-url-different-rule variant report', () => {
    const srcs = [makeSrc(0, 'A', 'https://a.com'), { ...makeSrc(1, 'B', 'https://a.com'), ruleSearch: { bookList: 'css' } } as BookSource];
    const anas = [makeAna(0), makeAna(1)];
    const { groups } = analyzeIdentityCollisions(srcs, anas);
    const g = groups.find(g => g.collisionType === 'same-url-different-rule');
    expect(g).toBeDefined();

    const variants = buildDuplicateVariantsReport(groups);
    expect(variants.groups.length).toBeGreaterThanOrEqual(1);
  });

  it('CSV has correct row count', () => {
    const srcs = [
      makeSrc(0, 'A', 'https://a.com'), makeSrc(1, 'A', 'https://a.com'),
      makeSrc(2, 'B', 'https://b.com'),
    ];
    const anas = [makeAna(0), makeAna(1), makeAna(2)];
    const { groups } = analyzeIdentityCollisions(srcs, anas);
    const csv = generateCollisionCsv(groups);
    const rows = csv.split('\n').filter(r => r.trim());
    // header + 1 group = 2 rows
    expect(rows.length).toBe(1 + groups.length);
  });

  it('empty file is valid', () => {
    const report = buildCollisionReport([]);
    expect(JSON.stringify(report)).toBe('{"schemaVersion":"1.0","generatedAt":"' + report.generatedAt + '","groups":[]}');
  });
});
