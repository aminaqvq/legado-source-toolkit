import { describe, expect, it } from 'vitest';
import { regexExtract, runRegexInWorker } from '../../src/core/rule-engine/selector-regex.js';

describe('regex worker hard timeout', () => {
  it('terminates catastrophic regex work and remains usable for the next task', async () => {
    await expect(runRegexInWorker('(a+)+$', `${'a'.repeat(80_000)}!`, 50))
      .rejects.toMatchObject({ code: 'REGEX_TIMEOUT' });

    await expect(runRegexInWorker('a+', 'aaa', 500)).resolves.toEqual(['aaa']);
  }, 5_000);

  it('protects the synchronous selector entry point with the same hard timeout', () => {
    const startedAt = Date.now();

    expect(() => regexExtract(`${'a'.repeat(42)}!`, ['^(a|aa)+$']))
      .toThrow(expect.objectContaining({ code: 'REGEX_TIMEOUT' }));
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  }, 5_000);
});
