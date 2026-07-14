import type { JsAssessment } from './book-source.js';

// ── Identity ──

export type IdentityCollisionType =
  | 'exact'
  | 'normalized-url-variant'
  | 'same-url-different-rule'
  | 'cross-category'
  | 'name-only'
  | 'non-http';

export interface IdentityCollisionGroup {
  groupId: string;
  collisionType: IdentityCollisionType;
  identityKey: string;
  memberIndexes: number[];
  names: string[];
  rawUrls: string[];
  normalizedUrls: string[];
  businessFingerprints: string[];
  categories: string[];
  recommendedPrimary?: number;
  unresolved: boolean;
  decisionReason: string;
}

// ── Capabilities ──

export interface SourceCapabilities {
  search: boolean;
  explore: boolean;
  bookInfo: boolean;
  toc: boolean;
  content: boolean;
  download: boolean;
  loginGated: boolean;
}

export function emptyCapabilities(): SourceCapabilities {
  return { search: false, explore: false, bookInfo: false, toc: false, content: false, download: false, loginGated: false };
}

// ── Disposition ──

export type SourceDisposition =
  | 'verified-usable'
  | 'likely-usable'
  | 'review-required'
  | 'limited-function'
  | 'quarantine-network'
  | 'hard-invalid'
  | 'duplicate-variant';

// ── Orthogonal dimensions ──

export interface StructureDimension {
  status: 'ok' | 'warn' | 'invalid';
  reasons: string[];
  capabilities: SourceCapabilities;
}

export interface ConnectivityDimension {
  status: 'ok' | 'error' | 'timeout' | 'forbidden' | 'dead' | 'non-http' | 'not-tested';
  evidence?: string[];
}

export interface SearchDimension {
  status: 'verified' | 'likely' | 'failed' | 'unverified' | 'skipped-js' | 'not-applicable';
  reason?: string;
}

export interface AuthDimension {
  related: boolean;
  required: boolean;
}

export interface IdentityDimension {
  identityKey: string;
  normalizedUrl?: string;
  collisionGroupId?: string;
  collisionType?: IdentityCollisionType;
  unresolved: boolean;
}

// ── SourceAssessment ──

export interface SourceAssessmentDimensions {
  structure: StructureDimension;
  connectivity: ConnectivityDimension;
  search: SearchDimension;
  auth: AuthDimension;
  js: JsAssessment;
  identity: IdentityDimension;
}

export interface SourceAssessment {
  index: number;
  originalName: string;
  dimensions: SourceAssessmentDimensions;
  disposition: SourceDisposition;
  dispositionReasons: string[];
  legacyAvailability: string;
}

// ── AssessmentSummary ──

export interface AssessmentDispositionCounts {
  verifiedUsable: number;
  likelyUsable: number;
  reviewRequired: number;
  limitedFunction: number;
  quarantineNetwork: number;
  hardInvalid: number;
  duplicateVariants: number;
}

export interface AssessmentSummary {
  total: number;
  disposition: AssessmentDispositionCounts;
  connectivity: {
    ok: number; error: number; timeout: number; forbidden: number; dead: number; nonHttp: number; notTested: number;
  };
  search: {
    verified: number; likely: number; failed: number; unverified: number; skippedJs: number; notApplicable: number;
  };
  js: {
    total: number; search: number; explore: number; bookInfo: number; toc: number; content: number;
    network: number; auth: number; optional: number; skipped: number; truncated: number;
  };
  identity: {
    collisionGroups: number; collisionMembers: number; unresolvedGroups: number;
    exactGroups: number; variantGroups: number;
  };
  capabilities: {
    full: number; search: number; explore: number; bookInfo: number; toc: number; content: number; download: number;
  };
  nonHttpIdentifiers: number;
  invariant: {
    pass: boolean;
    actual: number;
    expected: number;
    reason?: string;
  };
}
