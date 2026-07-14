import type { BookSource } from '../types/book-source.js';
import type { SourceAnalysis } from '../types/analysis.js';
import type {
  SourceAssessment, SourceAssessmentDimensions, SourceDisposition,
  StructureDimension, ConnectivityDimension, SearchDimension,
  AuthDimension, IdentityDimension, SourceCapabilities,
  IdentityCollisionGroup, IdentityCollisionType,
} from '../types/disposition.js';
import { emptyCapabilities } from '../types/disposition.js';

// ═══════════════════════════════════════════════════════
// Pass 1: buildIndependentAssessment (no collision context)
// ═══════════════════════════════════════════════════════

export function buildIndependentAssessment(
  source: BookSource,
  analysis: SourceAnalysis,
): SourceAssessment {
  const dimensions = buildDimensions(source, analysis);
  // Pass 1: identity starts collision-free
  dimensions.identity = {
    identityKey: buildIdentity(source, analysis).identityKey,
    unresolved: false,
  };

  return {
    index: analysis.index,
    originalName: analysis.originalName,
    dimensions,
    disposition: 'review-required' as SourceDisposition, // placeholder, replaced in Pass 3
    dispositionReasons: ['Placeholder — finalize in Pass 3'],
    legacyAvailability: analysis.availability,
  };
}

function buildDimensions(source: BookSource, analysis: SourceAnalysis): SourceAssessmentDimensions {
  return {
    structure: buildStructure(analysis),
    connectivity: buildConnectivity(analysis),
    search: buildSearch(analysis),
    auth: buildAuth(analysis),
    js: analysis.js || {
      hasJs: false, locations: [], features: [],
      requirements: { core: false, network: false, auth: false, optional: false },
      highestRequirement: 'none', skippedBySafeMode: false,
      scanTruncated: false, scanWarnings: [],
    },
    identity: buildIdentity(source, analysis),
  };
}

// ── Structure ──

function buildStructure(analysis: SourceAnalysis): StructureDimension {
  const isInvalid = analysis.validationStatus === 'STRUCTURE_INVALID';
  const isWarn = analysis.validationStatus === 'STRUCTURE_WARN';
  const capabilities = inferCapabilities(analysis);

  const hasAnyCapability = Object.values(capabilities).some(v => v === true);

  if (isInvalid && !hasAnyCapability) {
    return { status: 'invalid', reasons: analysis.validationReason, capabilities };
  }
  if (isInvalid && hasAnyCapability) {
    return { status: 'warn', reasons: analysis.validationReason, capabilities };
  }
  if (isWarn) return { status: 'warn', reasons: analysis.validationReason, capabilities };
  return { status: 'ok', reasons: [], capabilities };
}

function inferCapabilities(analysis: SourceAnalysis): SourceCapabilities {
  const caps = emptyCapabilities();
  // Derive from analysis statuses — the source record would need source object
  // Simplified version: derive from validation + search status
  if (analysis.searchStatus !== 'NOT_CHECKED' && analysis.searchStatus !== 'SEARCH_UNVERIFIED') caps.search = true;
  // Add more capability inference as needed
  return caps;
}

// ── Connectivity ──

function buildConnectivity(analysis: SourceAnalysis): ConnectivityDimension {
  const map: Record<string, ConnectivityDimension['status']> = {
    'CONNECT_OK': 'ok', 'CONNECT_ERROR': 'error', 'CONNECT_TIMEOUT': 'timeout',
    'CONNECT_FORBIDDEN': 'forbidden', 'CONNECT_DEAD': 'dead',
    'NON_HTTP_SOURCE': 'non-http', 'NOT_CHECKED': 'not-tested',
  };
  return { status: map[analysis.connectivityStatus] || 'not-tested', evidence: analysis.connectivityDetail ? [analysis.connectivityDetail] : undefined };
}

// ── Search ──

function buildSearch(analysis: SourceAnalysis): SearchDimension {
  if (analysis.searchStatus === 'SEARCH_FAILED') {
    return { status: 'failed', reason: analysis.searchDetail || 'Search failed' };
  }
  const map: Record<string, SearchDimension['status']> = {
    'SEARCH_HTTP_OK': 'verified', 'SEARCH_PARSE_OK': 'verified',
    'SEARCH_RULE_LIKELY_OK': 'likely',
    'SEARCH_UNVERIFIED': 'unverified',
    'SEARCH_COMPLEX_JS_SKIPPED': 'skipped-js',
    'SEARCH_SKIPPED_JS': 'skipped-js',
    'SEARCH_SKIPPED_NON_HTTP': 'skipped-js',
    'SEARCH_TEMPLATE_COMPLEX': 'skipped-js',
    'NOT_CHECKED': 'not-applicable',
  };
  return { status: map[analysis.searchStatus] || 'unverified' };
}

// ── Auth ──

function buildAuth(analysis: SourceAnalysis): AuthDimension {
  return { related: analysis.loginRelated || analysis.loginStatus !== 'none', required: analysis.loginStatus === 'needsLogin' };
}

// ── Identity (Pass 1: no collision info) ──

