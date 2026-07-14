/**
 * fusion.ts — Book source fusion/merge module
 *
 * Takes book sources from multiple remote URLs, validates each,
 * deduplicates by bookSourceUrl, reports conflicts, and produces
 * a merged result with full statistics.
 */

import type { BookSource } from '../types/book-source.js';
import { BookSourceSchema } from './schema.js';


// ── Types ──

/** Single source validation result */
export interface SourceValidation {
  /** Original source index in the input array */
  sourceIndex: number;
  /** The source URL it came from */
  sourceUrl: string;
  /** Whether it passed BookSourceSchema validation */
  valid: boolean;
  /** Zod validation error messages */
  errors: string[];
  /** The validated source (undefined if invalid) */
  source?: BookSource;
}

/** A conflict between two sources with the same dedup key */
export interface FusionConflict {
  /** The dedup key that caused conflict */
  dedupKey: string;
  /** Name of the kept source */
  keptName: string;
  /** Name of the conflicting (removed) source */
  removedName: string;
  /** Source URL of the kept source */
  keptUrl: string;
  /** Source URL of the removed source */
  removedUrl: string;
  /** Fields that differ between the two */
  fieldDiffs: string[];
  /** Resolution strategy applied */
  resolution: 'keep_first' | 'keep_higher_score' | 'merge';
}

/** Complete fusion result */
export interface FusionResult {
  /** All validated sources after dedup */
  mergedSources: BookSource[];
  /** Validation results for each input source */
  sourceValidations: SourceValidation[];
  /** Conflicts that were resolved */
  conflicts: FusionConflict[];
  /** Statistics */
  stats: FusionStats;
}

export interface FusionStats {
  inputUrlCount: number;
  requestSuccessCount: number;
  requestFailCount: number;
  rawSourceCount: number;
  validSourceCount: number;
  invalidSourceCount: number;
  dedupRemovedCount: number;
  conflictCount: number;
  finalMergedCount: number;
}

// ── Constants ──

/** Fields to compare when detecting conflicts between two sources */
const COMPARE_FIELDS: Array<{ key: keyof BookSource; label: string }> = [
  { key: 'bookSourceName', label: 'bookSourceName' },
  { key: 'bookSourceGroup', label: 'bookSourceGroup' },
  { key: 'bookSourceType', label: 'bookSourceType' },
  { key: 'searchUrl', label: 'searchUrl' },
  { key: 'exploreUrl', label: 'exploreUrl' },
  { key: 'loginUrl', label: 'loginUrl' },
];

// ── Core functions ──

/**
 * Validate a single source against the BookSource schema.
 */
export function validateSingleSource(
  item: unknown,
  sourceUrl: string,
  sourceIndex: number,
): SourceValidation {
  const result = BookSourceSchema.safeParse(item);
  if (result.success) {
    return {
      sourceIndex,
      sourceUrl,
      valid: true,
      errors: [],
      source: result.data as BookSource,
    };
  }
  return {
    sourceIndex,
    sourceUrl,
    valid: false,
    errors: result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    ),
  };
}

/**
 * Validate an array of raw sources from multiple URLs.
 * Returns individual validation results.
 */
export function validateSources(
  rawSources: unknown[],
  sourceUrl: string,
  startIndex: number = 0,
): SourceValidation[] {
  return rawSources.map((item, i) =>
    validateSingleSource(item, sourceUrl, startIndex + i),
  );
}

/**
 * Generate a dedup key for a book source.
 * Primary: bookSourceUrl (lowercase, trimmed)
 * Fallback: bookSourceName + bookSourceType
 */
export function getDedupKey(source: BookSource): string {
  if (source.bookSourceUrl && source.bookSourceUrl.trim()) {
    try {
      const u = new URL(source.bookSourceUrl.trim());
      // Only lowercase scheme and hostname; preserve path, query, hash
      u.protocol = u.protocol.toLowerCase();
      u.hostname = u.hostname.toLowerCase();
      // Normalize default ports
      if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
        u.port = '';
      }
      // Normalize trailing slash: https://a.com → https://a.com
      let key = u.toString();
      if (key.endsWith('/') && (u.pathname === '/' || u.pathname === '')) {
        key = key.replace(/\/$/, '');
      }
      return key;
    } catch {
      // Invalid URL — fall back to raw string lowercased
      return source.bookSourceUrl.trim().toLowerCase();
    }
  }
  const name = (source.bookSourceName ?? 'unnamed').trim().toLowerCase();
  const type = source.bookSourceType ?? -1;
  return `name:${name}:type:${type}`;
}

