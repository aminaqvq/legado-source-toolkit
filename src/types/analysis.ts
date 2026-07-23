import type {
  AvailabilityStatus,
  BatchValidationMode,
  CategoryLabel,
  ClassificationConfidence,
  ConnectivityStatus,
  DedupeLevel,
  GroupMode,
  JsAssessment,
  NameMode,
  SearchStatus,
  UrlStatus,
  ValidationStatus,
} from './book-source.js';
import type { OutputScope, SourceValidationAssessment, ValidationSnapshot } from '../core/validation-retention.js';
import type { ExportProfile, ExportProfileInput, ExportRunManifest } from '../core/snapshot-reexport.js';

export interface ClassificationSignal {
  fromType: string | null;
  fromName: string[];
  fromGroup: string | null;
  fromRules: string[];
  finalCategory: CategoryLabel;
  confidence: ClassificationConfidence;
  conflictTags: string[];
}

export interface TransformationEvent {
  id: string;
  /** Stable source fingerprint; events remain attributable after array reordering. */
  sourceId?: string;
  sourceIndex: number;
  stage: 'filter' | 'name-clean' | 'url-normalize' | 'classify' | 'validate' | 'score' | 'dedupe' | 'manual-decision' | 'display-name';
  ruleId: string;
  category: string;
  field?: string;
  before?: unknown;
  after?: unknown;
  matchedText?: string;
  reason: string;
  confidence?: number;
  reversible: boolean;
  metadata?: Record<string, unknown>;
}

export interface SourceAnalysis {
  index: number;
  originalName: string;
  /** Stable source identity for safe decision replay. */
  sourceFingerprint?: string;
  /** Basic name is never decorated and is the source for dedupe key generation. */
  baseCleanName?: string;
  /** Stable name used only for dedupe; never includes display decorations. */
  dedupeKeyName?: string;
  /** Display/export name; quality stars may be appended here only. */
  displayName?: string;
  cleanedName: string;
  cleanNameSteps: CleanNameStep[];
  nameCleaning?: import('../core/name-cleaning/types.js').NameCleaningResult;
  /** Optional for compatibility with legacy callers; new analyses always initialize it. */
  transformations?: TransformationEvent[];
  originalGroup: string;
  finalGroup: string;
  groupChangeReason: string;
  inferredGroup: CategoryLabel;
  originalType: number;
  originalUrl: string;
  normalizedUrl: string | null;
  normalizedHost: string | null;
  urlStatus: UrlStatus;
  urlWarnings: string[];
  validationStatus: ValidationStatus;
  validationReason: string[];
  connectivityStatus: ConnectivityStatus;
  connectivityDetail: string;
  measuredRespondTime: number | null;
  searchStatus: SearchStatus;
  searchDetail: string;
  headerStatus: 'none' | 'parsed' | 'invalid';
  loginRelated: boolean;
  loginStatus: 'none' | 'loginRelated' | 'needsLogin' | 'loginMaybeRequired';
  ruleVerifySearchStatus?: string;
  ruleVerifySearchDetail?: string;
  ruleVerifySearchResultCount?: number;
  ruleVerifyBookInfoStatus?: string;
  ruleVerifyBookInfoDetail?: string;
  ruleVerifyTocStatus?: string;
  ruleVerifyTocDetail?: string;
  ruleVerifyTocResultCount?: number;
  ruleVerifyContentStatus?: string;
  ruleVerifyContentDetail?: string;
  ruleVerificationPassed?: boolean;
  ruleVerificationSummary?: string;
  ruleVerificationDuration?: number;
  batchValidationMode?: BatchValidationMode;
  batchValidationStatus?: string;
  batchFailureReasons: string[];
  batchWarnings: string[];
  batchSuggestions: string[];
  batchDurationMs?: number;
  firstFailureStage?: string;
  availability: AvailabilityStatus;
  /** Immutable validation fact; export scope must never change this assessment. */
  validationAssessment?: SourceValidationAssessment;
  /** Derived export choice for the selected output scope; separate from filters and dedupe. */
  exportIncluded?: boolean;
  duplicateKey: string;
  duplicateGroupId: number | null;
  /** Snapshot after input, dead-source, and URL filters. Never restore a false value. */
  preFilterKept?: boolean;
  kept: boolean;
  removedReason: string | null;
  score: number;
  scoreBreakdown: Record<string, number>;
  classificationConfidence: ClassificationConfidence;
  classificationTags: string[];
  classificationSignals: ClassificationSignal;
  warnings: string[];
  risks: string[];
  processedAt: string;
  js: JsAssessment;
}

export interface CleanNameStep {
  reason: string;
  from: string;
  to: string;
}

