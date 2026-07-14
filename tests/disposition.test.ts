import { describe, it, expect } from 'vitest';
import { computeDisposition, buildIndependentAssessment, finalizeAssessmentWithIdentity, indexCollisionMembers } from '../src/core/assessment.js';
import type { SourceAssessmentDimensions } from '../src/types/disposition.js';
import type { JsAssessment } from '../src/types/book-source.js';

const emptyJs: JsAssessment = {
  hasJs: false, locations: [], features: [],
  requirements: { core: false, network: false, auth: false, optional: false },
  highestRequirement: 'none', skippedBySafeMode: false,
  scanTruncated: false, scanWarnings: [],
};

function makeDims(overrides: Partial<SourceAssessmentDimensions> = {}): SourceAssessmentDimensions {
  return {
    structure: { status: 'ok', reasons: [], capabilities: { search: true, explore: false, bookInfo: true, toc: true, content: true, download: false, loginGated: false } },
    connectivity: { status: 'ok' },
    search: { status: 'verified' },
    auth: { related: false, required: false },
    js: emptyJs,
    identity: { identityKey: 'test', unresolved: false },
    ...overrides,
  };
}

describe('computeDisposition', () => {
  it('SEARCH_FAILED → review-required (even if connectivity ok)', () => {
    const dims = makeDims({ search: { status: 'failed', reason: 'HTTP 404' } });
    const { disposition, reasons } = computeDisposition(dims);
    expect(disposition).toBe('review-required');
    expect(reasons).toContain('SEARCH_FAILED');
  });

  it('timeout → quarantine-network', () => {
    const dims = makeDims({ connectivity: { status: 'timeout' } });
    expect(computeDisposition(dims).disposition).toBe('quarantine-network');
  });

  it('forbidden + login related → quarantine-network (auth preserved)', () => {
    const dims = makeDims({ connectivity: { status: 'forbidden' }, auth: { related: true, required: false } });
    const r = computeDisposition(dims);
    expect(r.disposition).toBe('quarantine-network');
    expect(dims.auth.related).toBe(true);
  });

  it('explore-only → limited-function', () => {
    const dims = makeDims({ structure: { status: 'warn', reasons: [], capabilities: { search: false, explore: true, bookInfo: false, toc: false, content: false, download: false, loginGated: false } }, search: { status: 'not-applicable' } });
    const r = computeDisposition(dims);
    expect(r.disposition).toBe('limited-function');
    expect(r.reasons.some(r => r.toLowerCase().includes('limited'))).toBe(true);
  });

  it('content-only → limited-function', () => {
    const dims = makeDims({ structure: { status: 'warn', reasons: [], capabilities: { search: false, explore: false, bookInfo: false, toc: false, content: true, download: false, loginGated: false } }, search: { status: 'not-applicable' } });
    expect(computeDisposition(dims).disposition).toBe('limited-function');
  });

  it('search-only → limited-function', () => {
    const dims = makeDims({ structure: { status: 'warn', reasons: [], capabilities: { search: true, explore: false, bookInfo: false, toc: false, content: false, download: false, loginGated: false } } });
    expect(computeDisposition(dims).disposition).toBe('limited-function');
  });

  it('toc-only → limited-function', () => {
    const dims = makeDims({ structure: { status: 'warn', reasons: [], capabilities: { search: false, explore: false, bookInfo: false, toc: true, content: false, download: false, loginGated: false } }, search: { status: 'not-applicable' } });
    expect(computeDisposition(dims).disposition).toBe('limited-function');
  });

  it('verified search + connectivity ok → verified-usable', () => {
    const dims = makeDims();
    expect(computeDisposition(dims).disposition).toBe('verified-usable');
  });

  it('hard-invalid (no capabilities) → hard-invalid', () => {
    const dims = makeDims({ structure: { status: 'invalid', reasons: [], capabilities: { search: false, explore: false, bookInfo: false, toc: false, content: false, download: false, loginGated: false } } });
    expect(computeDisposition(dims).disposition).toBe('hard-invalid');
  });

  it('unresolved identity → duplicate-variant', () => {
    const dims = makeDims({ identity: { identityKey: 'test', unresolved: true, collisionGroupId: 'g1', collisionType: 'same-url-different-rule' } });
    expect(computeDisposition(dims).disposition).toBe('duplicate-variant');
  });

  it('name-only collision does NOT trigger duplicate-variant', () => {
    const dims = makeDims({ identity: { identityKey: 'test', unresolved: false } });
    expect(computeDisposition(dims).disposition).toBe('verified-usable');
  });

  it('exact resolved collision does NOT trigger duplicate-variant', () => {
    const dims = makeDims({ identity: { identityKey: 'test', unresolved: false, collisionType: 'exact', collisionGroupId: 'g1' } });
    expect(computeDisposition(dims).disposition).toBe('verified-usable');
  });

  it('hard-invalid + unresolved collision → hard-invalid', () => {
    const dims = makeDims({ structure: { status: 'invalid', reasons: [], capabilities: { search: false, explore: false, bookInfo: false, toc: false, content: false, download: false, loginGated: false } }, identity: { identityKey: 'test', unresolved: true } });
    expect(computeDisposition(dims).disposition).toBe('hard-invalid');
  });

  it('core JS skipped → review-required', () => {
    const coreJs: JsAssessment = { ...emptyJs, hasJs: true, highestRequirement: 'core', requirements: { ...emptyJs.requirements, core: true } };
    expect(computeDisposition(makeDims({ js: coreJs })).disposition).toBe('review-required');
  });

  it('network JS skipped → review-required', () => {
    const netJs: JsAssessment = { ...emptyJs, hasJs: true, highestRequirement: 'network', requirements: { ...emptyJs.requirements, network: true }, skippedBySafeMode: true };
    expect(computeDisposition(makeDims({ js: netJs, search: { status: 'skipped-js' } })).disposition).toBe('review-required');
  });

  it('auth required → review-required', () => {
    expect(computeDisposition(makeDims({ auth: { related: true, required: true } })).disposition).toBe('review-required');
  });

  it('connectivity ok + search unverified → likely-usable', () => {
    expect(computeDisposition(makeDims({ search: { status: 'unverified' } })).disposition).toBe('likely-usable');
  });

  it('SEARCH_FAILED never enters likely/verified', () => {
    const dims = makeDims({ search: { status: 'failed' } });
    const r = computeDisposition(dims);
    expect(r.disposition).not.toBe('likely-usable');
    expect(r.disposition).not.toBe('verified-usable');
  });
});

