import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanSourceName } from '../src/core/name-cleaning/index.js';

type Mode = 'cautious' | 'standard' | 'pure';
type Sample = {
  id: string;
  category: string;
  input: string;
  expected: Record<Mode, string>;
  expectedRuleIds: string[] | Record<Mode, string[]>;
  warnings: string[];
  needsReview: boolean | Record<Mode, boolean>;
  note: string;
  sourceType: string;
};

const samples = JSON.parse(readFileSync(resolve('tests/fixtures/name-cleaning-regression.json'), 'utf8')) as Sample[];
const modes: Mode[] = ['cautious', 'standard', 'pure'];
const trailingRule = 'name.remove-trailing-hash-number';

describe('name cleaning regression corpus', () => {
  it('has stable, unique, machine-readable samples across required categories', () => {
    expect(samples.length).toBeGreaterThanOrEqual(17);
    expect(new Set(samples.map(sample => sample.id)).size).toBe(samples.length);
    for (const sample of samples) {
      expect(sample.id).toMatch(/^[a-z0-9-]+$/);
      expect(sample.category).not.toBe('');
      expect(sample.note).not.toBe('');
      expect(sample.sourceType).toBe('synthetic');
    }
  });

  it.each(samples)('$id preserves expected values, rules, warnings, and idempotency', sample => {
    for (const mode of modes) {
      const result = cleanSourceName(sample.input, { mode, sourceIndex: 11 });
      const expectedRuleIds = Array.isArray(sample.expectedRuleIds) ? sample.expectedRuleIds : sample.expectedRuleIds[mode];
      expect(result.selectedName, `${sample.id}/${mode}`).toBe(sample.expected[mode]);
      expect(result.events.map(event => event.ruleId), `${sample.id}/${mode}`).toEqual(expect.arrayContaining(expectedRuleIds));
      const expectedNeedsReview = typeof sample.needsReview === 'boolean' ? sample.needsReview : sample.needsReview[mode];
      expect(result.warnings, `${sample.id}/${mode}`).toEqual(expect.arrayContaining(sample.warnings));
      expect(result.needsReview, `${sample.id}/${mode}`).toBe(expectedNeedsReview);

      const repeat = cleanSourceName(result.selectedName, { mode, sourceIndex: 11 });
      expect(repeat.selectedName, `${sample.id}/${mode} idempotent`).toBe(result.selectedName);
      if (result.selectedName !== sample.input && expectedRuleIds.includes(trailingRule)) expect(repeat.events.map(event => event.ruleId)).not.toContain(trailingRule);
    }
  });

  it.each(samples.filter(sample => sample.category === 'false-positive'))('$id never triggers the trailing-number rule', sample => {
    for (const mode of modes) {
      expect(cleanSourceName(sample.input, { mode }).events.map(event => event.ruleId)).not.toContain(trailingRule);
    }
  });
});
