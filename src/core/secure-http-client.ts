/**
 * secure-http-client.ts — F-003: Unified SSRF-safe HTTP client
 *
 * Single replacement for ALL outbound HTTP(S) requests in the toolkit.
 * Eliminates the DNS TOCTOU gap by resolving hostnames to IP addresses,
 * classifying each candidate, and connecting directly to the approved IP.
 *
 * Design:
 *   URL policy → DNS resolveAll → IP classify → approve ALL candidates →
 *   connect to approved IP (net / tls) → send Host/SNI → read response →
 *   manual redirect loop → return result
 *
 * Every redirect hop re-enters the same pipeline so SSRF checks are
 * consistent across the entire request graph.
 */

import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders, type RequestOptions as HttpRequestOptions } from 'node:http';
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Transform } from 'node:stream';
import { resolve4, resolve6 } from 'node:dns/promises';

// ═══════════════════════════════════════════════════════════
//  Exported types
// ═══════════════════════════════════════════════════════════

export interface SecureFetchResult {
  /** Final HTTP status code (0 if connection failed) */
  status: number;
  /** Response headers (lowercased keys) */
  headers: Record<string, string>;
  /** Response body as UTF-8 string */
  body: string;
  /** Original request URL */
  requestedUrl: string;
  /** Final URL after redirects */
  resolvedUrl: string;
  /** Whether a redirect was followed */
  redirected: boolean;
  /** Number of redirect hops */
  redirectCount: number;
  /** Human-readable error string */
  error: string | null;
  /** Structured error code */
  errorCode?: string;
  /** Timing info */
  timing: {
    dnsLookupMs: number;
    connectMs: number;
    tlsHandshakeMs: number;
    firstByteMs: number;
    totalMs: number;
  };
}

export interface SecureHttpTransport {
  fetch(url: string, options?: SecureFetchOptions): Promise<SecureFetchResult>;
}

export interface PinnedRequestTarget {
  protocol: string;
  hostname: string;
  port: number;
  path: string;
  address: string;
}

export interface PinnedResponse {
  status: number;
  headers: Record<string, string>;
  location?: string;
  body: string;
  connectMs: number;
  tlsHandshakeMs: number;
  firstByteMs: number;
}

export interface SecureFetchOptions {
  /** Total request deadline (ms), default 30_000 */
  timeout?: number;
  /** Connect timeout (ms), default 10_000 */
  connectTimeout?: number;
  /** Body idle timeout between reads (ms), default 10_000 */
  idleTimeout?: number;
  /** Maximum response body bytes, default 50 MiB */
  maxBodyBytes?: number;
  /** Maximum redirects to follow, default 5 */
  maxRedirects?: number;
  /** User-Agent header value */
  userAgent?: string;
  /** Extra request headers */
  headers?: Record<string, string>;
  /** Request method, default GET */
  method?: string;
  /** Request body (strings only; Buffer not yet supported) */
  body?: string;
  /** Allow private/loopback addresses (**DANGEROUS**) */
  allowPrivate?: boolean;
  /** Override DNS resolver for deterministic transport tests. */
  dnsResolver?: DnsResolver;
  /** Test-only expansion of the fixed production port allowlist. */
  testOnlyAllowedPorts?: ReadonlySet<number>;
  /** Cancels this request without changing the global transport configuration. */
  signal?: AbortSignal;
  /** Test-only CA trust for local TLS fixtures; production still verifies certificates and hostnames. */
  testOnlyCa?: string | Buffer;
  /** Test-only resolver for the tightly scoped public-DNS compatibility fallback. */
  publicDnsResolver?: DnsResolver;
  /** Test-only pinned request seam for deterministic transport-fallback coverage. */
  testOnlyPinnedRequest?: (target: PinnedRequestTarget) => Promise<PinnedResponse>;
}

// ═══════════════════════════════════════════════════════════
//  IP classification
// ═══════════════════════════════════════════════════════════

export type IpCategory =
  | 'public'           // Safe — reachable over the open Internet
  | 'loopback'         // 127.0.0.0/8, ::1/128
  | 'unspecified'      // 0.0.0.0/8, ::/128
  | 'private'          // RFC1918: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  | 'link-local'       // 169.254.0.0/16, fe80::/10
  | 'unique-local'     // fc00::/7
  | 'multicast'        // 224.0.0.0/4, ff00::/8
  | 'carrier-grade-nat' // 100.64.0.0/10
  | 'reserved'         // 240.0.0.0/4, etc.
  | 'documentation'    // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32
  | 'benchmarking'     // 198.18.0.0/15
  | 'teredo'           // 2001::/32
  | 'six-to-four'      // 2002::/16
  | 'discard-only'     // 100::/64
  | 'nat64'            // 64:ff9b::/96
  | 'unknown';

