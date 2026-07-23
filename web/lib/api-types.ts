export interface ApiResponse<T> {
  success: boolean;
  data: T;
  error?: { code: string; message: string };
}

export interface HealthData {
  status: string;
  version: string;
}

export interface InspectData {
  total: number;
  typeCounts: Record<string, number>;
  topGroups: Record<string, number>;
  duplicateHostCount: number;
  nonHttpCount: number;
  complexJsCount: number;
  emojiCount: number;
}

export type CanonicalJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type CanonicalJobStage = 'queued' | 'reading-input' | 'parsing' | 'analyzing' | 'validating' | 'transforming' | 'deduplicating' | 'saving-snapshot' | 'writing-report' | 'exporting' | 'committing-output' | 'completed' | 'failed' | 'cancelled';

export interface JobProgressSnapshot {
  jobId: string;
  jobType: string;
  revision: number;
  status: CanonicalJobStatus;
  stage: CanonicalJobStage;
  overallPercent: number;
  stagePercent: number | null;
  completedSources: number;
  totalSources: number | null;
  stageCompleted: number | null;
  stageTotal: number | null;
  message: string;
  artifacts: { snapshotAvailable: boolean; reportAvailable: boolean; exportAvailable: boolean; outputCommitted: boolean };
  startedAt?: string;
  updatedAt: string;
  finishedAt?: string;
  failure?: { code: string; message: string; stage: CanonicalJobStage; retryable: boolean };
}

export interface JobStatus {
  id: string;
  status: CanonicalJobStatus;
  progress?: string;
  createdAt: string;
  completedAt?: string;
  result?: unknown;
  error?: string;
  errorCode?: string;
  errorDetails?: Record<string, unknown>;
  logs?: string[];
  phase?: string;
  completedPhases?: string[];
  totalProgress?: number;
  phaseProgress?: number;
  connProgress?: { done: number; total: number; percent: number };
  searchProgress?: { done: number; total: number; percent: number };
  batchProgress?: { done: number; total: number; percent: number };
  snapshotAvailable?: boolean;
  reportAvailable?: boolean;
  exportAvailable?: boolean;
  outputCommitted?: boolean;
  progressSnapshot?: JobProgressSnapshot;
  resultDir?: string;
  displayResultDir?: string;
  inputPath?: string;
}

export interface SimpleProcessRequest {
  inputPath: string;
  simpleOptions: {
    schemaVersion: 1;
    outputScope: 'verified-only' | 'recommended' | 'maximum';
    dedupeMode: 'keep-all' | 'same-url-best' | 'comprehensive-best';
    nameMode: 'cautious' | 'standard' | 'pure';
    groupingMode: 'preserve' | 'auto';
    resultName: string;
    advanced: {
      validationMode: 'reuse-snapshot' | 'revalidate';
      concurrency: 'auto' | 'stable' | 'fast';
      appendQualityStars: boolean;
    };
  };
}

/** Legacy API shape remains accepted for CLI and historical clients. */
export interface ProcessFormOptions {
  inputPath: string;
  inputPaths?: string[];
  outDir: string;
  outputScope?: 'verified-only' | 'recommended' | 'maximum';
  online: boolean;
  dedupeLevel: string;
  groupMode: string;
  nameMode: string;
  concurrency: number;
  timeout: number;
  dryRun: boolean;
  outputFormat: string;
  keepDisabled: boolean;
  onlyEnabled: boolean;
  includeNonHttp: boolean;
  keepLatinWhenNeeded: boolean;
  allowRiskyDedupe: boolean;
  includeUnknown: boolean;
  includeComplex: boolean;
  includeUnavailable: boolean;
  writeNormalizedUrl: boolean;
  strict: boolean;
  appendQualityStars: boolean;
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
  validationRetention?: { outputScope: 'verified-only' | 'recommended' | 'maximum'; snapshotId: string; snapshotCreatedAt: string; verified: number; complexUnverified: number; unknown: number; hardInvalid: number; exportCount: number; scopeExcludedCount: number };
  removed: { duplicateCount: number; unavailableCount: number; riskyCount: number };
  validation: { okCount: number; warnCount: number; invalidCount: number };
  batchValidation?: BatchValidationSummary;
}

export interface ConsistencyCheck {
  id: string;
  label: string;
  pass: boolean;
  count?: number;
  actual?: number;
  expected?: number;
  detail?: string;
}

export interface ConsistencyReport {
  pass: boolean;
  failures: string[];
  checks: ConsistencyCheck[];
  summary: { dirtyNamesInGroups: number; groupFieldMismatches: number; cleanedGroupsDiffs: number };
}

