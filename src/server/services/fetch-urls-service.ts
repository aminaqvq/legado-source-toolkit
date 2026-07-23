/**
 * fetch-urls-service.ts — Orchestrates multi-URL fetch, parse, extract, and fusion.
 *
 * Each URL is fetched independently via fetchWithMeta. Failures are isolated:
 * one URL failing does not block others. Successfully fetched sources are
 * merged via mergeBookSources for dedup + conflict reporting.
 *
 * Memory design:
 * - Each item carries only metadata (no response body, no full source array).
 * - Successfully fetched source data is collected into one shared array, then
 *   merged in a single pass via mergeBookSources.
 * - The final mergedSources array is the only complete copy kept in memory.
 */

import { fetchWithMeta, extractBookSources } from '../../core/fetch-remote.js';
import type { SecureHttpTransport } from '../../core/secure-http-client.js';
import { mergeBookSources } from '../../core/fusion.js';
import type { BookSource } from '../../types/book-source.js';
import type { FusionConflict, FusionStats } from '../../core/fusion.js';

// ── Configuration ──

const DEFAULT_TIMEOUT = 15000;
const DEFAULT_CONCURRENCY = 2;
const MAX_URLS = 20;
const MAX_CONCURRENCY = 4;
const MIN_TIMEOUT = 5000;
const MAX_TIMEOUT = 60000;

// ── Types ──

/** Result for a single URL in a batch fetch request. */
export interface FetchUrlItemResult {
  requestedUrl: string;
  attempted: boolean;
  success: boolean;
  redirected: boolean;
  redirectCount: number;
  resolvedUrl?: string;
  status?: number;
  contentType?: string | null;
  jsonOk: boolean;
  sourceCount: number;
  errorCode?: string;
  error?: string;
  errorDetails?: Record<string, unknown>;
}

/** Summary statistics for a batch fetch operation. */
export interface FetchUrlsSummary {
  inputCount: number;
  uniqueCount: number;
  attempted: number;
  succeeded: number;
  failed: number;
  rawSourceCount: number;
  mergedSourceCount: number;
  duplicateCount: number;
  conflictCount: number;
}

/** Artifact reference for an input file persisted to uploads. */
export interface InputArtifact {
  uploadId: string;
  path: string;
  name: string;
  size: number;
  sourceCount: number;
}

/** Complete response from the fetch-urls service. */
export interface FetchUrlsResponse {
  items: FetchUrlItemResult[];
  summary: FetchUrlsSummary;
  conflicts: FusionConflict[];
  partialSuccess?: boolean;
  /** Reference to the persisted merged input file (absent if all URLs failed). */
  inputArtifact?: InputArtifact;
}

/** Options for batchFetchUrlItems. */
export interface BatchFetchOptions {
  timeoutMs?: number;
  concurrency?: number;
  /** Deterministic transport seam for offline tests; production uses secureFetch. */
  transport?: SecureHttpTransport;
}

// ── Input validation ──

export interface ValidationResult {
  valid: boolean;
  inputCount: number;
  dedupedUrls: string[];
  error?: string;
}

/**
 * Validate and deduplicate raw URL inputs.
 * - Must be an array of strings
 * - Max MAX_URLS
 * - Only http/https URLs (strict — uses new URL() + protocol check)
 * - Exact dedup, preserve order
 * - Returns inputCount = count before dedup (after trim)
 */
export function validateUrls(raw: unknown): ValidationResult {
  if (!Array.isArray(raw)) {
    return { valid: false, inputCount: 0, dedupedUrls: [], error: 'urls 必须是一个数组' };
  }
  if (raw.length === 0) {
    return { valid: false, inputCount: 0, dedupedUrls: [], error: 'urls 不能为空' };
  }
  if (raw.length > MAX_URLS) {
    return { valid: false, inputCount: 0, dedupedUrls: [], error: `最多支持 ${MAX_URLS} 个 URL，当前 ${raw.length} 个` };
  }

  const seen = new Set<string>();
  const dedupedUrls: string[] = [];
  let inputCount = 0;

  for (const item of raw) {
    if (typeof item !== 'string') {
      return { valid: false, inputCount: 0, dedupedUrls: [], error: 'urls 中每一项必须是字符串' };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    inputCount++;

    // Use new URL() for strict protocol validation
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { valid: false, inputCount: 0, dedupedUrls: [], error: `仅支持 http/https 协议: ${trimmed}` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, inputCount: 0, dedupedUrls: [], error: `仅支持 http/https 协议: ${trimmed}` };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      dedupedUrls.push(trimmed);
    }
  }

  if (dedupedUrls.length === 0) {
    return { valid: false, inputCount: 0, dedupedUrls: [], error: '不存在有效的 URL' };
  }

  return { valid: true, inputCount, dedupedUrls };
}

/**
 * Validate concurrency value.
 */
export function validateConcurrency(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return DEFAULT_CONCURRENCY;
  return Math.min(n, MAX_CONCURRENCY);
}

/**
 * Validate timeout value.
 */
export function validateTimeout(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULT_TIMEOUT;
  if (n < MIN_TIMEOUT) return MIN_TIMEOUT;
  if (n > MAX_TIMEOUT) return MAX_TIMEOUT;
  return n;
}