// IPv4 CIDR entry
interface Cidr4 { start: bigint; end: bigint; category: IpCategory; name: string }

const IPV4_RANGES: Cidr4[] = [
  { start: bigintFromOctets(0,0,0,0),     end: bigintFromOctets(0,255,255,255),   category: 'unspecified',    name: '0.0.0.0/8' },
  { start: bigintFromOctets(10,0,0,0),    end: bigintFromOctets(10,255,255,255),  category: 'private',        name: '10.0.0.0/8' },
  { start: bigintFromOctets(100,64,0,0),  end: bigintFromOctets(100,127,255,255), category: 'carrier-grade-nat', name: '100.64.0.0/10' },
  { start: bigintFromOctets(100,0,0,0),   end: bigintFromOctets(100,63,255,255),  category: 'reserved',       name: '100.0.0.0/10 (partial)' },
  { start: bigintFromOctets(100,128,0,0), end: bigintFromOctets(100,255,255,255), category: 'reserved',       name: '100.128.0.0/10 (partial)' },
  { start: bigintFromOctets(127,0,0,0),   end: bigintFromOctets(127,255,255,255), category: 'loopback',       name: '127.0.0.0/8' },
  { start: bigintFromOctets(169,254,0,0), end: bigintFromOctets(169,254,255,255), category: 'link-local',     name: '169.254.0.0/16' },
  { start: bigintFromOctets(172,16,0,0),  end: bigintFromOctets(172,31,255,255),  category: 'private',        name: '172.16.0.0/12' },
  { start: bigintFromOctets(192,0,0,0),   end: bigintFromOctets(192,0,0,255),     category: 'documentation',  name: '192.0.0.0/24' },
  { start: bigintFromOctets(192,0,2,0),   end: bigintFromOctets(192,0,2,255),     category: 'documentation',  name: '192.0.2.0/24' },
  { start: bigintFromOctets(192,168,0,0), end: bigintFromOctets(192,168,255,255), category: 'private',        name: '192.168.0.0/16' },
  { start: bigintFromOctets(198,18,0,0),  end: bigintFromOctets(198,19,255,255),  category: 'benchmarking',   name: '198.18.0.0/15' },
  { start: bigintFromOctets(198,51,100,0),end: bigintFromOctets(198,51,100,255),  category: 'documentation',  name: '198.51.100.0/24' },
  { start: bigintFromOctets(203,0,113,0), end: bigintFromOctets(203,0,113,255),   category: 'documentation',  name: '203.0.113.0/24' },
  { start: bigintFromOctets(224,0,0,0),   end: bigintFromOctets(239,255,255,255), category: 'multicast',      name: '224.0.0.0/4' },
  { start: bigintFromOctets(240,0,0,0),   end: bigintFromOctets(255,255,255,255), category: 'reserved',       name: '240.0.0.0/4' },
];

function bigintFromOctets(a: number, b: number, c: number, d: number): bigint {
  return (BigInt(a) << 24n) | (BigInt(b) << 16n) | (BigInt(c) << 8n) | BigInt(d);
}

function ipv4ToBigint(ip: string): bigint {
  const parts = ip.split('.').map(Number);
  return bigintFromOctets(parts[0], parts[1], parts[2], parts[3]);
}

/**
 * Normalise an IPv6 address string to lowercase, zero-expanded form
 * for reliable prefix matching.  Returns the canonical form or null on parse failure.
 */
function normaliseV6(addr: string): string | null {
  try {
    // Node 20+ has a built-in IPv6 normaliser via the URL parser, but we
    // must force it by wrapping in brackets and adding a dummy scheme.
    const u = new URL(`http://${addr}/`);
    const host = u.hostname; // already lowercased, expanded by URL
    if (!host.includes(':')) return null; // not IPv6
    return host;
  } catch {
    // Fallback: basic lowercase + strip zone id
    let s = addr.toLowerCase().replace(/%[a-z0-9]+$/, '');
    // Check if we can parse it at all
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    // Simple validation: must have at least two colons
    if (!s.includes(':')) return null;
    return s;
  }
}

