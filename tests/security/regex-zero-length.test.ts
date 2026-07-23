import { describe, expect, it } from 'vitest';
import { REGEX_LIMITS, regexExtract } from '../../src/core/rule-engine/selector-regex.js';

describe('regex extraction zero-length safety', () => {
  it.each(['^', '$', '(?:)', 'a*'])('terminates zero-length global pattern %s', pattern => {
    const result = regexExtract('aa', [pattern]);
    expect(result.length).toBeLessThanOrEqual(REGEX_LIMITS.maxMatches);
  });

  it('advances Unicode code points for zero-length matches', () => {
    expect(regexExtract('😀a', ['(?:)']).length).toBe(3);
  });

  it('returns a structured error when match limit is exceeded', () => {
    expect(() => regexExtract('a'.repeat(REGEX_LIMITS.maxMatches + 1), ['a']))
      .toThrow(expect.objectContaining({ code: 'REGEX_MATCH_LIMIT_EXCEEDED' }));
  });

  it('rejects a catastrophic nested quantifier before it can block the main thread', () => {
    expect(() => regexExtract(`${'a'.repeat(50_000)}!`, ['(a+)+$']))
      .toThrow(expect.objectContaining({ code: 'REGEX_TIMEOUT' }));
  });
});
