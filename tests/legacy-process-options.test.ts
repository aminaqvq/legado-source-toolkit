import { describe, expect, it } from 'vitest';
import { migrateLegacyProcessOptions } from '../src/contracts/simple-process-options.js';

describe('legacy process option migration', () => {
  it.each([
    ['complete old options', { outDir: '旧结果', includeComplex: true, dedupe: 'url', groupMode: 'category-first', nameMode: 'pure', concurrency: 32, appendQualityStars: true }, { outputScope: 'recommended', dedupeMode: 'same-url-best', groupingMode: 'auto', nameMode: 'pure', concurrency: 'fast', appendQualityStars: true }],
    ['missing fields', {}, { outputScope: 'recommended', dedupeMode: 'keep-all', groupingMode: 'preserve', nameMode: 'standard', concurrency: 'auto', appendQualityStars: false }],
    ['invalid enums', { outputScope: 'not-real', dedupe: 'aggressive', groupMode: 'overwrite', nameMode: 'loose' }, { outputScope: 'recommended', dedupeMode: 'keep-all', groupingMode: 'preserve', nameMode: 'standard', concurrency: 'auto', appendQualityStars: false }],
    ['include flags', { includeUnknown: true }, { outputScope: 'maximum', dedupeMode: 'keep-all', groupingMode: 'preserve', nameMode: 'standard', concurrency: 'auto', appendQualityStars: false }],
    ['legacy exact is not normalized URL dedupe', { dedupe: 'exact' }, { outputScope: 'recommended', dedupeMode: 'keep-all', groupingMode: 'preserve', nameMode: 'standard', concurrency: 'auto', appendQualityStars: false }],
    ['legacy group report-only is safe preserve', { groupMode: 'report-only' }, { outputScope: 'recommended', dedupeMode: 'keep-all', groupingMode: 'preserve', nameMode: 'standard', concurrency: 'auto', appendQualityStars: false }],
  ] as const)('%s maps to the safe user model', (_name, legacy, expected) => {
    const result = migrateLegacyProcessOptions(legacy, '书源-整理结果');
    expect(result.options).toMatchObject({
      outputScope: expected.outputScope,
      dedupeMode: expected.dedupeMode,
      groupingMode: expected.groupingMode,
      nameMode: expected.nameMode,
      advanced: { concurrency: expected.concurrency, appendQualityStars: expected.appendQualityStars },
    });
  });

  it('does not crash on damaged storage JSON input', () => {
    const result = migrateLegacyProcessOptions('not-json', '书源-整理结果');
    expect(result.options.dedupeMode).toBe('keep-all');
    expect(result.warnings.join('\n')).toContain('无法识别');
  });

  it('migrates the old outDir as a safe result name', () => {
    const result = migrateLegacyProcessOptions({ outDir: '旧 结果 (一)' }, '默认结果');
    expect(result.options.resultName).toBe('旧-结果-一');
    expect(result.warnings.join('\n')).toContain('已迁移旧的结果名称');
  });

  it('keeps a valid new schema document unchanged', () => {
    const stored = { schemaVersion: 1 as const, outputScope: 'recommended' as const, dedupeMode: 'keep-all' as const, nameMode: 'standard' as const, groupingMode: 'preserve' as const, resultName: '已保存结果', advanced: { validationMode: 'revalidate' as const, concurrency: 'auto' as const, appendQualityStars: false } };
    expect(migrateLegacyProcessOptions(stored, '忽略')).toEqual({ options: stored, warnings: [] });
  });

  it('always disables old URL rewrite and ignores legacy strict=false', () => {
    const result = migrateLegacyProcessOptions({ writeNormalizedUrl: true, strict: false }, '书源-整理结果');
    expect(result.options).toMatchObject({ schemaVersion: 1, resultName: '书源-整理结果' });
    expect(result.warnings.join('\n')).toContain('地址直接写回已停用');
    expect(result.warnings.join('\n')).toContain('完整性检查');
  });
});