const PROXY_TUN_COMPATIBILITY_RANGE = {
  start: bigintFromOctets(198, 18, 0, 0),
  end: bigintFromOctets(198, 19, 255, 255),
};

function isProxyTunCompatibilityAddress(address: string): boolean {
  if (address.includes(':') || !isIpv4Literal(address)) return false;
  const value = ipv4ToBigint(address);
  return value >= PROXY_TUN_COMPATIBILITY_RANGE.start && value <= PROXY_TUN_COMPATIBILITY_RANGE.end;
}

function isCompatibilityTransportFailure(error: unknown): boolean {
  const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
  return code === 'ECONNRESET'
    || code === 'ECONNREFUSED'
    || code === 'EHOSTUNREACH'
    || code === 'ENETUNREACH'
    || code === 'ETIMEDOUT'
    || code === 'CONNECT_TIMEOUT'
    || code === 'HEADERS_TIMEOUT';
}

function isPublicV4(addr: string): boolean {
  const num = ipv4ToBigint(addr);
  if (num >= PROXY_TUN_COMPATIBILITY_RANGE.start && num <= PROXY_TUN_COMPATIBILITY_RANGE.end) return true;
  for (const r of IPV4_RANGES) {
    if (num >= r.start && num <= r.end) return false;
  }
  return true;
}

