import type { SourceAssessment, AssessmentSummary, AssessmentDispositionCounts } from '../types/disposition.js';
import type { IdentityCollisionGroup, SourceDisposition } from '../types/disposition.js';

const DISPOSITION_MAP: Record<SourceDisposition, keyof AssessmentDispositionCounts> = {
  'verified-usable': 'verifiedUsable',
  'likely-usable': 'likelyUsable',
  'review-required': 'reviewRequired',
  'limited-function': 'limitedFunction',
  'quarantine-network': 'quarantineNetwork',
  'hard-invalid': 'hardInvalid',
  'duplicate-variant': 'duplicateVariants',
};

/**
 * Build a unified AssessmentSummary from individual SourceAssessment objects.
 * This is the single source of truth for all report numbers.
 * summary.json, Pre-Flight, CSV, and consistency must all use this.
 */
export function buildAssessmentSummary(
  assessments: SourceAssessment[],
  collisionGroups: IdentityCollisionGroup[] = [],
): AssessmentSummary {
  const disposition: AssessmentDispositionCounts = {
    verifiedUsable: 0, likelyUsable: 0, reviewRequired: 0,
    limitedFunction: 0, quarantineNetwork: 0, hardInvalid: 0, duplicateVariants: 0,
  };
  const connectivity = { ok: 0, error: 0, timeout: 0, forbidden: 0, dead: 0, nonHttp: 0, notTested: 0 };
  const search = { verified: 0, likely: 0, failed: 0, unverified: 0, skippedJs: 0, notApplicable: 0 };
  const js = { total: 0, search: 0, explore: 0, bookInfo: 0, toc: 0, content: 0, network: 0, auth: 0, optional: 0, skipped: 0, truncated: 0 };
  const caps = { full: 0, search: 0, explore: 0, bookInfo: 0, toc: 0, content: 0, download: 0 };
  let nonHttpIds = 0;

  for (const a of assessments) {
    const d = a.disposition as SourceDisposition;
    const key = DISPOSITION_MAP[d];
    if (key) disposition[key]++;

    const cs = a.dimensions.connectivity.status;
    if (cs in connectivity) connectivity[cs as keyof typeof connectivity]++;

    const ss = a.dimensions.search.status;
    const searchKey = ss === 'verified' ? 'verified' : ss === 'likely' ? 'likely' : ss === 'failed' ? 'failed' : ss === 'unverified' ? 'unverified' : ss === 'skipped-js' ? 'skippedJs' : 'notApplicable';
    search[searchKey as keyof typeof search]++;

    if (a.dimensions.js.hasJs) js.total++;
    if (a.dimensions.js.requirements.core) js.search++;
    if (a.dimensions.js.requirements.network) js.network++;
    if (a.dimensions.js.requirements.auth) js.auth++;
    if (a.dimensions.js.requirements.optional) js.optional++;
    if (a.dimensions.js.skippedBySafeMode) js.skipped++;
    if (a.dimensions.js.scanTruncated) js.truncated++;

    const c = a.dimensions.structure.capabilities;
    if (c.search) caps.search++;
    if (c.explore) caps.explore++;
    if (c.bookInfo) caps.bookInfo++;
    if (c.toc) caps.toc++;
    if (c.content) caps.content++;
    if (c.download) caps.download++;
    if (c.search && c.toc && c.content) caps.full++;

    if (a.dimensions.connectivity.status === 'non-http') nonHttpIds++;
  }

  const identity = {
    collisionGroups: collisionGroups.length,
    collisionMembers: collisionGroups.reduce((s, g) => s + g.memberIndexes.length, 0),
    unresolvedGroups: collisionGroups.filter(g => g.unresolved).length,
    exactGroups: collisionGroups.filter(g => g.collisionType === 'exact').length,
    variantGroups: collisionGroups.filter(g => g.collisionType !== 'exact').length,
  };

  const totalDisposition = disposition.verifiedUsable + disposition.likelyUsable +
    disposition.reviewRequired + disposition.limitedFunction +
    disposition.quarantineNetwork + disposition.hardInvalid + disposition.duplicateVariants;
  const invariantPass = totalDisposition === assessments.length;

  return {
    total: assessments.length,
    disposition,
    connectivity,
    search,
    js,
    identity,
    capabilities: caps,
    nonHttpIdentifiers: nonHttpIds,
    invariant: {
      pass: invariantPass,
      actual: totalDisposition,
      expected: assessments.length,
      reason: invariantPass ? undefined : `Disposition totals (${totalDisposition}) != total assessments (${assessments.length})`,
    },
  };
}
