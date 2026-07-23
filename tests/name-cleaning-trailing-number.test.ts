import { describe, expect, it } from 'vitest';
import { cleanSourceName } from '../src/core/name-cleaning/index.js';

const modes = ['cautious', 'standard', 'pure'] as const;
const ruleId = 'name.remove-trailing-hash-number';

describe('trailing hash number name cleaning', () => {
  it.each([
    ['ASCII', '书源#123', '书源'],
    ['ASCII spaces', '书源 # 123', '书源'],
    ['fullwidth', '书源＃１２３', '书源'],
    ['mixed width', '书源#１２３', '书源'],
    ['chain', '书源#123#456', '书源'],
    ['brand suffix', 'ABC小说#12', 'ABC小说'],
  ])('%s removes the complete suffix in every mode', (_label, input, expected) => {
    for (const mode of modes) {
      const result = cleanSourceName(input, { mode, sourceIndex: 7 });
      expect(result.selectedName, `${mode}: ${input}`).toBe(expected);
      expect(result.events.map(event => event.ruleId)).toContain(ruleId);
    }
  });

  it('records the original fullwidth suffix and its Unicode code points', () => {
    const result = cleanSourceName('书源＃１２３', { mode: 'standard', sourceIndex: 3 });
    const event = result.events.find(item => item.ruleId === ruleId);
    expect(event).toMatchObject({
      matchedText: '＃１２３',
      before: '书源＃１２３',
      after: '书源',
      reason: '移除了名称末尾的编号标记“＃１２３”',
      confidence: 0.99,
      reversible: true,
    });
    expect(event?.codePoints?.map(point => point.codePoint)).toEqual(['U+FF03', 'U+FF11', 'U+FF12', 'U+FF13']);
  });

  it.each(['C#小说', 'C#编程', 'C#123小说', '书源#abc', '书源#12A', '书源#123备用', '书源#123-备用', '#123书源', '书#源123', '书源123', '书源-123', '书源_123', '书源No.123'])('does not treat %s as a trailing numeric marker', input => {
    for (const mode of modes) {
      const result = cleanSourceName(input, { mode });
      expect(result.events.map(event => event.ruleId), `${mode}: ${input}`).not.toContain(ruleId);
    }
  });

  it('keeps events but falls back when removing the marker would be empty', () => {
    const result = cleanSourceName('＃１２３', { mode: 'standard' });
    expect(result.selectedName).toBe('＃１２３');
    expect(result.warnings).toContain('EMPTY_RESULT');
    expect(result.needsReview).toBe(true);
    expect(result.events.map(event => event.ruleId)).toContain(ruleId);
  });

  it('is idempotent without a second trailing-number event', () => {
    const first = cleanSourceName('书源#123', { mode: 'standard' });
    const second = cleanSourceName(first.selectedName, { mode: 'standard' });
    expect(second.selectedName).toBe(first.selectedName);
    expect(second.events.map(event => event.ruleId)).not.toContain(ruleId);
  });
});