describe('3-pass pipeline integration', () => {
  it('buildIndependentAssessment + finalizeAssessmentWithIdentity', () => {
    // Simulate Pass 1
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const source = { bookSourceName: 'test', bookSourceUrl: 'https://x.com' } as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const analysis = { index: 0, originalName: 'test', availability: 'probably_usable', searchStatus: 'SEARCH_FAILED', searchDetail: 'timeout', validationStatus: 'STRUCTURE_OK', connectivityStatus: 'CONNECT_OK', loginRelated: false, loginStatus: 'none', js: emptyJs } as any;
    
    const independent = buildIndependentAssessment(source, analysis);
    expect(independent.disposition).toBe('review-required'); // placeholder
    expect(independent.dimensions.search.status).toBe('failed');
    
    // Pass 3: with collision info
    const collisionInfo = { groupId: 'g1', collisionType: 'same-url-different-rule' as const, unresolved: true };
    const finalized = finalizeAssessmentWithIdentity(independent, collisionInfo);
    expect(finalized.dimensions.identity.unresolved).toBe(true);
    expect(finalized.dimensions.identity.collisionGroupId).toBe('g1');
    
    // disposition should be computed from dimensions
    expect(finalized.disposition).toBe('duplicate-variant');
  });

  it('indexCollisionMembers maps correctly', () => {
    const groups = [
      { groupId: 'g1', collisionType: 'exact' as const, identityKey: 'k', memberIndexes: [0, 1], unresolved: false, names: [], rawUrls: [], normalizedUrls: [], businessFingerprints: [], categories: [], decisionReason: '' },
      { groupId: 'g2', collisionType: 'same-url-different-rule' as const, identityKey: 'k2', memberIndexes: [2, 3], unresolved: true, names: [], rawUrls: [], normalizedUrls: [], businessFingerprints: [], categories: [], decisionReason: '' },
    ];
    const map = indexCollisionMembers(groups);
    expect(map.get(0)?.groupId).toBe('g1');
    expect(map.get(0)?.unresolved).toBe(false);
    expect(map.get(2)?.unresolved).toBe(true);
    expect(map.get(3)?.collisionType).toBe('same-url-different-rule');
    expect(map.has(99)).toBe(false);
  });
});