function classifyV6(norm: string): IpCategory {
  // ::/128 unspecified
  if (norm === '::' || norm === '0:0:0:0:0:0:0:0') return 'unspecified';
  // ::1/128 loopback
  if (norm === '::1' || norm === '0:0:0:0:0:0:0:1') return 'loopback';
  // ff00::/8 multicast
  if (norm.startsWith('ff')) return 'multicast';
  // fc00::/7 unique-local
  if (norm.startsWith('fc') || norm.startsWith('fd')) return 'unique-local';
  // fe80::/10 link-local (fe80-febf)
  if (norm.startsWith('fe')) {
    const second = parseInt(norm[2] || '0', 16);
    if (second >= 8 && second <= 11) return 'link-local';
  }
  // 2001:db8::/32 documentation
  if (norm.startsWith('2001:db8')) return 'documentation';
  // 2001::/32 teredo
  if (norm.startsWith('2001:')) {
    const third = norm.split(':')[1] || '';
    if (third.length <= 4 && parseInt(third, 16) === 0) return 'teredo';
  }
  // 2002::/16 6to4
  if (norm.startsWith('2002:')) return 'six-to-four';
  // 64:ff9b::/96 NAT64
  if (norm.startsWith('64:ff9b:')) return 'nat64';
  // 100::/64 discard-only
  if (norm.startsWith('100:')) return 'discard-only';
  // ::ffff:0:0/96 IPv4-mapped IPv6
  const v4match = norm.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4match) {
    const v4 = v4match[1];
    if (isPublicV4(v4)) return 'public';
    // Re-classify using IPv4 table
    const num = ipv4ToBigint(v4);
    for (const r of IPV4_RANGES) {
      if (num >= r.start && num <= r.end) return r.category;
    }
    return 'unknown';
  }
  // ::ffff:0:0/96 with hex notation, e.g. ::ffff:7f00:1 = ::ffff:127.0.0.1
  const hexMatch = norm.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMatch) {
    const high = parseInt(hexMatch[1], 16);
    const low = parseInt(hexMatch[2], 16);
    const reconstructed = `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
    const num = ipv4ToBigint(reconstructed);
    for (const r of IPV4_RANGES) {
      if (num >= r.start && num <= r.end) return r.category;
    }
    return 'public';
  }
  // ::ffff:0:0/96 with 7 colon variant, e.g. 0:0:0:0:0:ffff:7f00:1
  const fullV4Match = norm.match(/^(0:){5}ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (fullV4Match) {
    const num = ipv4ToBigint(fullV4Match[2]);
    for (const r of IPV4_RANGES) {
      if (num >= r.start && num <= r.end) return r.category;
    }
    return 'public';
  }
  // If none of the special ranges matched, it's public (globally routable) IPv6
  return 'public';
}

/**
 * Classify an IP address string into a category.
 * Accepts both IPv4 and IPv6 (including IPv4-mapped).
 */
export function classifyIP(ip: string): IpCategory {
  const trimmed = ip.trim();

  // IPv4
  if (!trimmed.includes(':')) {
    const num = ipv4ToBigint(trimmed);
    for (const r of IPV4_RANGES) {
      if (num >= r.start && num <= r.end) return r.category;
    }
    return 'public';
  }

  // IPv6 — normalise first
  const norm = normaliseV6(trimmed);
  if (!norm) return 'unknown';
  return classifyV6(norm);
}

/**
 * Check whether an IP address is considered "safe" (public).
 * If `allowPrivate` is true, all addresses are considered safe.
 */
export function isIpSafe(ip: string, allowPrivate: boolean): boolean {
  if (allowPrivate) return true;
  const normalized = ip.trim();
  if (!normalized.includes(':')) {
    const num = ipv4ToBigint(normalized);
    if (num >= PROXY_TUN_COMPATIBILITY_RANGE.start && num <= PROXY_TUN_COMPATIBILITY_RANGE.end) return true;
  }
  return classifyIP(ip) === 'public';
}

// ═══════════════════════════════════════════════════════════
//  URL policy
// ═══════════════════════════════════════════════════════════

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
export const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

export interface ParsedUrl {
  protocol: string;
  hostname: string;
  port: number;
  path: string;
  /** Normalized hostname for DNS resolution (lowercase, no trailing dot, no brackets) */
  dnsHostname: string;
}

function stripTrailingDot(h: string): string {
  return h.endsWith('.') ? h.slice(0, -1) : h;
}

/**
 * Parse and validate a URL string against the security policy.
 * Returns the parsed URL on success, or an error description string.
 */
export function parseSecureUrl(raw: string, allowedPorts: ReadonlySet<number> = ALLOWED_PORTS): { ok: true; url: ParsedUrl } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'URL is empty' };

  // Enforce http/https only
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, error: `Protocol not allowed: ${trimmed.slice(0, 40)}` };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `Invalid URL: ${trimmed.slice(0, 80)}` };
  }

  // Protocol check
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return { ok: false, error: `Protocol not allowed: ${parsed.protocol}` };
  }

  // Reject userinfo (username:password@host)
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL contains userinfo (username:password) — rejected' };
  }

  // HTTPS downgrade prevention
  if (trimmed.startsWith('http://') && raw.trim().startsWith('https://')) {
    // Not a downgrade — this is the original protocol
  }
  // We only allow http:// if that's what was originally requested
  // (no automated https→http downgrade)

  let hostname = parsed.hostname.toLowerCase();
  hostname = stripTrailingDot(hostname);

  // Reject known private hostnames early
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.localhost')) {
    return { ok: false, error: 'Local hostname rejected' };
  }

  // Port
  const port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
  if (isNaN(port) || port <= 0 || port > 65535) {
    return { ok: false, error: `Invalid port: ${parsed.port}` };
  }
  if (!allowedPorts.has(port)) {
    return { ok: false, error: `Port ${port} not in allowed list` };
  }

  // Path
  let path = parsed.pathname + parsed.search;
  if (!path) path = '/';

  const dnsHostname = hostname.replace(/^\[/, '').replace(/\]$/, '');

  return {
    ok: true,
    url: { protocol: parsed.protocol, hostname, port, path, dnsHostname },
  };
}

// ═══════════════════════════════════════════════════════════
//  DNS resolver abstraction (injectable for tests)
// ═══════════════════════════════════════════════════════════

export interface DnsResolver {
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
}

const defaultDnsResolver: DnsResolver = {
  resolve4: (h) => resolve4(h).catch(() => []),
  resolve6: (h) => resolve6(h).catch(() => []),
};

const PUBLIC_DOH_ENDPOINT = 'https://dns.google/resolve';

function isIpv4Literal(value: string): boolean {
  const parts = value.split('.');
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

async function resolvePublicDoh(hostname: string, type: 'A' | 'AAAA'): Promise<string[]> {
  try {
    const response = await fetch(`${PUBLIC_DOH_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return [];
    const payload = await response.json() as { Answer?: Array<{ type?: number; data?: string }> };
    const recordType = type === 'A' ? 1 : 28;
    return (payload.Answer ?? [])
      .filter(answer => answer.type === recordType && typeof answer.data === 'string')
      .map(answer => answer.data!.trim())
      .filter(address => type === 'A' ? isIpv4Literal(address) : /^[0-9a-f:]+$/i.test(address));
  } catch {
    return [];
  }
}

