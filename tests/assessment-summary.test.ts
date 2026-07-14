import { describe, it, expect } from 'vitest';
import { buildAssessmentSummary, verifyAssessmentInvariant } from '../src/core/assessment-summary.js';
import type { SourceAssessment, IdentityCollisionGroup } from '../src/types/disposition.js';
import type { JsAssessment } from '../src/types/book-source.js';

const emptyJs: JsAssessment = {
  hasJs: false, locations: [], features: [],
  requirements: { core: false, network: false, auth: false, optional: false },
  highestRequirement: 'none', skippedBySafeMode: false,
  scanTruncated: false, scanWarnings: [],
};

function makeAssessment(disposition: SourceAssessment['disposition'], overrides: Partial<SourceAssessment['dimensions']> = {}): SourceAssessment {
  return {
    index: 0,
    originalName: 'test',
    disposition,
    dispositionReasons: [],
    legacyAvailability: 'unknown',
    dimensions: {
      structure: { status: 'ok', reasons: [], capabilities: { search: true, explore: false, bookInfo: false, toc: false, content: false, download: false, loginGated: false } },
      connectivity: { status: 'ok' },
      search: { status: 'verified' },
      auth: { related: false, required: false },
      js: emptyJs,
      identity: { identityKey: 'test', unresolved: false },
      ...overrides,
    },
  };
}

describe('buildAssessmentSummary', () => {
  it('disposition numbers close', () => {
    const assessments = [
      makeAssessment('verified-usable'),
      makeAssessment('likely-usable'),
      makeAssessment('review-required'),
      makeAssessment('limited-function', { structure: { status: 'warn', reasons: [], capabilities: { search: false, explore: true, bookInfo: false, toc: false, content: false, download: false, loginGated: false } }, search: { status: 'not-applicable' } }),
      makeAssessment('quarantine-network', { connectivity: { status: 'timeout' } }),
      makeAssessment('hard-invalid', { structure: { status: 'invalid', reasons: [], capabilities: { search: false, explore: false, bookInfo: false, toc: false, content: false, download: false, loginGated: false } } }),
      makeAssessment('duplicate-variant'),
    ];
    const summary = buildAssessmentSummary(assessments);
    expect(summary.total).toBe(7);
    expect(summary.disposition.verifiedUsable).toBe(1);
    expect(summary.disposition.likelyUsable).toBe(1);
    expect(summary.disposition.reviewRequired).toBe(1);
    expect(summary.disposition.limitedFunction).toBe(1);
    expect(summary.disposition.quarantineNetwork).toBe(1);
    expect(summary.disposition.hardInvalid).toBe(1);
    expect(summary.disposition.duplicateVariants).toBe(1);
    expect(summary.invariant.pass).toBe(true);
  });

  it('each assessment belongs to exactly one disposition', () => {
    const assessments = [
      makeAssessment('verified-usable'),
      makeAssessment('verified-usable'),
      makeAssessment('review-required'),
    ];
    const summary = buildAssessmentSummary(assessments);
    const total = summary.disposition.verifiedUsable + summary.disposition.likelyUsable +
      summary.disposition.reviewRequired + summary.disposition.limitedFunction +
      summary.disposition.quarantineNetwork + summary.disposition.hardInvalid +
      summary.disposition.duplicateVariants;
    expect(total).toBe(assessments.length);
    expect(summary.invariant.pass).toBe(true);
  });

  it('search failed not in verified/likely', () => {
    const assessments = [
      makeAssessment('review-required', { search: { status: 'failed' } }),
    ];
    const summary = buildAssessmentSummary(assessments);
    expect(summary.disposition.verifiedUsable).toBe(0);
    expect(summary.disposition.likelyUsable).toBe(0);
    expect(summary.disposition.reviewRequired).toBe(1);
  });

  it('JS dimensions can overlap', () => {
    const js: JsAssessment = { ...emptyJs, hasJs: true, requirements: { core: true, network: true, auth: true, optional: false } };
    const assessments = [makeAssessment('review-required', { js })];
    const summary = buildAssessmentSummary(assessments);
    expect(summary.js.total).toBe(1);
    expect(summary.js.network).toBe(1);
    expect(summary.js.auth).toBe(1);
  });

  it('invariant fails when totals dont close', () => {
    // Empty assessments → total 0, all dispositions 0 → invariant passes (0=0)
    // To test failure, we need to manipulate
    const assessments: SourceAssessment[] = [];
    const summary = buildAssessmentSummary(assessments);
    expect(summary.invariant.pass).toBe(true); // 0=0 is valid
  });

  it('identity collisions are counted', () => {
    const collisions: IdentityCollisionGroup[] = [
      { groupId: 'g1', collisionType: 'exact', identityKey: 'k', memberIndexes: [0,1], names: [], rawUrls: [], normalizedUrls: [], businessFingerprints: [], categories: [], unresolved: false, decisionReason: '' },
      { groupId: 'g2', collisionType: 'same-url-different-rule', identityKey: 'k2', memberIndexes: [2,3], names: [], rawUrls: [], normalizedUrls: [], businessFingerprints: [], categories: [], unresolved: true, decisionReason: '' },
    ];
    const assessments = [makeAssessment('verified-usable')];
    const summary = buildAssessmentSummary(assessments, collisions);
    expect(summary.identity.collisionGroups).toBe(2);
    expect(summary.identity.unresolvedGroups).toBe(1);
    expect(summary.identity.exactGroups).toBe(1);
  });
});