// ── Core orchestration ──

/**
 * Fetch each URL independently, isolating failures.
 * Returns items sorted to match the input (deduped) URL order.
 *
 * Memory: items carry metadata only. Successful source data is accumulated
 * into one shared array for downstream merging.
 */
export async function batchFetchUrlItems(
  urls: string[],
  options?: BatchFetchOptions,
): Promise<{
  items: FetchUrlItemResult[];
  /** Raw source objects from all successful URLs (accumulated for merging). */
  rawSources: Array<{ sources: unknown[]; sourceUrl: string }>;
}> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT;
  const rawConcurrency = options?.concurrency ?? DEFAULT_CONCURRENCY;
  const concurrency = Math.max(1, Math.min(rawConcurrency, MAX_CONCURRENCY));

  // Use p-limit for controlled parallelism
  const { default: pLimit } = await import('p-limit');
  const limit = pLimit(concurrency);

  const items = new Array<FetchUrlItemResult>(urls.length);
  // Use index-based array so fusion order matches input order regardless of request completion order
  const rawSourcesByIndex = new Array<{ sources: unknown[]; sourceUrl: string } | undefined>(urls.length);

  // Build a basic item skeleton
  function makeItem(requestedUrl: string): FetchUrlItemResult {
    return {
      requestedUrl,
      attempted: true,
      success: false,
      redirected: false,
      redirectCount: 0,
      jsonOk: false,
      sourceCount: 0,
    };
  }

  const tasks = urls.map((url, index) =>
    limit(async () => {
      const item = makeItem(url);

      try {
        const meta = await fetchWithMeta(url, timeoutMs, { transport: options?.transport });

        item.redirected = meta.redirected;
        item.redirectCount = meta.redirectCount;
        item.resolvedUrl = meta.resolvedUrl;
        item.status = meta.status;
        item.contentType = meta.contentType;
        item.jsonOk = meta.jsonOk;
        item.errorCode = meta.errorCode;
        item.error = meta.error ?? undefined;
        item.errorDetails = meta.errorDetails;

        if (meta.jsonOk && meta.data !== undefined) {
          const extracted = extractBookSources(meta.data);
          item.sourceCount = extracted.length;

          if (extracted.length > 0) {
            item.success = true;
            // Collect sources at the correct index so fusion order matches input order
            rawSourcesByIndex[index] = { sourceUrl: url, sources: extracted };
          } else {
            item.error = item.error || '未找到有效书源数据';
          }
        } else if (!meta.error) {
          item.error = item.error || '响应不是有效的 JSON';
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        item.error = msg;
        // Do NOT store errorCode/errorDetails from non-FetchMeta errors at item level
        // to keep items consistent — the error message alone suffices.
      }

      items[index] = item;
    }),
  );

  await Promise.all(tasks);

  // Filter out undefined entries to build rawSources in input order
  const rawSources = rawSourcesByIndex.filter(
    (rs): rs is { sources: unknown[]; sourceUrl: string } => rs !== undefined,
  );

  return { items, rawSources };
}

/**
 * Merge source arrays from successful URLs.
 * Reuses mergeBookSources from fusion.ts.
 */
export async function mergeFromItems(
  rawSources: Array<{ sources: unknown[]; sourceUrl: string }>,
): Promise<{
  mergedSources: BookSource[];
  conflicts: FusionConflict[];
  stats: FusionStats;
}> {
  if (rawSources.length === 0) {
    return {
      mergedSources: [],
      conflicts: [],
      stats: {
        inputUrlCount: 0,
        requestSuccessCount: 0,
        requestFailCount: 0,
        rawSourceCount: 0,
        validSourceCount: 0,
        invalidSourceCount: 0,
        dedupRemovedCount: 0,
        conflictCount: 0,
        finalMergedCount: 0,
      },
    };
  }

  const result = mergeBookSources(rawSources);
  return {
    mergedSources: result.mergedSources,
    conflicts: result.conflicts,
    stats: result.stats,
  };
}

/**
 * Compose the final API response from items and fusion result.
 */
export function composeFetchUrlsResponse(
  urls: string[],
  items: FetchUrlItemResult[],
  fusionResult: {
    mergedSources: BookSource[];
    conflicts: FusionConflict[];
    stats: FusionStats;
  },
  inputArtifact?: InputArtifact,
): FetchUrlsResponse {
  const attempted = items.filter((i) => i.attempted).length;
  const succeeded = items.filter((i) => i.success).length;
  const failed = items.filter((i) => i.attempted && !i.success).length;
  const partialSuccess = succeeded > 0 && failed > 0;

  const summary: FetchUrlsSummary = {
    inputCount: urls.length,
    uniqueCount: items.length,
    attempted,
    succeeded,
    failed,
    rawSourceCount: fusionResult.stats.rawSourceCount,
    mergedSourceCount: fusionResult.stats.finalMergedCount,
    duplicateCount: fusionResult.stats.dedupRemovedCount,
    conflictCount: fusionResult.stats.conflictCount,
  };

  return {
    items,
    summary,
    conflicts: fusionResult.conflicts,
    ...(partialSuccess ? { partialSuccess: true } : {}),
    ...(inputArtifact ? { inputArtifact } : {}),
  };
}
