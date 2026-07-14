/**
 * Lightweight hash-based router for Legado Source Toolkit.
 * No external dependencies — uses window.location.hash and hashchange.
 */

export const PAGES = [
  'dashboard',
  'upload',
  'inspect',
  'process',
  'results',
  'sources',
  'duplicates',
  'namecleaning',
  'urlnormalization',
  'consistency',
  'audit',
  'debug',
] as const;

export type Page = (typeof PAGES)[number];

/** Known page set for validation. */
const PAGE_SET = new Set<string>(PAGES);

/**
 * Convert a hash string to a Page.
 *
 * Rules:
 *   "#results" → "results"
 *   "" → "dashboard"
 *   "  #results  " → "results"  (trim whitespace)
 *   "#Results" → "dashboard"  (case-sensitive — must be lowercase)
 *   "#unknown" → "dashboard"
 *   null → "dashboard"
 */
export function parsePageHash(hash: string): Page {
  const raw = (hash ?? '').trim();

  // Strip leading #
  const name = raw.startsWith('#') ? raw.slice(1) : raw;

  if (PAGE_SET.has(name)) {
    return name as Page;
  }

  // Empty or unknown → dashboard
  return 'dashboard';
}

/** Convert a Page back to a URL hash string. */
export function pageToHash(page: Page): string {
  return `#${page}`;
}

/**
 * Navigate to a page.
 * - Updates window.location.hash
 * - Avoids duplicate history entry if already on the same page
 */
export function navigate(page: Page): void {
  const targetHash = pageToHash(page);
  if (window.location.hash !== targetHash) {
    window.location.hash = targetHash;
  }
}
