/**
 * validate-online.ts — Online connectivity validation for book sources.
 *
 * Uses the unified SSRF-safe secure-http-client for all outbound requests.
 * Exports backward-compatible wrappers: isPrivateIP, isSafeURL, checkConnectivity.
 */

import type { BookSource, ConnectivityStatus } from '../types/book-source.js';
import { isHttpUrl } from './normalize-url.js';
import { parseHeaderField } from '../utils/safe-json.js';
import {
  DEFAULT_TIMEOUT,
  DEFAULT_RETRY,
  DEFAULT_USER_AGENT,
} from '../constants/defaults.js';
import {
  classifyIP,
  isIpSafe,
  parseSecureUrl,
  resolveAndClassify,
  secureFetch,
  type SecureHttpTransport,
} from './secure-http-client.js';

export interface OnlineCheckOptions {
  timeout?: number;
  retry?: number;
  userAgent?: string;
  /** Trusted internal seam for fully offline tests; production defaults to secureFetch. */
  transport?: SecureHttpTransport;
}

export interface ConnectivityResult {
  status: ConnectivityStatus;
  detail: string;
  statusCode?: number;
  responseTimeMs?: number;
  headerStatus?: 'none' | 'parsed' | 'invalid';
}

// ── SSRF protection (backward-compatible wrappers) ──

const PRIVATE_RANGES = [
  { start: BigInt('0x00000000'), end: BigInt('0x00FFFFFF') },
  { start: BigInt('0x7F000000'), end: BigInt('0x7FFFFFFF') },
  { start: BigInt('0x0A000000'), end: BigInt('0x0AFFFFFF') },
  { start: BigInt('0x64400000'), end: BigInt('0x647FFFFF') },
  { start: BigInt('0xAC100000'), end: BigInt('0xAC1FFFFF') },
  { start: BigInt('0xC0A80000'), end: BigInt('0xC0A8FFFF') },
  { start: BigInt('0xA9FE0000'), end: BigInt('0xA9FEFFFF') },
  { start: BigInt('0xE0000000'), end: BigInt('0xEFFFFFFF') },
  { start: BigInt('0xF0000000'), end: BigInt('0xFFFFFFFF') },
];

function ipToBigInt(ip: string): bigint {
  const parts = ip.split('.').map(Number);
  return (BigInt(parts[0]) << 24n) | (BigInt(parts[1]) << 16n) | (BigInt(parts[2]) << 8n) | BigInt(parts[3]);
}

/**
 * Backward-compatible isPrivateIP.  Prefer classifyIP() from secure-http-client.ts.
 * This wrapper delegates to the unified classifier for IPv6 ranges (which the
 * old string-based code could not handle correctly) and falls back to the IPv4
 * table for pure-IPv4 strings.
 */
export function isPrivateIP(ip: string): boolean {
  const category = classifyIP(ip);
  return category !== 'public' && category !== 'unknown';
}

/**
 * Backward-compatible isSafeURL.  Uses resolveAndClassify for DNS resolution,
 * eliminating the old TOCTOU window (the old code resolved DNS with dns/promises
 * then called fetch() separately, allowing DNS rebinding between the two).
 *
 * IMPORTANT: isSafeURL only classifies addresses — it does NOT bind the connection.
 * For full SSRF protection use secureFetch() directly.
 */
export async function isSafeURL(urlStr: string, allowPrivate: boolean): Promise<{ safe: boolean; error?: string }> {
  try {
    const u = new URL(urlStr);
    const hostname = u.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname.endsWith('.local')) {
      return { safe: allowPrivate, error: 'localhost/private hostname blocked' };
    }
    const dnsHostname = hostname.replace(/^\[/, '').replace(/\]$/, '');
    const result = await resolveAndClassify(dnsHostname, allowPrivate);
    if (!result.ok) {
      return { safe: false, error: result.error };
    }
    return { safe: true };
  } catch {
    return { safe: false, error: 'Invalid URL for connectivity check' };
  }
}

// ── Header whitelist ──

export const DANGEROUS_HEADERS = new Set([
  'host', 'content-length', 'connection', 'proxy-authorization',
  'authorization', 'cookie', 'x-forwarded-for', 'x-forwarded-host',
  'x-real-ip', 'x-auth-token', 'x-api-key',
]);

export function filterCustomHeaders(raw: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!DANGEROUS_HEADERS.has(key.toLowerCase())) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

// ── Connectivity check ──

/**
 * Check HTTP connectivity of a book source URL using the unified SSRF-safe client.
 * Does NOT attempt to bypass Cloudflare, CAPTCHA, or login walls.
 */