export interface FieldDiffSummary {
  typeConflict: boolean;
  categoryConflict: boolean;
  ruleDifferences: string[];
  freshnessComparison: string;
  respondTimeComparison: string;
  whyKept: string;
  whyRemoved: string;
}

export interface DuplicateGroup {
  groupId: number;
  groupKey: string;
  /** Stable duplicate-group identity for safe decision replay. */
  groupFingerprint?: string;
  keptIndex: number;
  removedIndices: number[];
  reason: string;
  scoreBreakdown: Record<string, number>;
  keptName?: string;
  removedNames?: string[];
  scoreDiffs?: number[];
  fieldDiffSummaries?: FieldDiffSummary[];
}

export interface ZoneStats {
  total: number;
  categoryCounts: Record<string, number>;
  availabilityCounts: Record<string, number>;
  typeCounts: Record<string, number>;
}

export interface ProcessSummary {
  generatedAt: string;
  input: ZoneStats & { averageRespondTime: number };
  output: ZoneStats & { averageRespondTime: number; measuredAverageRespondTime: number | null };
  validationRetention?: {
    outputScope: OutputScope;
    snapshotId: string;
    snapshotCreatedAt: string;
    verified: number;
    complexUnverified: number;
    unknown: number;
    hardInvalid: number;
    exportCount: number;
    scopeExcludedCount: number;
  };
  removed: { duplicateCount: number; unavailableCount: number; riskyCount: number };
  validation: { okCount: number; warnCount: number; invalidCount: number };
  batchValidation?: BatchValidationSummary;
}

export interface ProcessReport {
  summary: ProcessSummary;
  validationSnapshot?: ValidationSnapshot;
  /** Present only for the ordinary Web snapshot-v2 pipeline. */
  initialExport?: { profile: ExportProfile; manifest: ExportRunManifest };
  sources: SourceAnalysis[];
  duplicates: DuplicateGroup[];
}

export interface BatchValidationSummary {
  total: number;
  pass: number;
  partialPass: number;
  fail: number;
  blocked: number;
  needsLogin: number;
  unsupported: number;
  risky: number;
  unknown: number;
  byFailureReason: Record<string, number>;
  byHost: Record<string, number>;
  byGroup: Record<string, number>;
  bySourceType: Record<string, number>;
}

export interface NameDecision {
  sourceIndex: number;
  selectedName: string;
  selectedMode: 'original' | 'cautious' | 'standard' | 'pure' | 'manual';
  reason: string;
  sourceFingerprint?: string;
}

export interface DedupeDecision {
  groupId: number;
  retainedIndices: number[];
  notDuplicate?: boolean;
  reason: string;
  groupFingerprint?: string;
}

export interface ProcessOptions {
  inputPath: string;
  /** Additional input files to merge and dedupe across (used with inputPath) */
  inputPaths?: string[];
  outDir: string;
  online: boolean;
  dedupeLevel: DedupeLevel;
  groupMode: GroupMode;
  nameMode: NameMode;
  concurrency: number;
  timeout: number;
  retry: number;
  dryRun: boolean;
  writeMeta: boolean;
  outputFormat: 'pretty' | 'minified';
  keepDisabled: boolean;
  onlyEnabled: boolean;
  filterDead?: boolean;
  includeNonHttp: boolean;
  keepLatinWhenNeeded: boolean;
  allowRiskyDedupe: boolean;
  /** Simple-panel keep-all retains identity variants; legacy behavior remains unchanged. */
  keepDuplicateVariants?: boolean;
  /** New retention policy. When absent, legacy include booleans are mapped centrally. */
  outputScope?: OutputScope;
  includeUnknown: boolean;
  includeComplex: boolean;
  includeUnavailable: boolean;
  writeNormalizedUrl: boolean;
  strict: boolean;
  validateMode?: BatchValidationMode;
  batchConcurrency?: number;
  appendQualityStars?: boolean;
  /** Web-only draft. Its presence selects the snapshot-v2 export boundary. */
  initialExportProfile?: ExportProfileInput;
  nameDecisions?: NameDecision[];
  dedupeDecisions?: DedupeDecision[];
  onPhaseChange?: (phase: string) => void;
  onLog?: (message: string) => void;
  onProgress?: (label: 'connectivity' | 'search' | 'batch', done: number, total: number) => void;
  /** Lifecycle-only callbacks used by the local job store; they do not alter validation facts. */
  onSourceTotal?: (total: number) => void;
  onSourceComplete?: (sourceId: string) => void;
  onArtifacts?: (artifacts: { snapshotAvailable?: boolean; reportAvailable?: boolean; exportAvailable?: boolean; outputCommitted?: boolean }) => void;
  /** Cooperative cancellation prevents later phases and output commits; in-flight network work may finish first. */
  shouldCancel?: () => boolean;
}
