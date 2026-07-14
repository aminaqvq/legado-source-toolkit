/**
 * fetch-remote.ts — v2.1
 *
 * Fetch book source JSON arrays from remote URLs with SSRF protection,
 * response size limits, redirect tracking, and timeout controls.
 *
 * Uses the fixed isSafeURL() from validate-online.ts which now delegates
 * to secure-http-client.ts for proper IPv6 classification and DNS binding.
 *
 * v2.1 changes:
 * - isSafeURL now uses resolveAndClassify instead of string-based isPrivateIP
 * - SSRF check (isSafeURL) still called before each fetch and each redirect hop
 */

import { isSafeURL } from './validate-online.js';
import { resolveMaxRemoteSourceBytes, DEFAULT_BATCH_FETCH_CONCURRENCY, BATCH_FETCH_CONCURRENCY_HARD_CAP } from '../constants/defaults.js';
import pLimit from 'p-limit';

const DEFAULT_TIMEOUT = 15000;
const MAX_REDIRECTS = 5;

/** Resolved at module load: max bytes for a single remote source fetch (default 50 MiB, env-overridable). */
const maxRemoteSourceBytes = resolveMaxRemoteSourceBytes();

// ── Types ──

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

// ── URL helpers ──

export function isRemoteUrl(input: string): boolean {
  return /^https?:\/\//i.test(input.trim());
}

export function parseRemotePaths(input: string): string[] {
  const raw = input
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && isRemoteUrl(s));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of raw) {
    if (!seen.has(url)) { seen.add(url); result.push(url); }
  }
  return result;
}

export function looksLikeHtml(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const head = trimmed.slice(0, 1024).toLowerCase();
  return /<!doctype\s+html|<\s*html[\s>]|<\s*head[\s>]|<\s*body[\s>]/i.test(head);
}

export function tryParseJson(text: string): { ok: true; data: unknown } | { ok: false; error: string } {
  if (!text || text.trim().length === 0) return { ok: false, error: 'Empty response body' };
  const attempts = [
    () => JSON.parse(text),
    () => JSON.parse(text.replace(/^\uFEFF/, '')),
    () => JSON.parse(text.trim()),
    () => JSON.parse(text.replace(/^\uFEFF/, '').trim()),
  ];
  const errors: string[] = [];
  for (const attempt of attempts) {
    try { const data = attempt(); return { ok: true, data }; }
    catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }
  return { ok: false, error: `JSON parse failed: ${errors[errors.length - 1]}` };
}

export function isBookSourceData(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  if (Array.isArray(data)) return data.length > 0 && data.some((item) => isSingleBookSource(item));
  return isSingleBookSource(data);
}

function isSingleBookSource(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const obj = item as Record<string, unknown>;
  return !!(obj.bookSourceName || obj.bookSourceUrl || obj.ruleSearch || obj.searchUrl);
}

export function extractBookSources(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of ['data', 'sources', 'bookSources', 'book_source', 'items']) {
      const val = obj[key];
      if (Array.isArray(val) && val.length > 0) return val;
    }
    if (isSingleBookSource(raw)) return [raw];
  }
  return [];
}

// ── Core fetch with redirect tracking (original logic, uses fixed isSafeURL) ──