const publicDohResolver: DnsResolver = {
  resolve4: hostname => resolvePublicDoh(hostname, 'A'),
  resolve6: hostname => resolvePublicDoh(hostname, 'AAAA'),
};

/** Lets callers stop waiting at a trust boundary without cancelling shared resolver work. */
function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  const aborted = () => {
    const reason = signal.reason;
    const detail = reason instanceof Error ? reason.message : reason === undefined ? 'request aborted' : String(reason);
    return secureHttpError('REQUEST_ABORTED', detail);
  };
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => finish(() => reject(aborted()));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
  });
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
  category: IpCategory;
}

/**
 * Resolve a hostname to ALL A and AAAA records, classify each,
 * and return the list.  FAIL-CLOSED: empty results → error.
 */
export async function resolveAndClassify(
  hostname: string,
  allowPrivate: boolean,
  resolver?: DnsResolver,
): Promise<{ ok: true; addresses: ResolvedAddress[] } | { ok: false; error: string }> {
  const r = resolver ?? defaultDnsResolver;
  const [v4addrs, v6addrs] = await Promise.all([
    r.resolve4(hostname),
    r.resolve6(hostname),
  ]);

  const all: ResolvedAddress[] = [
    ...v4addrs.map(a => ({ address: a, family: 4 as const, category: classifyIP(a) })),
    ...v6addrs.map(a => ({ address: normaliseV6(a) ?? a, family: 6 as const, category: classifyIP(a) })),
  ];

  if (all.length === 0) {
    return { ok: false, error: `DNS resolution returned no addresses for ${hostname}` };
  }

  if (!allowPrivate) {
    for (const addr of all) {
      if (addr.category !== 'public' && !isIpSafe(addr.address, false)) {
        return { ok: false, error: `Blocked ${addr.category} address ${addr.address} for ${hostname}` };
      }
    }
  }

  return { ok: true, addresses: all };
}

// ═══════════════════════════════════════════════════════════
//  Request header validation
const SENSITIVE_HEADERS = new Set([
  'authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'x-auth-token',
]);

const RESERVED_REQUEST_HEADERS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'upgrade',
  'proxy-connection', 'te', 'trailer',
]);
const HTTP_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
function hasInvalidHeaderValue(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if ((code >= 0 && code <= 8) || (code >= 10 && code <= 31) || code === 127 || code > 255) return true;
  }
  return false;
}

/**
 * Validates source-controlled request headers at the final transport boundary.
 * Names are lowercased so alternate casing cannot create duplicate Host/framing headers.
 */
export function validateRequestHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (!HTTP_TOKEN.test(rawName) || RESERVED_REQUEST_HEADERS.has(name)) {
      throw secureHttpError('INVALID_REQUEST_HEADER', `Request header is not permitted: ${rawName}`);
    }
    if (typeof rawValue !== 'string' || hasInvalidHeaderValue(rawValue)) {
      throw secureHttpError('INVALID_REQUEST_HEADER', `Request header value is invalid: ${rawName}`);
    }
    if (name in normalized) throw secureHttpError('INVALID_REQUEST_HEADER', `Duplicate request header: ${rawName}`);
    normalized[name] = rawValue;
  }
  return normalized;
}

function secureHttpError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function copyHeaders(src: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) out[k] = v;
  return out;
}

export function stripSensitiveHeadersForCrossOriginRedirect(headers: Record<string, string>): Record<string, string> {
  const out = copyHeaders(headers);
  for (const h of Object.keys(out)) {
    if (SENSITIVE_HEADERS.has(h.toLowerCase())) delete out[h];
  }
  return out;
}

export function hasReachedRedirectLimit(redirectCount: number, maxRedirects: number): boolean {
  return redirectCount >= maxRedirects;
}

function getHostHeader(hostname: string, port: number): string {
  return port === 80 || port === 443 ? hostname : `${hostname}:${port}`;
}

