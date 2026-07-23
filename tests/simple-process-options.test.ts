import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INTERNAL_CAPABILITIES,
  createDefaultSimpleProcessOptions,
  createProcessSummary,
  toSafeResultName,
  toInternalProcessOptions,
  splitProcessOptions,
  type SimpleProcessOptions,
  migrateLegacyProcessOptions,
} from '../src/contracts/simple-process-options.js';

function base(overrides: Partial<SimpleProcessOptions> = {}): SimpleProcessOptions {
  return {
    ...createDefaultSimpleProcessOptions('我的书源-整理结果'),
    ...overrides,
    advanced: {
      ...createDefaultSimpleProcessOptions('我的书源-整理结果').advanced,
      ...overrides.advanced,
    },
  };
}

describe('simple process options', () => {
  it('uses the conservative first-open defaults', () => {
    expect(createDefaultSimpleProcessOptions('我的书源-整理结果')).toEqual({
      schemaVersion: 1,
      outputScope: 'recommended',
      dedupeMode: 'keep-all',
      nameMode: 'standard',
      groupingMode: 'preserve',
      resultName: '我的书源-整理结果',
      advanced: { validationMode: 'revalidate', concurrency: 'auto', appendQualityStars: false },
    });
  });

  it('normalizes result names to the backend-safe one-segment format', () => {
    expect(toSafeResultName('我的 书源 (备份).json')).toBe('我的-书源-备份');
    expect(toSafeResultName('***')).toBe('书源-整理结果');
  });

  it.each([
    ['verified-only', 'keep-all', 'cautious', 'preserve', 'auto', 'none', 'cautious', 'preserve', 16],
    ['recommended', 'same-url-best', 'standard', 'auto', 'stable', 'url', 'standard', 'category-first', 8],
    ['maximum', 'same-url-best', 'pure', 'auto', 'fast', 'url', 'pure', 'category-first', 32],
  ] as const)('maps %s / %s / %s / %s / %s safely', (outputScope, dedupeMode, nameMode, groupingMode, concurrency, dedupeLevel, expectedNameMode, groupMode, expectedConcurrency) => {
    const result = toInternalProcessOptions(base({ outputScope, dedupeMode, nameMode, groupingMode, advanced: { validationMode: 'revalidate', concurrency, appendQualityStars: true } }), {
      snapshotAvailable: false,
      capabilities: DEFAULT_INTERNAL_CAPABILITIES,
    });

    expect(result.unsupportedSelections).toEqual([]);
    expect(result.options).toMatchObject({
      outputScope,
      dedupeLevel,
      nameMode: expectedNameMode,
      groupMode,
      concurrency: expectedConcurrency,
      online: true,
      appendQualityStars: true,
      writeNormalizedUrl: false,
      strict: true,
      includeUnknown: false,
      includeComplex: false,
      includeUnavailable: false,
    });
  });

  it.each([
    ['none', 'keep-all'], ['report-only', 'keep-all'], ['exact', 'keep-all'], ['url', 'same-url-best'],
    ['conservative', 'keep-all'], ['aggressive', 'keep-all'], ['rule-fingerprint', 'keep-all'], ['unknown-old-mode', 'keep-all'],
  ] as const)('migrates legacy dedupe %s to %s', (dedupe, expected) => {
    const migrated = migrateLegacyProcessOptions({ dedupe }, '结果');
    expect(migrated.options.dedupeMode).toBe(expected);
  });

  it('maps comprehensive-best to the snapshot-v2 initial export without blocking the simple panel', () => {
    const result = toInternalProcessOptions(base({ dedupeMode: 'comprehensive-best' }), {
      snapshotAvailable: false,
      capabilities: DEFAULT_INTERNAL_CAPABILITIES,
    });

    expect(result.unsupportedSelections).toEqual([]);
    expect(result.options.dedupeLevel).toBe('conservative');
  });

  it('blocks snapshot reuse until an actual snapshot-reuse path exists', () => {
    const result = toInternalProcessOptions(base({ advanced: { validationMode: 'reuse-snapshot', concurrency: 'auto', appendQualityStars: false } }), {
      snapshotAvailable: true,
      capabilities: DEFAULT_INTERNAL_CAPABILITIES,
    });

    expect(result.unsupportedSelections).toEqual(['使用已有校验结果']);
    expect(result.options.online).toBe(true);
  });

  it('splits simple settings into validation runtime controls and a snapshot-v2 profile without legacy dedupeLevel', () => {
    const split = splitProcessOptions(base({ dedupeMode: 'comprehensive-best', outputScope: 'maximum', groupingMode: 'auto' }));
    expect(split.validationOptions).not.toHaveProperty('dedupeLevel');
    expect(split.validationOptions).toMatchObject({ online: true, keepDuplicateVariants: true, outputScope: 'maximum' });
    expect(split.exportProfile).toMatchObject({ dedupeMode: 'comprehensive-best', groupingMode: 'auto', outputScope: 'maximum' });
  });

  it('generates a Chinese summary without internal enum labels', () => {
    const summary = createProcessSummary(base());
    expect(summary).toContain('确认可用和复杂待确认');
    expect(summary).toContain('不自动删除重复项');
    expect(summary).not.toMatch(/recommended|keep-all|category-first|unknown/i);
  });
});