function buildIdentity(source: BookSource, analysis: SourceAnalysis): IdentityDimension {
  const url = (source.bookSourceUrl || analysis.originalUrl || '').trim().toLowerCase();
  const identityKey = url || source.bookSourceName || String(analysis.index);
  return { identityKey, unresolved: false };
}

// ═══════════════════════════════════════════════════════
// Pass 2 helper: indexCollisionMembers
// ═══════════════════════════════════════════════════════

export function indexCollisionMembers(
  collisions: IdentityCollisionGroup[],
): Map<number, { groupId: string; collisionType: IdentityCollisionType; unresolved: boolean }> {
  const map = new Map<number, { groupId: string; collisionType: IdentityCollisionType; unresolved: boolean }>();
  for (const g of collisions) {
    for (const idx of g.memberIndexes) {
      map.set(idx, { groupId: g.groupId, collisionType: g.collisionType, unresolved: g.unresolved });
    }
  }
  return map;
}

// ═══════════════════════════════════════════════════════
// Pass 3: finalizeAssessmentWithIdentity
// ═══════════════════════════════════════════════════════

export function finalizeAssessmentWithIdentity(
  assessment: SourceAssessment,
  collisionInfo?: { groupId: string; collisionType: IdentityCollisionType; unresolved: boolean },
): SourceAssessment {
  // Update identity dimension with collision info
  if (collisionInfo) {
    assessment.dimensions.identity.collisionGroupId = collisionInfo.groupId;
    assessment.dimensions.identity.collisionType = collisionInfo.collisionType;
    assessment.dimensions.identity.unresolved = collisionInfo.unresolved;
  }

  // Compute final disposition from dimensions
  const { disposition, reasons } = computeDisposition(assessment.dimensions);
  assessment.disposition = disposition;
  assessment.dispositionReasons = reasons;

  return assessment;
}

// ═══════════════════════════════════════════════════════
// computeDisposition (pure function, only reads dimensions)
// ═══════════════════════════════════════════════════════

export function computeDisposition(
  dimensions: SourceAssessmentDimensions,
): { disposition: SourceDisposition; reasons: string[] } {
  const reasons: string[] = [];

  // Priority 1: hard-invalid
  if (dimensions.structure.status === 'invalid') {
    const hasAnyCap = Object.values(dimensions.structure.capabilities).some(v => v === true);
    if (!hasAnyCap) {
      reasons.push('STRUCTURE_INVALID with no capabilities');
      return { disposition: 'hard-invalid', reasons };
    }
  }

  // Priority 2: duplicate-variant (only if unresolved)
  if (dimensions.identity.unresolved) {
    reasons.push('Unresolved identity collision');
    return { disposition: 'duplicate-variant', reasons };
  }

  // Priority 3: quarantine-network
  const netStatus = dimensions.connectivity.status;
  if (netStatus === 'timeout' || netStatus === 'error' || netStatus === 'forbidden' || netStatus === 'dead') {
    reasons.push(`Connectivity: ${netStatus}`);
    return { disposition: 'quarantine-network', reasons };
  }

  // Priority 4: review-required
  if (dimensions.search.status === 'failed') {
    reasons.push('SEARCH_FAILED');
    return { disposition: 'review-required', reasons };
  }
  if (dimensions.js.skippedBySafeMode || dimensions.js.highestRequirement === 'core') {
    reasons.push('Core JS skipped or unverified');
    return { disposition: 'review-required', reasons };
  }
  if (dimensions.js.highestRequirement === 'network' && dimensions.search.status === 'skipped-js') {
    reasons.push('Network JS skipped');
    return { disposition: 'review-required', reasons };
  }
  if (dimensions.auth.required) {
    reasons.push('Login required');
    return { disposition: 'review-required', reasons };
  }

  // Priority 5: limited-function
  const caps = dimensions.structure.capabilities;
  const hasLimited = (caps.explore || caps.download || (!caps.search && !caps.toc && !caps.content) || (caps.bookInfo && !caps.search));
  const hasFull = caps.search && caps.toc && caps.content;
  if (!hasFull && hasLimited) {
    reasons.push('Limited function');
    return { disposition: 'limited-function', reasons };
  }
  if (dimensions.structure.status === 'warn' && !hasFull) {
    reasons.push('Structure warnings with limited capability');
    return { disposition: 'limited-function', reasons };
  }

  // Priority 6: verified-usable
  if (dimensions.search.status === 'verified' && dimensions.connectivity.status === 'ok' && dimensions.structure.status !== 'invalid') {
    reasons.push('Search verified, connectivity OK');
    return { disposition: 'verified-usable', reasons };
  }

  // Priority 7: likely-usable
  if (dimensions.connectivity.status === 'ok' && dimensions.structure.status !== 'invalid' && (dimensions.search.status as string) !== 'failed') {
    reasons.push('Structure OK, connectivity OK, search unverified');
    return { disposition: 'likely-usable', reasons };
  }

  // Fallback
  reasons.push('No specific disposition rule matched');
  return { disposition: 'review-required', reasons };
}