export interface DirtyNameItem {
  file: string;
  originalIndex: number;
  originalName: string;
  currentName: string;
  cleanedName: string;
  url: string;
  issueType: string;
  suggestion: string;
}

export interface GroupMismatchItem {
  file: string;
  expectedCategory: string;
  originalIndex: number;
  bookSourceName: string;
  currentBookSourceGroup: string;
  expectedBookSourceGroup: string;
  bookSourceUrl: string;
}

export interface DiffItem {
  originalIndex: number;
  cleanedName: string;
  groupName: string;
  cleanedGroup: string;
  groupGroup: string;
  cleanedUrl: string;
  groupUrl: string;
  groupFile: string;
}

export interface DuplicateGroup {
  groupId: number;
  groupKey: string;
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

export interface FieldDiffSummary {
  typeConflict: boolean;
  categoryConflict: boolean;
  ruleDifferences: string[];
  freshnessComparison: string;
  respondTimeComparison: string;
  whyKept: string;
  whyRemoved: string;
}

export interface IssuesData {
  consistency: ConsistencyReport | null;
  dirtyNames: DirtyNameItem[];
  groupMismatches: GroupMismatchItem[];
  cleanedGroupDiffs: DiffItem[];
  duplicateRisks: DuplicateGroup[];
  duplicates: DuplicateGroup[];
  structuralInvalid: unknown[];
  unavailable: unknown[];
  risky: unknown[];
}

export interface ClassificationSignal {
  fromType: string | null;
  fromName: string[];
  fromGroup: string | null;
  fromRules: string[];
  finalCategory: string;
  confidence: string;
  conflictTags: string[];
}

export interface CleanNameStep {
  reason: string;
  from: string;
  to: string;
}

export interface SourceAnalysisItem {
  index: number;
  originalName: string;
  sourceFingerprint?: string;
  baseCleanName?: string;
  displayName?: string;
  cleanedName: string;
  cleanNameSteps: CleanNameStep[];
  nameCleaning?: {
    selectedMode?: 'original' | 'cautious' | 'standard' | 'pure' | 'manual';
    needsReview?: boolean;
    warnings?: string[];
    candidates?: Array<{ mode: string; value: string }>;
    events?: Array<{ id: string; ruleId: string; matchedText: string; before: string; after: string; reason: string; codePoints?: Array<{ character: string; codePoint: string }> }>;
  };
  originalGroup: string;
  finalGroup: string;
  inferredGroup: string;
  originalType: number;
  originalUrl: string;
  normalizedUrl: string | null;
  normalizedHost: string | null;
  urlStatus: string;
  urlWarnings: string[];
  validationStatus: string;
  validationReason: string[];
  connectivityStatus: string;
  connectivityDetail: string;
  searchStatus: string;
  searchDetail: string;
  availability: string;
  preFilterKept?: boolean;
  kept: boolean;
  removedReason: string | null;
  score: number;
  scoreBreakdown: Record<string, number>;
  classificationConfidence: string;
  classificationTags: string[];
  classificationSignals: ClassificationSignal;
  warnings: string[];
  risks: string[];
}

export interface UploadResult {
  uploadId: string;
  path: string;
  name: string;
  size: number;
}

export interface UploadPreview {
  uploadId: string;
  fileName: string;
  path: string;
  count: number;
  limit: number;
  preview: Record<string, unknown>[];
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

export interface ResultsListEntry {
  name: string;
  path: string;
  summary?: ProcessSummary;
}

// ── Fetch URLs types ──

export interface FetchUrlItemResult {
  requestedUrl: string;
  attempted: boolean;
  success: boolean;
  redirected: boolean;
  redirectCount: number;
  resolvedUrl?: string;
  status?: number;
  contentType?: string | null;
  jsonOk: boolean;
  sourceCount: number;
  errorCode?: string;
  error?: string;
  errorDetails?: Record<string, unknown>;
}

export interface FetchUrlsSummary {
  inputCount: number;
  uniqueCount: number;
  attempted: number;
  succeeded: number;
  failed: number;
  rawSourceCount: number;
  mergedSourceCount: number;
  duplicateCount: number;
  conflictCount: number;
}

export interface FetchUrlsResponse {
  items: FetchUrlItemResult[];
  summary: FetchUrlsSummary;
  conflicts: Array<{
    dedupKey: string;
    keptName: string;
    removedName: string;
    keptUrl: string;
    removedUrl: string;
    fieldDiffs: string[];
    resolution: string;
  }>;
  partialSuccess?: boolean;
  /** Reference to the persisted merged input file (absent if all URLs failed). */
  inputArtifact?: {
    uploadId: string;
    path: string;
    name: string;
    size: number;
    sourceCount: number;
  };
}
