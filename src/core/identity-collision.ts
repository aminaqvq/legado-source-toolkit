import type { BookSource } from '../types/book-source.js';
import type { SourceAnalysis } from '../types/analysis.js';
import type { IdentityCollisionGroup, IdentityCollisionType } from '../types/disposition.js';
import { buildCanonicalFingerprint } from './consistency.js';

/**
 * Normalize a URL for identity comparison.
 * Conservative — does not over-normalize.
 */
export function normalizeIdentityUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;

  // Non-HTTP: preserve as-is (including emoji, app IDs)
  if (!/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  try {
    const u = new URL(trimmed);
    // Preserve scheme but lowercase
    u.protocol = u.protocol.toLowerCase();
    // Lowercase hostname
    u.hostname = u.hostname.toLowerCase();
    // Remove default ports
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
      u.port = '';
    }
    // Remove fragment
    u.hash = '';
    // Normalize root path
    if (u.pathname === '' || u.pathname === '/') u.pathname = '/';
    // Keep query string as-is (no sort)
    return u.toString().replace(/\/(\?|$)/, '$1');
  } catch {
    return trimmed;
  }
}

export interface IdentityCollisionResult {
  groups: IdentityCollisionGroup[];
}

/**
 * Analyze identity collisions across all sources.
 * Runs independently of dedupe level.
 */
export function analyzeIdentityCollisions(
  sources: BookSource[],
  analyses: SourceAnalysis[],
): IdentityCollisionResult {
  const groups: IdentityCollisionGroup[] = [];
  let groupCounter = 0;

  // ── Step 1: Build identity map ──
  // Group by normalized URL
  const byIdentity = new Map<string, number[]>();

  for (let i = 0; i < sources.length; i++) {
    const url = sources[i].bookSourceUrl || analyses[i]?.originalUrl || '';
    const normUrl = normalizeIdentityUrl(url);
    const key = normUrl || `non-http:${i}`;

    if (!byIdentity.has(key)) byIdentity.set(key, []);
    byIdentity.get(key)!.push(i);
  }

  // ── Step 2: Analyze each group ──
  for (const [identityKey, members] of byIdentity) {
    if (members.length < 2) continue;

    const names = members.map(i => sources[i]?.bookSourceName || '');
    const rawUrls = members.map(i => sources[i]?.bookSourceUrl || '');
    const normalizedUrls = members.map(i => normalizeIdentityUrl(sources[i]?.bookSourceUrl || ''));
    const fps = members.map(i => buildCanonicalFingerprint(sources[i]));
    const businessFingerprints = fps.map(f => f.ok ? f.fingerprint : 'INVALID_FP');
    const categories = members.map(i => analyses[i]?.inferredGroup || '');
    const uniqueFps = new Set(businessFingerprints);

    // Determine collision type
    let collisionType: IdentityCollisionType;
    const isNonHttp = normalizedUrls.some(u => u && !/^https?:\/\//i.test(u));
    const sameName = new Set(names).size === 1;
    const sameCategory = new Set(categories).size === 1;

    if (isNonHttp) {
      collisionType = 'non-http';
    } else if (uniqueFps.size === 1 && sameName && sameCategory) {
      collisionType = 'exact';
    } else if (uniqueFps.size > 1 && sameCategory) {
      collisionType = 'same-url-different-rule';
    } else if (!sameCategory) {
      collisionType = 'cross-category';
    } else if (!sameName) {
      collisionType = 'name-only';
    } else {
      collisionType = 'normalized-url-variant';
    }

    // Determine primary
    let recommendedPrimary: number | undefined;
    let unresolved = true;
    let decisionReason = '';

    if (collisionType === 'exact') {
      // Exact duplicates: pick the first one as primary
      recommendedPrimary = members[0];
      unresolved = false;
      decisionReason = 'Exact duplicate — first occurrence kept';
    } else {
      // Variants: leave unresolved
      decisionReason = `${collisionType} — multiple variants, no auto-selection`;
    }

    groups.push({
      groupId: `collision-${groupCounter++}`,
      collisionType,
      identityKey,
      memberIndexes: members,
      names,
      rawUrls,
      normalizedUrls,
      businessFingerprints,
      categories,
      recommendedPrimary,
      unresolved,
      decisionReason,
    });
  }

  return { groups };
}

/**
 * Compute identityKey for a single source.
 */
export function computeIdentityKey(source: BookSource, analysis: SourceAnalysis): string {
  const url = source.bookSourceUrl || analysis.originalUrl || '';
  return normalizeIdentityUrl(url) || source.bookSourceName || String(analysis.index);
}

// ═══════════════════════════════════════════════════════
// Collision report generation
// ═══════════════════════════════════════════════════════

export interface CollisionReportEnvelope {
  schemaVersion: string;
  generatedAt: string;
  groups: IdentityCollisionGroup[];
}

export function buildCollisionReport(groups: IdentityCollisionGroup[]): CollisionReportEnvelope {
  return { schemaVersion: '1.0', generatedAt: new Date().toISOString(), groups };
}

export function buildDuplicateVariantsReport(groups: IdentityCollisionGroup[]): CollisionReportEnvelope {
  // Only include groups where multiple variants exist (not exact resolved)
  const variantGroups = groups.filter(g => g.collisionType !== 'exact' || g.unresolved);
  return { schemaVersion: '1.0', generatedAt: new Date().toISOString(), groups: variantGroups };
}

export function generateCollisionCsv(groups: IdentityCollisionGroup[]): string {
  const header = 'groupId,collisionType,identityKey,memberCount,names,rawUrls,recommendedPrimary,unresolved,decisionReason';
  const rows = groups.map(g => {
    const fields = [
      g.groupId, g.collisionType, g.identityKey, String(g.memberIndexes.length),
      g.names.join('; '), g.rawUrls.join('; '),
      g.recommendedPrimary !== undefined ? String(g.recommendedPrimary) : '',
      String(g.unresolved), g.decisionReason,
    ];
    return fields.map(f => f.includes(',') ? `"${f.replace(/"/g, '""')}"` : f).join(',');
  });
  return [header, ...rows].join('\n');
}