function getOriginOf(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

// ═══════════════════════════════════════════════════════════
//  Pinned HTTP transport
// ═══════════════════════════════════════════════════════════

const MAX_HEADER_BYTES = 16 * 1024;

type SingleHopResponse = PinnedResponse;

function toHeaderRecord(headers: IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return result;
}

function validateMethod(method: string): string {
  if (!HTTP_TOKEN.test(method)) throw secureHttpError('INVALID_REQUEST_METHOD', `Request method is invalid: ${method}`);
  return method;
}

function decompressorFor(contentEncoding: string | undefined): Transform | undefined {
  switch (contentEncoding?.toLowerCase()) {
    case undefined:
    case 'identity':
      return undefined;
    case 'gzip':
    case 'x-gzip':
      return createGunzip();
    case 'deflate':
      return createInflate();
    case 'br':
      return createBrotliDecompress();
    default:
      throw secureHttpError('INVALID_RESPONSE', `Unsupported Content-Encoding: ${contentEncoding}`);
  }
}

function pinnedRequest(
  target: PinnedRequestTarget,
  options: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeout: number;
    connectTimeout: number;
    idleTimeout: number;
    maxBodyBytes: number;
    signal?: AbortSignal;
    testOnlyCa?: string | Buffer;
  },
): Promise<SingleHopResponse> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const headers = { ...options.headers };
    if (options.body !== undefined) headers['content-length'] = String(Buffer.byteLength(options.body));
    const common: HttpRequestOptions = {
      protocol: target.protocol,
      hostname: target.address,
      port: target.port,
      method: validateMethod(options.method),
      path: target.path,
      headers,
      setHost: false,
      agent: false,
      maxHeaderSize: MAX_HEADER_BYTES,
    };
    const requestOptions: HttpRequestOptions | HttpsRequestOptions = target.protocol === 'https:'
      ? {
        ...common,
        servername: target.hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, cert) => checkServerIdentity(target.hostname, cert),
        ...(options.testOnlyCa ? { ca: options.testOnlyCa } : {}),
      }
      : common;
    const request: ClientRequest = target.protocol === 'https:' ? httpsRequest(requestOptions) : httpRequest(requestOptions);
    let settled = false;
    let connectMs = 0;
    let tlsHandshakeMs = 0;
    let firstByteMs = 0;
    const totalTimer = setTimeout(() => fail(secureHttpError('TOTAL_TIMEOUT', `total timeout after ${options.timeout}ms`)), options.timeout);
    const connectTimer = setTimeout(() => fail(secureHttpError('CONNECT_TIMEOUT', `connect timeout after ${options.connectTimeout}ms`)), Math.min(options.connectTimeout, options.timeout));
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let headersTimer: ReturnType<typeof setTimeout> | undefined;
    let responseStream: { destroy(error?: Error): unknown } | undefined;

    const cleanup = () => {
      if (totalTimer) clearTimeout(totalTimer);
      if (connectTimer) clearTimeout(connectTimer);
      if (headersTimer) clearTimeout(headersTimer);
      if (idleTimer) clearTimeout(idleTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      responseStream?.destroy(error);
      request.destroy(error);
      reject(error);
    };
    const onAbort = () => {
      const reason = options.signal?.reason;
      const detail = reason instanceof Error ? reason.message : reason === undefined ? 'request aborted' : String(reason);
      fail(secureHttpError('REQUEST_ABORTED', detail));
    };
    request.once('error', fail);
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    request.once('socket', socket => {
      socket.once('connect', () => {
        connectMs = Date.now() - startedAt;
        if (connectTimer) clearTimeout(connectTimer);
        headersTimer = setTimeout(() => fail(secureHttpError('HEADERS_TIMEOUT', `headers timeout after ${options.connectTimeout}ms`)), Math.min(options.connectTimeout, options.timeout));
      });
      socket.once('secureConnect', () => { tlsHandshakeMs = Date.now() - startedAt; });
    });
    request.once('response', response => {
      if (connectTimer) clearTimeout(connectTimer);
      if (headersTimer) clearTimeout(headersTimer);
      firstByteMs = Date.now() - startedAt;
      const remoteAddress = response.socket.remoteAddress;
      const expected = normaliseV6(target.address) ?? target.address;
      const actual = normaliseV6(remoteAddress ?? '') ?? remoteAddress;
      if (actual !== expected) {
        response.destroy();
        fail(secureHttpError('DNS_REBINDING_DETECTED', `Remote address ${remoteAddress ?? 'unknown'} differs from approved address ${target.address}`));
        return;
      }
      const location = response.headers.location;
      if (Array.isArray(location)) {
        response.destroy();
        fail(secureHttpError('INVALID_RESPONSE', 'Multiple Location headers are not permitted'));
        return;
      }
      const chunks: Buffer[] = [];
      let rawSize = 0;
      let decodedSize = 0;
      const resetIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => fail(secureHttpError('BODY_TIMEOUT', `body idle timeout after ${options.idleTimeout}ms`)), options.idleTimeout);
      };
      const limit = (size: number) => {
        if (size <= options.maxBodyBytes) return false;
        // Settle the public error before destroying the stream: decoder teardown can
        // synchronously emit an implementation error that must not mask the limit breach.
        fail(secureHttpError('BODY_TOO_LARGE', `response body exceeds ${options.maxBodyBytes} bytes`));
        response.destroy();
        return true;
      };
      let decoder: Transform | undefined;
      try {
        decoder = decompressorFor(typeof response.headers['content-encoding'] === 'string' ? response.headers['content-encoding'] : undefined);
      } catch (error) {
        response.destroy();
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const source = decoder ? response.pipe(decoder) : response;
      responseStream = source;
      resetIdle();
      response.on('data', (chunk: Buffer) => {
        resetIdle();
        rawSize += chunk.length;
        limit(rawSize);
      });
      source.on('data', (chunk: Buffer) => {
        resetIdle();
        decodedSize += chunk.length;
        if (!limit(decodedSize)) chunks.push(chunk);
      });
      response.once('aborted', () => fail(secureHttpError('INVALID_RESPONSE', 'response aborted')));
      response.once('error', fail);
      decoder?.once('error', (error: Error) => fail(secureHttpError('INVALID_RESPONSE', `Response decompression failed: ${error.message}`)));
      source.once('end', () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          status: response.statusCode ?? 0,
          headers: toHeaderRecord(response.headers),
          location,
          body: Buffer.concat(chunks).toString('utf8'),
          connectMs,
          tlsHandshakeMs,
          firstByteMs,
        });
      });
    });
    request.end(options.body);
  });
}

