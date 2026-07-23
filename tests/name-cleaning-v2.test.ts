import { describe, expect, it } from 'vitest';
import { cleanSourceName } from '../src/core/name-cleaning/index.js';

const cases = [
  ['普通中文', '笔趣阁', 'standard', '笔趣阁'],
  ['全角字母数字', 'ＡＢＣ１２３小说', 'standard', 'ABC123小说'],
  ['带圈与封闭字符', '◎①笔趣阁㊣', 'standard', '笔趣阁'],
  ['Dingbats 数字', '❶笔趣阁❷', 'standard', '笔趣阁'],
  ['零宽与控制字符', '\uFEFF笔\u200B趣\u0007阁', 'standard', '笔趣阁'],
  ['URL 混合名称', '笔趣阁 https://example.com/path?q=1', 'standard', '笔趣阁'],
  ['已知维护者前缀', '优·69书吧', 'standard', '69书吧'],
  ['标准模式括号备注', '笔趣阁（备用）', 'standard', '笔趣阁'],
  ['纯净模式标点', 'ABC-小说', 'pure', 'ABC小说'],
  ['纯净模式书名号', '笔趣阁《说明》', 'pure', '笔趣阁'],
  ['纯净模式括号', 'ABC小说[线路2]', 'pure', 'ABC小说'],
] as const;

describe('cleanSourceName', () => {
  it.each(cases)('%s: %s → %s', (_label, input, mode, expected) => {
    const result = cleanSourceName(input, { mode, sourceIndex: 4 });
    expect(result.baseCleanName).toBe(expected);
    expect(result.selectedName).toBe(expected);
    expect(result.originalName).toBe(input);
  });

  it('records stable, explainable Unicode events before normalization', () => {
    const result = cleanSourceName('①Ａ\u200B笔趣阁', { mode: 'standard', sourceIndex: 2 });
    expect(result.events.map((event) => event.ruleId)).toEqual([
      'name.remove-enclosed-symbols',
      'name.remove-invisible-characters',
      'name.nfkc-normalize',
    ]);
    expect(result.events[0]).toMatchObject({
      matchedText: '①',
      before: '①Ａ\u200B笔趣阁',
      after: 'Ａ\u200B笔趣阁',
      reversible: true,
    });
    expect(result.events[0].codePoints?.[0]).toMatchObject({ codePoint: 'U+2460' });
  });

  it('keeps an unknown short prefix in cautious mode and requests review', () => {
    const result = cleanSourceName('未知·笔趣阁', { mode: 'cautious' });
    expect(result.selectedName).toBe('未知·笔趣阁');
    expect(result.warnings).toContain('UNKNOWN_PREFIX');
    expect(result.needsReview).toBe(true);
  });

  it.each([
    ['https://www.69shu.com', '69shu'],
    ['https://example.com（备用）', 'example'],
  ])('turns URL-only names into reviewable host candidates without losing the original', (input, expected) => {
    const result = cleanSourceName(input, { mode: 'standard' });
    expect(result.originalName).toBe(input);
    expect(result.baseCleanName).toBe(expected);
    expect(result.warnings).toContain('URL_ONLY_NAME');
    expect(result.needsReview).toBe(true);
  });

  it('falls back to the original name instead of applying an empty result', () => {
    const result = cleanSourceName('①◎', { mode: 'pure' });
    expect(result.baseCleanName).toBe('①◎');
    expect(result.warnings).toContain('EMPTY_RESULT');
    expect(result.needsReview).toBe(true);
  });

  it('is deterministic and exposes all three candidates', () => {
    const a = cleanSourceName('优·笔趣阁（备用）', { mode: 'standard', sourceIndex: 1 });
    const b = cleanSourceName('优·笔趣阁（备用）', { mode: 'standard', sourceIndex: 1 });
    expect(a).toEqual(b);
    expect(a.candidates.map((candidate) => candidate.mode)).toEqual(['original', 'cautious', 'standard', 'pure']);
  });
});
