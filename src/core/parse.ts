import type { BookSource } from '../types/book-source.js';
import type { SourceAnalysis } from '../types/analysis.js';
import { BookSourceArraySchema, BookSourceSchema } from './schema.js';
import { readJsonFile } from '../utils/fs.js';
import { warn, info } from '../utils/logger.js';
import { isRemoteUrl, fetchWithMeta, extractBookSources, FetchRemoteError, type FetchWithMetaOptions } from './fetch-remote.js';

/**
 * Read book sources from a JSON file and validate structure.
 * Returns parsed sources + initial analyses.
 */
export function readBookSources(filePath: string): {
  sources: BookSource[];
  analyses: SourceAnalysis[];
} {
  const raw = readJsonFile<unknown>(filePath);

  if (!Array.isArray(raw)) {
    throw new Error(
      `Input file "${filePath}" must contain a JSON array. ` +
      `Found type: ${typeof raw}`,
    );
  }

  return validateAndCreateAnalyses(raw, filePath);
}

/**
 * Read book sources from a remote URL and validate structure.
 * Handles:
 * - JSON array of book sources
 * - Single book source object
 * - Wrapped in {data: [...], sources: [...], bookSources: [...]}
 */
export async function readBookSourcesFromUrl(url: string, timeout?: number, options?: FetchWithMetaOptions): Promise<{
  sources: BookSource[];
  analyses: SourceAnalysis[];
  fetchMeta?: import('./fetch-remote.js').FetchMeta;
}> {
  info(`Fetching remote book sources from: ${url}`);
  const meta = await fetchWithMeta(url, timeout, options);

  if (meta.error) {
    if (meta.errorCode) {
      throw new FetchRemoteError(meta.error, meta.errorCode, meta.errorDetails);
    }
    throw new Error(meta.error);
  }

  if (!meta.jsonOk || meta.data === undefined) {
    throw new Error(`Remote URL "${url}" returned non-JSON response: ${meta.error}`);
  }

  const extracted = extractBookSources(meta.data);
  if (extracted.length === 0) {
    throw new Error(`Remote URL "${url}" returned JSON but no book source data found`);
  }

  const result = validateAndCreateAnalyses(extracted, url);
  return { ...result, fetchMeta: meta };
}

/**
 * Read book sources from mixed inputs: local files + remote URLs.
 */
export async function readBookSourcesFromMixed(paths: string[]): Promise<{
  sources: BookSource[];
  analyses: SourceAnalysis[];
}> {
  const allSources: BookSource[] = [];
  const allAnalyses: SourceAnalysis[] = [];
  let baseIndex = 0;

  for (const p of paths) {
    let result: { sources: BookSource[]; analyses: SourceAnalysis[] };
    if (isRemoteUrl(p)) {
      result = await readBookSourcesFromUrl(p);
    } else {
      result = readBookSources(p);
    }
    for (const a of result.analyses) {
      a.index = baseIndex++;
    }
    allSources.push(...result.sources);
    allAnalyses.push(...result.analyses);
  }

  return { sources: allSources, analyses: allAnalyses };
}

/**
 * Shared validation: validates raw array against BookSource schema.
 */
function validateAndCreateAnalyses(
  raw: unknown[],
  sourceLabel: string,
): { sources: BookSource[]; analyses: SourceAnalysis[] } {
  const result = BookSourceArraySchema.safeParse(raw);
  let invalidCount = 0;

  if (!result.success) {
    warn(`Schema validation found ${result.error.issues.length} issue(s) in "${sourceLabel}". Invalid sources will be skipped.`);
  }

  const sources: BookSource[] = [];
  const analyses: SourceAnalysis[] = [];

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];

    let source: BookSource | null = null;
    if (result.success) {
      source = result.data[i] as BookSource;
    } else {
      const single = BookSourceSchema.safeParse(item);
      if (single.success) {
        source = single.data as BookSource;
      } else {
        invalidCount++;
        continue;
      }
    }

    if (!source) continue;
    sources.push(source);
    analyses.push(createInitialAnalysis(source, i));
  }

  if (invalidCount > 0) {
    warn(`Skipped ${invalidCount} source(s) from "${sourceLabel}" that did not pass schema validation.`);
  }

  return { sources, analyses };
}

/**
 * Create the initial SourceAnalysis skeleton for one source.
 */
function createInitialAnalysis(source: BookSource, index: number): SourceAnalysis {
  return {
    index,
    originalName: source.bookSourceName ?? '',
    baseCleanName: source.bookSourceName ?? '',
    dedupeKeyName: source.bookSourceName ?? '',
    displayName: source.bookSourceName ?? '',
    cleanedName: '',
    cleanNameSteps: [],
    transformations: [],
    originalGroup: source.bookSourceGroup ?? '',
    finalGroup: source.bookSourceGroup ?? '',
    groupChangeReason: '',
    inferredGroup: '其他',
    originalType: source.bookSourceType ?? -1,
    originalUrl: source.bookSourceUrl ?? '',
    normalizedUrl: null,
    normalizedHost: null,
    urlStatus: 'INVALID_URL',
    urlWarnings: [],
    validationStatus: 'STRUCTURE_OK',
    validationReason: [],
    connectivityStatus: 'NOT_CHECKED',
    connectivityDetail: '',
    measuredRespondTime: null,
    searchStatus: 'NOT_CHECKED',
    searchDetail: '',
    headerStatus: 'none',
    loginRelated: false,
    loginStatus: 'none',
    availability: 'unknown',
    duplicateKey: '',
    duplicateGroupId: null,
    preFilterKept: true,
    kept: true,
    removedReason: null,
    score: 0,
    scoreBreakdown: {},
    classificationConfidence: 'low',
    classificationTags: [],
    classificationSignals: {
      fromType: null,
      fromName: [],
      fromGroup: null,
      fromRules: [],
      finalCategory: '其他',
      confidence: 'low',
      conflictTags: [],
    },
    warnings: [],
    risks: [],
    batchFailureReasons: [],
    batchWarnings: [],
    batchSuggestions: [],
    processedAt: new Date().toISOString(),
    js: { hasJs: false, locations: [], features: [], requirements: { core: false, network: false, auth: false, optional: false }, highestRequirement: 'none', skippedBySafeMode: false, scanTruncated: false, scanWarnings: [] },
  };
}