/**
 * Resolves every redirect hop, then connects the standard Node HTTP parser
 * directly to the approved address. Host, SNI, and certificate validation stay
 * bound to the original hostname rather than the pinned IP.
 */
export async function secureFetch(rawUrl: string, options: SecureFetchOptions = {}): Promise<SecureFetchResult> {
  const startedAt = Date.now();
  if (options.signal?.aborted) {
    const reason = options.signal.reason;
    const detail = reason instanceof Error ? reason.message : reason === undefined ? 'request aborted' : String(reason);
    return {
      status: 0, headers: {}, body: '', requestedUrl: rawUrl, resolvedUrl: rawUrl, redirected: false, redirectCount: 0,
      error: detail, errorCode: 'REQUEST_ABORTED',
      timing: { dnsLookupMs: 0, connectMs: 0, tlsHandshakeMs: 0, firstByteMs: 0, totalMs: Date.now() - startedAt },
    };
  }
  const timeout = options.timeout ?? 30_000;
  const deadlineAt = startedAt + timeout;
  const resolver = options.dnsResolver ?? defaultDnsResolver;
  const base = (resolvedUrl = rawUrl): SecureFetchResult => ({
    status: 0, headers: {}, body: '', requestedUrl: rawUrl, resolvedUrl, redirected: false, redirectCount: 0, error: null,
    timing: { dnsLookupMs: 0, connectMs: 0, tlsHandshakeMs: 0, firstByteMs: 0, totalMs: 0 },
  });
  let currentUrl = rawUrl;
  let headers = options.headers ?? {};
  let method = options.method ?? 'GET';
  let body = options.body;
  let redirectCount = 0;
  let dnsLookupMs = 0;
  let connectMs = 0;
  let tlsHandshakeMs = 0;
  let firstByteMs = 0;
  try {
    while (true) {
      const remaining = deadlineAt - Date.now();
      if (remaining <= 0) throw secureHttpError('RESPONSE_TIMEOUT', `total timeout after ${timeout}ms`);
      const parsed = parseSecureUrl(currentUrl, options.testOnlyAllowedPorts ?? ALLOWED_PORTS);
      if (!parsed.ok) throw secureHttpError('UNSAFE_URL', parsed.error);
      const dnsStartedAt = Date.now();
      const resolution = await awaitWithAbort(
        resolveAndClassify(parsed.url.dnsHostname, options.allowPrivate ?? false, resolver),
        options.signal,
      );
      dnsLookupMs += Date.now() - dnsStartedAt;
      if (!resolution.ok) throw secureHttpError('PRIVATE_ADDRESS_FORBIDDEN', resolution.error);
      let target = resolution.addresses[0];
      const requestHeaders = validateRequestHeaders(headers);
      requestHeaders.host = getHostHeader(parsed.url.dnsHostname, parsed.url.port);
      if (!requestHeaders['user-agent']) requestHeaders['user-agent'] = options.userAgent ?? 'Mozilla/5.0 (compatible; LS-Toolkit/1.0)';
      requestHeaders.accept ??= '*/*';
      requestHeaders['accept-encoding'] ??= 'identity';
      const requestTarget = (address: string): PinnedRequestTarget => ({
        protocol: parsed.url.protocol,
        hostname: parsed.url.dnsHostname,
        port: parsed.url.port,
        path: parsed.url.path,
        address,
      });
      const requestPinned = (address: string): Promise<PinnedResponse> => options.testOnlyPinnedRequest
        ? options.testOnlyPinnedRequest(requestTarget(address))
        : pinnedRequest(requestTarget(address), {
          method,
          headers: requestHeaders,
          body,
          timeout: Math.max(1, deadlineAt - Date.now()),
          connectTimeout: Math.min(options.connectTimeout ?? 10_000, Math.max(1, deadlineAt - Date.now())),
          idleTimeout: options.idleTimeout ?? 10_000,
          maxBodyBytes: options.maxBodyBytes ?? 50 * 1024 * 1024,
          signal: options.signal,
          testOnlyCa: options.testOnlyCa,
        });
      let response: PinnedResponse;
      try {
        response = await requestPinned(target.address);
      } catch (primaryError) {
        // Some DNS/TUN tools map public hosts to 198.18.0.0/15 but do not forward every TLS origin.
        // ponytail: only retry after a transport failure from that exact compatibility range; all public-DNS answers still pass the normal SSRF policy and pinned TLS verification.
        if (!isProxyTunCompatibilityAddress(target.address) || !isCompatibilityTransportFailure(primaryError)) throw primaryError;
        const publicDnsStartedAt = Date.now();
        const publicResolution = await awaitWithAbort(
          resolveAndClassify(parsed.url.dnsHostname, false, options.publicDnsResolver ?? publicDohResolver),
          options.signal,
        );
        dnsLookupMs += Date.now() - publicDnsStartedAt;
        if (!publicResolution.ok) throw primaryError;
        const publicTarget = publicResolution.addresses[0];
        if (!isIpSafe(publicTarget.address, false) || isProxyTunCompatibilityAddress(publicTarget.address)) throw primaryError;
        target = publicTarget;
        response = await requestPinned(target.address);
      }
      connectMs += response.connectMs;
      tlsHandshakeMs += response.tlsHandshakeMs;
      firstByteMs += response.firstByteMs;
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        return { ...base(currentUrl), status: response.status, headers: response.headers, body: response.body, redirected: redirectCount > 0, redirectCount, error: null, timing: { dnsLookupMs, connectMs, tlsHandshakeMs, firstByteMs, totalMs: Date.now() - startedAt } };
      }
      if (!response.location) return { ...base(currentUrl), status: response.status, headers: response.headers, body: response.body, redirected: redirectCount > 0, redirectCount, error: null, timing: { dnsLookupMs, connectMs, tlsHandshakeMs, firstByteMs, totalMs: Date.now() - startedAt } };
      const maxRedirects = options.maxRedirects ?? 5;
      if (hasReachedRedirectLimit(redirectCount, maxRedirects)) throw secureHttpError('REDIRECT_LIMIT_EXCEEDED', `Too many redirects (max ${maxRedirects})`);
      const nextUrl = new URL(response.location, currentUrl).toString();
      if (new URL(currentUrl).protocol === 'https:' && new URL(nextUrl).protocol === 'http:') {
        throw secureHttpError('REDIRECT_PROTOCOL_DOWNGRADE', 'HTTPS redirect to HTTP is not permitted');
      }
      if (getOriginOf(nextUrl) !== getOriginOf(currentUrl)) headers = stripSensitiveHeadersForCrossOriginRedirect(headers);
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET' && method !== 'HEAD')) {
        method = 'GET';
        body = undefined;
      }
      currentUrl = nextUrl;
      redirectCount++;
    }
  } catch (cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return { ...base(currentUrl), redirected: redirectCount > 0, redirectCount, error: error.message, errorCode: (error as Error & { code?: string }).code, timing: { dnsLookupMs, connectMs, tlsHandshakeMs, firstByteMs, totalMs: Date.now() - startedAt } };
  }
}
