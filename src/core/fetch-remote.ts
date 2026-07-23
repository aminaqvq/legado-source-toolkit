/**
 * Remote book-source JSON retrieval through the unified secure transport.
 * The transport owns URL policy, DNS-to-socket pinning, redirects and body limits.
 */

import { secureFetch, type SecureHttpTransport } from './secure-http-client.js';
import { resolveMaxRemoteSourceBytes, DEFAULT_BATCH_FETCH_CONCURRENCY, BATCH_FETCH_CONCURRENCY_HARD_CAP } from '../constants/defaults.js';
import pLimit from 'p-limit';

const DEFAULT_TIMEOUT = 15_000;
const maxRemoteSourceBytes = resolveMaxRemoteSourceBytes();
const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
};

export interface FetchMeta {
  requestedUrl: string;
  resolvedUrl: string;
  redirected: boolean;
  redirectCount: number;
  status: number;
  contentType: string | null;
  body: string;
  data: unknown;
  jsonOk: boolean;
  error: string | null;
  errorCode?: string;
  errorDetails?: Record<string, unknown>;
}

export interface BatchFetchResult {
  results: FetchMeta[];
  successCount: number;
  failCount: number;
}

export class FetchRemoteError extends Error {
  readonly errorCode: string;
  readonly errorDetails?: Record<string, unknown>;
  constructor(message: string, errorCode: string, errorDetails?: Record<string, unknown>) {
    super(message);
    this.name = 'FetchRemoteError';
    this.errorCode = errorCode;
    this.errorDetails = errorDetails;
  }
}

export function isRemoteUrl(input: string): boolean {
  return /^https?:\/\//i.test(input.trim());
}

export function parseRemotePaths(input: string): string[] {
  const seen = new Set<string>();
  return input.split(/\r?\n/).map(value => value.trim()).filter(url => url.length > 0 && isRemoteUrl(url) && !seen.has(url) && (seen.add(url), true));
}

export function looksLikeHtml(text: string): boolean {
  const trimmed = text.trim();
  return Boolean(trimmed) && /<!doctype\s+html|<\s*html[\s>]|<\s*head[\s>]|<\s*body[\s>]/i.test(trimmed.slice(0, 1024));
}