export async function checkConnectivity(
  source: BookSource,
  options: OnlineCheckOptions = {},
): Promise<ConnectivityResult> {
  const url = source.bookSourceUrl;

  // Parse custom headers from source
  let customHeaders: Record<string, string> = {};
  let headerStatus: 'none' | 'parsed' | 'invalid' = 'none';
  if (source.header) {
    try {
      customHeaders = filterCustomHeaders(parseHeaderField(source.header));
      headerStatus = 'parsed';
    } catch {
      headerStatus = 'invalid';
    }
  }

  const hdr = () => headerStatus;

  if (!isHttpUrl(url)) {
    return { status: 'NON_HTTP_SOURCE', detail: `Not an HTTP/HTTPS URL: ${url ?? 'undefined'}`, headerStatus: hdr() };
  }

  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  const maxRetries = options.retry ?? DEFAULT_RETRY;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  const headers: Record<string, string> = {
    'User-Agent': userAgent,
    'Accept': 'text/html,application/json,*/*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...customHeaders,
  };

  let lastError = '';

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const startTime = Date.now();
      const transport = options.transport ?? { fetch: secureFetch } satisfies SecureHttpTransport;
      const result = await transport.fetch(url!, {
        timeout,
        connectTimeout: timeout,
        idleTimeout: timeout,
        maxBodyBytes: 256 * 1024,
        maxRedirects: 5,
        userAgent,
        headers,
      });
      const responseTime = Date.now() - startTime;

      if (result.error && !result.status) {
        // Connection-level failure
        lastError = result.error;
        if (result.error.includes('timeout') || result.error.includes('timeout')) {
          if (attempt < maxRetries) continue;
          return { status: 'CONNECT_TIMEOUT', detail: `Timeout after ${timeout}ms (${maxRetries + 1} attempt(s))`, headerStatus: hdr() };
        }
        if (result.error.includes('ENOTFOUND') || result.error.includes('DNS') || result.error.includes('getaddrinfo')) {
          return { status: 'CONNECT_ERROR', detail: `DNS resolution failed: ${result.error}`, headerStatus: hdr() };
        }
        if (result.error.includes('ECONNREFUSED') || result.error.includes('ECONNRESET') || result.error.includes('TLS') || result.error.includes('certificate')) {
          return { status: 'CONNECT_ERROR', detail: `Connection error: ${result.error}`, headerStatus: hdr() };
        }
        if (attempt < maxRetries) continue;
        return { status: 'CONNECT_ERROR', detail: `Error: ${result.error}`, headerStatus: hdr() };
      }

      // Status classification
      const status = result.status;
      if (status >= 200 && status < 300) {
        return { status: 'CONNECT_OK', detail: `HTTP ${status}`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
      }
      if ([301, 302, 307, 308].includes(status)) {
        return { status: 'CONNECT_OK', detail: `HTTP ${status} redirect`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
      }
      if (status === 401 || status === 403) {
        return { status: 'CONNECT_FORBIDDEN', detail: `HTTP ${status} — access forbidden/unauthorized`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
      }
      if (status === 404 || status === 410) {
        return { status: 'CONNECT_DEAD', detail: `HTTP ${status} — resource not found`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
      }
      if (status === 429) {
        return { status: 'CONNECT_ERROR', detail: `HTTP 429 — rate limited`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
      }
      if (status >= 500) {
        return { status: 'CONNECT_ERROR', detail: `HTTP ${status} — server error`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
      }
      return { status: 'CONNECT_OK', detail: `HTTP ${status}`, statusCode: status, responseTimeMs: responseTime, headerStatus: hdr() };
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt < maxRetries) continue;
      return { status: 'CONNECT_ERROR', detail: `Error: ${lastError}`, headerStatus: hdr() };
    }
  }

  return { status: 'CONNECT_ERROR', detail: `All retries exhausted: ${lastError}`, headerStatus: hdr() };
}

// ── Host-level connectivity cache ──

const connectivityCache = new Map<string, ConnectivityResult>();

export function resetConnectivityCache(): void {
  connectivityCache.clear();
}

export async function checkConnectivityCached(
  source: BookSource,
  options: OnlineCheckOptions = {},
): Promise<ConnectivityResult> {
  const url = source.bookSourceUrl;
  if (!url) return checkConnectivity(source, options);

  if (!/^https?:\/\//i.test(url)) return checkConnectivity(source, options);

  try {
    const host = new URL(url).hostname.toLowerCase();
    const cached = connectivityCache.get(host);
    if (cached) {
      return { ...cached, detail: `${cached.detail} (cached from same host)` };
    }
    const result = await checkConnectivity(source, options);
    connectivityCache.set(host, result);
    return result;
  } catch {
    return checkConnectivity(source, options);
  }
}

// ── Search validation cache (per URL) ──

const searchCache = new Map<string, import('../types/book-source.js').SearchStatus>();

export async function checkSearchUrlCached(
  source: import('../types/book-source.js').BookSource,
  analysisGroup: import('../types/book-source.js').CategoryLabel,
  options: { timeout?: number } = {},
): Promise<{ status: import('../types/book-source.js').SearchStatus; detail: string }> {
  const searchUrl = source.searchUrl;
  if (!searchUrl) {
    return { status: 'SEARCH_FAILED' as import('../types/book-source.js').SearchStatus, detail: 'No searchUrl' };
  }
  const cacheKey = `${searchUrl}::${analysisGroup}`;
  const cached = searchCache.get(cacheKey);
  if (cached) {
    return { status: cached, detail: '(cached from same searchUrl)' };
  }
  const { checkSearchUrl } = await import('./validate-search.js');
  const result = await checkSearchUrl(source, analysisGroup, options);
  searchCache.set(cacheKey, result.status);
  return result;
}