/**
 * Compare two book sources and return field differences.
 * Returns field names that differ.
 */
export function compareSources(a: BookSource, b: BookSource): string[] {
  const diffs: string[] = [];
  for (const { key, label } of COMPARE_FIELDS) {
    const va = JSON.stringify(a[key]);
    const vb = JSON.stringify(b[key]);
    if (va !== vb) {
      diffs.push(label);
    }
  }
  // Compare rule fields
  const ruleFields: Array<keyof BookSource> = [
    'ruleSearch', 'ruleBookInfo', 'ruleToc', 'ruleContent',
  ];
  for (const key of ruleFields) {
    const va = JSON.stringify(a[key] ?? {});
    const vb = JSON.stringify(b[key] ?? {});
    if (va !== vb) {
      diffs.push(String(key));
    }
  }
  return diffs;
}

/**
 * Merge book sources from multiple raw source arrays with dedup and conflict reporting.
 *
 * Strategy:
 * - Each raw item is validated against BookSourceSchema
 * - Valid sources are grouped by dedupKey (bookSourceUrl primary)
 * - First occurrence wins on conflict (keep_first)
 * - Conflicts are reported with field-level diffs
 * - Invalid sources are excluded from the merged result
 */
export function mergeBookSources(
  /** Array of { sources: unknown[], sourceUrl: string } for each URL */
  urlResults: Array<{ sources: unknown[]; sourceUrl: string }>,
): FusionResult {
  const sourceValidations: SourceValidation[] = [];
  const dedupMap = new Map<string, { source: BookSource; sourceUrl: string; index: number }>();
  const conflicts: FusionConflict[] = [];
  let rawSourceCount = 0;

  // ── Process each URL's sources ──
  for (const { sources, sourceUrl } of urlResults) {
    for (let i = 0; i < sources.length; i++) {
      rawSourceCount++;
      const validation = validateSingleSource(sources[i], sourceUrl, i);
      sourceValidations.push(validation);

      if (!validation.valid || !validation.source) continue;

      const source = validation.source;
      const key = getDedupKey(source);

      if (dedupMap.has(key)) {
        const existing = dedupMap.get(key)!;
        const diffs = compareSources(existing.source, source);

        conflicts.push({
          dedupKey: key,
          keptName: existing.source.bookSourceName ?? '(unnamed)',
          removedName: source.bookSourceName ?? '(unnamed)',
          keptUrl: existing.sourceUrl,
          removedUrl: sourceUrl,
          fieldDiffs: diffs,
          resolution: 'keep_first',
        });
      } else {
        dedupMap.set(key, { source, sourceUrl, index: i });
      }
    }
  }

  // ── Compile statistics ──
  const validSourceCount = sourceValidations.filter((v) => v.valid).length;
  const invalidSourceCount = sourceValidations.filter((v) => !v.valid).length;
  const dedupRemovedCount = conflicts.length;
  const finalMergedCount = dedupMap.size;

  const stats: FusionStats = {
    inputUrlCount: urlResults.length,
    requestSuccessCount: urlResults.length,
    requestFailCount: 0,
    rawSourceCount,
    validSourceCount,
    invalidSourceCount,
    dedupRemovedCount,
    conflictCount: conflicts.length,
    finalMergedCount,
  };

  return {
    mergedSources: Array.from(dedupMap.values()).map((e) => e.source),
    sourceValidations,
    conflicts,
    stats,
  };
}

/**
 * Format fusion stats into a printable string.
 */
export function formatFusionStats(stats: FusionStats): string {
  const lines = [
    `📊 融合校验统计`,
    `────────────────`,
    `输入 URL 数:     ${stats.inputUrlCount}`,
    `请求成功数:      ${stats.requestSuccessCount}`,
    `请求失败数:      ${stats.requestFailCount}`,
    `原始书源数:      ${stats.rawSourceCount}`,
    `校验通过数:      ${stats.validSourceCount}`,
    `校验失败数:      ${stats.invalidSourceCount}`,
    `去重数:          ${stats.dedupRemovedCount}`,
    `冲突数:          ${stats.conflictCount}`,
    `最终融合数:      ${stats.finalMergedCount}`,
  ];
  return lines.join('\n');
}