export function tryParseJson(text: string): { ok: true; data: unknown } | { ok: false; error: string } {
  if (!text || text.trim().length === 0) return { ok: false, error: 'Empty response body' };
  const attempts = [text, text.replace(/^\uFEFF/, ''), text.trim(), text.replace(/^\uFEFF/, '').trim()];
  let error = '';
  for (const candidate of attempts) {
    try { return { ok: true, data: JSON.parse(candidate) }; }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  return { ok: false, error: `JSON parse failed: ${error}` };
}

export function isBookSourceData(data: unknown): boolean {
  return Array.isArray(data) ? data.length > 0 && data.some(isSingleBookSource) : isSingleBookSource(data);
}

function isSingleBookSource(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const source = item as Record<string, unknown>;
  return Boolean(source.bookSourceName || source.bookSourceUrl || source.ruleSearch || source.searchUrl);
}

export function extractBookSources(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const source = raw as Record<string, unknown>;
  for (const key of ['data', 'sources', 'bookSources', 'book_source', 'items']) {
    if (Array.isArray(source[key]) && source[key].length > 0) return source[key] as unknown[];
  }
  return isSingleBookSource(raw) ? [raw] : [];
}

export interface FetchWithMetaOptions {
  /** A deterministic secure transport seam; production defaults to secureFetch. */
  transport?: SecureHttpTransport;
  /** @deprecated Retained only for source compatibility; production transport never bypasses SSRF policy. */
  allowPrivate?: boolean;
}

function remoteTooLarge(requestedUrl: string, response: { resolvedUrl: string; redirected: boolean; redirectCount: number; status: number; headers: Record<string, string> }, actualBytes: number): FetchMeta {
  return {
    requestedUrl,
    resolvedUrl: response.resolvedUrl,
    redirected: response.redirected,
    redirectCount: response.redirectCount,
    status: response.status,
    contentType: response.headers['content-type'] ?? null,
    body: '',
    data: undefined,
    jsonOk: false,
    error: `Response too large: ${(actualBytes / 1024 / 1024).toFixed(1)} MiB (max ${(maxRemoteSourceBytes / 1024 / 1024).toFixed(0)} MiB)`,
    errorCode: 'REMOTE_SOURCE_TOO_LARGE',
    errorDetails: { actualBytes, maxBytes: maxRemoteSourceBytes, requestedUrl, resolvedUrl: response.resolvedUrl },
  };
}

export async function fetchWithMeta(url: string, timeoutMs: number = DEFAULT_TIMEOUT, options?: FetchWithMetaOptions): Promise<FetchMeta> {
  const requestedUrl = url.trim();
  const baseMeta: FetchMeta = {
    requestedUrl,
    resolvedUrl: requestedUrl,
    redirected: false,
    redirectCount: 0,
    status: 0,
    contentType: null,
    body: '',
    data: undefined,
    jsonOk: false,
    error: null,
  };
  if (!isRemoteUrl(requestedUrl)) return { ...baseMeta, error: `Only http/https URLs are supported: ${requestedUrl}` };

  const transport = options?.transport ?? { fetch: secureFetch } satisfies SecureHttpTransport;
  let response;
  try {
    response = await transport.fetch(requestedUrl, {
      timeout: timeoutMs,
      connectTimeout: timeoutMs,
      idleTimeout: timeoutMs,
      maxBodyBytes: maxRemoteSourceBytes,
      maxRedirects: 5,
      headers: DEFAULT_HEADERS,
    });
  } catch (cause) {
    return {
      ...baseMeta,
      error: cause instanceof Error ? cause.message : String(cause),
      errorCode: 'REMOTE_FETCH_FAILED',
    };
  }
  const responseMeta = {
    ...baseMeta,
    resolvedUrl: response.resolvedUrl,
    redirected: response.redirected,
    redirectCount: response.redirectCount,
    status: response.status,
    contentType: response.headers['content-type'] ?? null,
  };
  if (response.error) {
    const actualBytes = Buffer.byteLength(response.body);
    if (response.errorCode === 'BODY_TOO_LARGE' || /exceeds .* bytes/i.test(response.error)) return remoteTooLarge(requestedUrl, response, actualBytes || maxRemoteSourceBytes + 1);
    return { ...responseMeta, error: response.error, errorCode: response.errorCode };
  }

  const actualBytes = Buffer.byteLength(response.body);
  if (actualBytes > maxRemoteSourceBytes) return remoteTooLarge(requestedUrl, response, actualBytes);
  if (looksLikeHtml(response.body) && response.status >= 400) return { ...responseMeta, body: response.body, error: `HTTP ${response.status} with HTML body (likely error page)` };
  const parsed = tryParseJson(response.body);
  return parsed.ok
    ? { ...responseMeta, body: response.body, data: parsed.data, jsonOk: true, error: null }
    : { ...responseMeta, body: response.body, error: looksLikeHtml(response.body) ? `Response appears to be HTML, not JSON (status ${response.status})` : parsed.error };
}

export async function fetchRemoteJson(
  url: string,
  timeoutMs: number = DEFAULT_TIMEOUT,
  options?: FetchWithMetaOptions,
): Promise<unknown> {
  const meta = await fetchWithMeta(url, timeoutMs, options);
  if (meta.error) throw new FetchRemoteError(meta.error, meta.errorCode ?? 'REMOTE_FETCH_FAILED', meta.errorDetails);
  if (!meta.jsonOk) throw new FetchRemoteError(`Remote fetch returned non-JSON response for ${url}`, 'REMOTE_JSON_INVALID');
  return meta.data;
}

export interface BatchFetchOptions extends FetchWithMetaOptions {
  timeoutMs?: number;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
}

export async function batchFetchRemote(urls: string[], options?: BatchFetchOptions): Promise<BatchFetchResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT;
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? DEFAULT_BATCH_FETCH_CONCURRENCY, BATCH_FETCH_CONCURRENCY_HARD_CAP));
  const results = new Array<FetchMeta>(urls.length);
  let completed = 0;
  const limit = pLimit(concurrency);
  await Promise.all(urls.map((url, index) => limit(async () => {
    results[index] = await fetchWithMeta(url, timeoutMs, { transport: options?.transport });
    completed++;
    options?.onProgress?.(completed, urls.length);
  })));
  const successCount = results.filter(result => result.jsonOk && !result.error).length;
  return { results, successCount, failCount: urls.length - successCount };
}

export interface BatchSourceExtract {
  fetchResults: Array<FetchMeta & { sourceCount: number; validationErrors: string[] }>;
  allSources: unknown[];
  totalRaw: number;
  totalValid: number;
  totalInvalid: number;
}

export async function batchFetchAndExtractSources(urls: string[], options?: BatchFetchOptions): Promise<BatchSourceExtract> {
  const batch = await batchFetchRemote(urls, options);
  const allSources: unknown[] = [];
  let totalRaw = 0;
  let totalValid = 0;
  let totalInvalid = 0;
  const fetchResults = batch.results.map(meta => {
    const validationErrors: string[] = [];
    let sourceCount = 0;
    if (meta.error) validationErrors.push(meta.error);
    else if (meta.jsonOk) {
      const extracted = extractBookSources(meta.data);
      if (extracted.length === 0) validationErrors.push('No book sources found in response');
      else { sourceCount = extracted.length; allSources.push(...extracted); totalRaw += extracted.length; totalValid += extracted.length; }
    }
    if (validationErrors.length > 0) totalInvalid++;
    return { ...meta, sourceCount, validationErrors };
  });
  return { fetchResults, allSources, totalRaw, totalValid, totalInvalid };
}