export async function fetchWithMeta(
  url: string,
  timeoutMs: number = DEFAULT_TIMEOUT,
  options?: { allowPrivate?: boolean },
): Promise<FetchMeta> {
  const requestedUrl = url.trim();
  const baseMeta = {
    requestedUrl, resolvedUrl: requestedUrl, redirected: false, redirectCount: 0,
    status: 0, contentType: null as string | null, body: '', data: undefined as unknown,
    jsonOk: false, error: null as string | null,
  };

  if (!/^https?:\/\//i.test(requestedUrl)) {
    return { ...baseMeta, error: `Only http/https URLs are supported: ${requestedUrl}` };
  }

  // SSRF check (using fixed isSafeURL from validate-online.ts)
  const safety = await isSafeURL(requestedUrl, !!options?.allowPrivate);
  if (!safety.safe) {
    return { ...baseMeta, error: `SSRF blocked for ${requestedUrl}: ${safety.error}` };
  }

  let currentUrl = requestedUrl;
  let redirectCount = 0;
  let finalResponse: Response | null = null;
  let controller: AbortController | null = null;

  async function fetchWithTimeout(targetUrl: string): Promise<Response> {
    controller = new AbortController();
    const timeoutId = setTimeout(() => controller!.abort(), timeoutMs);
    try {
      return await fetch(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json,text/plain,*/*',
        },
        signal: controller!.signal,
        redirect: 'manual',
      });
    } finally { clearTimeout(timeoutId); }
  }

  try {
    finalResponse = await fetchWithTimeout(currentUrl);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('abort') || msg.includes('timeout') || msg.includes('AbortError')) {
      return { ...baseMeta, error: `Timeout after ${timeoutMs}ms: ${currentUrl}` };
    }
    return { ...baseMeta, resolvedUrl: currentUrl, error: `Fetch failed: ${currentUrl}` };
  }

  // Follow redirects (max MAX_REDIRECTS hops)
  while (redirectCount < MAX_REDIRECTS) {
    const status = finalResponse.status;
    if (![301, 302, 303, 307, 308].includes(status)) break;

    const location = finalResponse.headers.get('location');
    if (!location) break;

    try { currentUrl = new URL(location, currentUrl).toString(); }
    catch { return { ...baseMeta, resolvedUrl: currentUrl, redirected: redirectCount > 0, redirectCount, status, contentType: finalResponse.headers.get('content-type'), error: `Invalid redirect Location: ${location}` }; }

    redirectCount++;

    if (redirectCount >= MAX_REDIRECTS) {
      return { ...baseMeta, resolvedUrl: currentUrl, redirected: true, redirectCount, status, contentType: finalResponse.headers.get('content-type'), error: `Too many redirects (max ${MAX_REDIRECTS})` };
    }

    // SSRF re-check on redirect target
    const hopSafety = await isSafeURL(currentUrl, !!options?.allowPrivate);
    if (!hopSafety.safe) {
      return { ...baseMeta, resolvedUrl: currentUrl, redirected: true, redirectCount, error: `SSRF blocked on redirect: ${hopSafety.error}` };
    }

    try { finalResponse = await fetchWithTimeout(currentUrl); }
    catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('abort') || msg.includes('timeout') || msg.includes('AbortError')) {
        return { ...baseMeta, resolvedUrl: currentUrl, redirected: true, redirectCount, error: `Timeout after ${timeoutMs}ms: ${currentUrl}` };
      }
      return { ...baseMeta, resolvedUrl: currentUrl, redirected: true, redirectCount, error: `Fetch failed: ${currentUrl}` };
    }
  }

  if (!finalResponse) return { ...baseMeta, error: 'No response received' };

  const contentType = finalResponse.headers.get('content-type');
  const status = finalResponse.status;

  function bodyTooLarge(actualBytes: number) {
    return { ...baseMeta, resolvedUrl: currentUrl, redirected: redirectCount > 0, redirectCount, status, contentType, body: '', jsonOk: false, error: `Response too large: ${(actualBytes / 1024 / 1024).toFixed(1)} MiB (max ${(maxRemoteSourceBytes / 1024 / 1024).toFixed(0)} MiB)`, errorCode: 'REMOTE_SOURCE_TOO_LARGE' as const, errorDetails: { actualBytes, maxBytes: maxRemoteSourceBytes, requestedUrl, resolvedUrl: currentUrl } };
  }

  const contentLength = finalResponse.headers.get('content-length');
  if (contentLength !== null) {
    const parsedCL = parseInt(contentLength, 10);
    if (!isNaN(parsedCL) && parsedCL > maxRemoteSourceBytes) return bodyTooLarge(parsedCL);
  }

  const reader = finalResponse.body?.getReader();
  if (!reader) return { ...baseMeta, resolvedUrl: currentUrl, redirected: redirectCount > 0, redirectCount, status, contentType, error: 'No response body stream available' };

  const chunks: Uint8Array[] = [];
  let totalRead = 0;
  let limitExceeded = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const newTotal = totalRead + value.length;
        if (newTotal > maxRemoteSourceBytes) { limitExceeded = true; totalRead = newTotal; break; }
        chunks.push(value); totalRead = newTotal;
      }
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    return { ...baseMeta, resolvedUrl: currentUrl, redirected: redirectCount > 0, redirectCount, status, contentType, error: `Error reading response body: ${e instanceof Error ? e.message : String(e)}` };
  }

  if (limitExceeded) {
    await reader.cancel().catch(() => {}); (controller as AbortController | null)?.abort();
    return bodyTooLarge(totalRead);
  }

  reader.releaseLock();
  const body = Buffer.concat(chunks).toString('utf-8');
  const resolvedUrl = currentUrl;
  const redirected = redirectCount > 0;

  if (looksLikeHtml(body) && status >= 400) {
    return { ...baseMeta, resolvedUrl, redirected, redirectCount, status, contentType, body, jsonOk: false, error: `HTTP ${status} with HTML body (likely error page)` };
  }

  const parseResult: { ok: true; data: unknown } | { ok: false; error: string } = body ? tryParseJson(body) : { ok: false, error: 'Empty body' };
  const parsedData = parseResult.ok ? (parseResult as { ok: true; data: unknown }).data : undefined;

  if (parseResult.ok) {
    return { ...baseMeta, resolvedUrl, redirected, redirectCount, status, contentType, body, data: parsedData, jsonOk: true, error: null };
  }

  return { ...baseMeta, resolvedUrl, redirected, redirectCount, status, contentType, body, jsonOk: false, error: looksLikeHtml(body) ? `Response appears to be HTML, not JSON (status ${status})` : parseResult.error };
}

// ── Legacy compat ──

export async function fetchRemoteJson(url: string, timeoutMs: number = DEFAULT_TIMEOUT): Promise<unknown> {
  const meta = await fetchWithMeta(url, timeoutMs);
  if (meta.error) throw new Error(meta.error);
  if (!meta.jsonOk) throw new Error(`Remote fetch returned non-JSON response for ${url}`);
  return meta.data;
}

// ── Multi-URL batch fetch ──

export async function batchFetchRemote(
  urls: string[],
  options?: { timeoutMs?: number; concurrency?: number; allowPrivate?: boolean; onProgress?: (done: number, total: number) => void },
): Promise<BatchFetchResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT;
  const rawConcurrency = options?.concurrency ?? DEFAULT_BATCH_FETCH_CONCURRENCY;
  const concurrency = Math.max(1, Math.min(rawConcurrency, BATCH_FETCH_CONCURRENCY_HARD_CAP));
  const total = urls.length;
  const results = new Array<FetchMeta>(total);
  let completed = 0;
  const limitFn = pLimit(concurrency);
  const tasks = urls.map((url, i) => limitFn(() => fetchWithMeta(url, timeoutMs, { allowPrivate: options?.allowPrivate }).then((meta) => { results[i] = meta; completed++; options?.onProgress?.(completed, total); })));
  await Promise.all(tasks);
  const successCount = results.filter((r) => r && r.jsonOk && !r.error).length;
  return { results, successCount, failCount: total - successCount };
}

// ── Book source extraction ──

export interface BatchSourceExtract {
  fetchResults: Array<FetchMeta & { sourceCount: number; validationErrors: string[] }>;
  allSources: unknown[];
  totalRaw: number; totalValid: number; totalInvalid: number;
}

export async function batchFetchAndExtractSources(
  urls: string[],
  options?: { timeoutMs?: number; concurrency?: number; allowPrivate?: boolean; onProgress?: (done: number, total: number) => void },
): Promise<BatchSourceExtract> {
  const batchResult = await batchFetchRemote(urls, options);
  const allSources: unknown[] = [];
  let totalRaw = 0, totalValid = 0, totalInvalid = 0;
  const fetchResults = batchResult.results.map((meta) => {
    const validationErrors: string[] = [];
    let sourceCount = 0;
    if (meta.error) validationErrors.push(meta.error);
    else if (meta.jsonOk && meta.data !== undefined) {
      const extracted = extractBookSources(meta.data);
      if (extracted.length === 0) validationErrors.push('No book sources found in response');
      else { sourceCount = extracted.length; allSources.push(...extracted); totalRaw += extracted.length; totalValid += extracted.length; }
    } else validationErrors.push(meta.error || 'Unknown parse error');
    if (validationErrors.length > 0) totalInvalid++;
    return { ...meta, sourceCount, validationErrors };
  });
  return { fetchResults, allSources, totalRaw, totalValid, totalInvalid };
}
