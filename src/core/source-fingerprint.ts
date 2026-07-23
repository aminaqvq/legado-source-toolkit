import { createHash } from 'node:crypto';
import type { BookSource } from '../types/book-source.js';

/** Stable identity for replaying a human decision against the same source. */
export function sourceFingerprint(source: BookSource): string {
  return createHash('sha256').update(stableJson({
    name: source.bookSourceName ?? '',
    url: source.bookSourceUrl ?? '',
    type: source.bookSourceType ?? null,
    searchUrl: source.searchUrl ?? '',
    ruleSearch: source.ruleSearch ?? null,
    ruleBookInfo: source.ruleBookInfo ?? null,
    ruleToc: source.ruleToc ?? null,
    ruleContent: source.ruleContent ?? null,
  })).digest('hex').slice(0, 16);
}

export function groupFingerprint(memberFingerprints: string[]): string {
  return createHash('sha256').update([...memberFingerprints].sort().join('\n')).digest('hex').slice(0, 16);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
