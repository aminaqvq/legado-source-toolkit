import { describe, expect, it } from 'vitest';
import { dedupeSources } from '../src/core/dedupe.js';
import type { BookSource } from '../src/types/book-source.js';
import type { SourceAnalysis } from '../src/types/analysis.js';

function source(index: number, overrides: Partial<BookSource> = {}): BookSource {
  return {
    bookSourceName: `源${index}`,
    bookSourceUrl: 'https://same.example.com/source',
    bookSourceType: 0,
    ruleSearch: { bookList: '.item' },
    ...overrides,
  };
}

function analysis(index: number, overrides: Partial<SourceAnalysis> = {}): SourceAnalysis {
  return {
    index,
    originalName: `源${index}`,
    cleanedName: `源${index}`,
    cleanNameSteps: [],
    originalGroup: '',
    finalGroup: '',
    groupChangeReason: '',
    inferredGroup: '小说',
    originalType: 0,
    originalUrl: 'https://same.example.com/source',
    normalizedUrl: 'https://same.example.com/source',
    normalizedHost: 'same.example.com',
    urlStatus: 'VALID_HTTP',
    urlWarnings: [],
    validationStatus: 'STRUCTURE_OK',
    validationReason: [],
    connectivityStatus: 'NOT_CHECKED',
    connectivityDetail: '',
    measuredRespondTime: null,
    searchStatus: 'NOT_CHECKED',
    searchDetail: '',
    headerStatus: 'none',
    loginRelated: false,
    loginStatus: 'none',
    batchFailureReasons: [],
    batchWarnings: [],
    batchSuggestions: [],
    availability: 'unknown',
    duplicateKey: '',
    duplicateGroupId: null,
    kept: true,
    removedReason: null,
    score: 100 - index,
    scoreBreakdown: {},
    classificationConfidence: 'high',
    classificationTags: [],
    classificationSignals: { fromType: null, fromName: [], fromGroup: null, fromRules: [], finalCategory: '小说', confidence: 'high', conflictTags: [] },
    warnings: [],
    risks: [],
    processedAt: '2026-01-01T00:00:00.000Z',
    js: { hasJs: false, locations: [], features: [], requirements: { core: false, network: false, auth: false, optional: false }, highestRequirement: 'none', skippedBySafeMode: true, scanTruncated: false, scanWarnings: [] },
    ...overrides,
  };
}

describe('dedupeSources pre-filter invariant', () => {
  it.each([
    ['conservative', 'Filtered: disabled source excluded'],
    ['aggressive', 'Filtered: --only-enabled (source not enabled)'],
    ['rule-fingerprint', 'Filtered: non-HTTP source excluded'],
  ] as const)('never restores a pre-filtered source in %s mode', (level, reason) => {
    const sources = [source(0), source(1)];
    const analyses = [
      analysis(0, { kept: false, removedReason: reason, score: 999 }),
      analysis(1, { kept: true, score: 1 }),
    ];

    const result = dedupeSources(sources, analyses, { level });

    expect(result.kept).toEqual([false, true]);
    expect(analyses[0].removedReason).toBe(reason);
    expect(result.groups).toHaveLength(0);
  });

  it('keeps pre-filtered members out of winner selection', () => {
    const sources = [source(0), source(1), source(2)];
    const analyses = [
      analysis(0, { kept: false, removedReason: 'Filtered: dead source keyword match (name)', score: 999 }),
      analysis(1, { kept: true, score: 90 }),
      analysis(2, { kept: true, score: 80 }),
    ];

    const result = dedupeSources(sources, analyses, { level: 'conservative' });

    expect(result.kept).toEqual([false, true, false]);
    expect(result.groups[0]).toMatchObject({ keptIndex: 1, removedIndices: [2] });
    expect(analyses[0].removedReason).toContain('dead source');
  });

  it('preserves prior kept states in none mode', () => {
    const analyses = [analysis(0, { kept: false, removedReason: 'Filtered: disabled source excluded' }), analysis(1)];
    const result = dedupeSources([source(0), source(1)], analyses, { level: 'none' });
    expect(result.kept).toEqual([false, true]);
    expect(analyses[0].removedReason).toBe('Filtered: disabled source excluded');
  });
});
