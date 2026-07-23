import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BookSource, AvailabilityStatus } from '../types/book-source.js';
import type { SourceAnalysis } from '../types/analysis.js';

export const VALIDATION_SNAPSHOT_SCHEMA_VERSION = 2;

export type ValidationStatus = 'verified' | 'complex_unverified' | 'unknown' | 'hard_invalid';
export type OutputScope = 'verified-only' | 'recommended' | 'maximum';
export type ValidationReasonCode =
  | 'VERIFIED_STRUCTURE'
  | 'VERIFIED_CONNECTIVITY'
  | 'VERIFIED_SEARCH'
  | 'VERIFIED_FULL_CHAIN'
  | 'REQUIRES_WEBVIEW'
  | 'REQUIRES_COOKIE'
  | 'REQUIRES_LOGIN'
  | 'UNSUPPORTED_JAVASCRIPT'
  | 'UNSUPPORTED_RULE'
  | 'NETWORK_TIMEOUT'
  | 'CONNECTION_RESET'
  | 'DNS_TEMPORARY_FAILURE'
  | 'HTTP_FORBIDDEN'
  | 'HTTP_RATE_LIMITED'
  | 'SEARCH_EMPTY'
  | 'NOT_TESTED'
  | 'VALIDATION_CANCELLED'
  | 'VALIDATOR_INTERNAL_ERROR'
  | 'INVALID_SOURCE_OBJECT'
  | 'MISSING_REQUIRED_FIELD'
  | 'INVALID_URL'
  | 'UNSUPPORTED_PROTOCOL'
  | 'BROKEN_REQUIRED_RULE'
  | 'USER_MARKED_INVALID';

export interface ValidationCapabilities {
  structurePassed: boolean;
  connectivityPassed?: boolean;
  searchPassed?: boolean;
  detailPassed?: boolean;
  tocPassed?: boolean;
  contentPassed?: boolean;
}

export interface ValidationEvidence {
  code: ValidationReasonCode;
  detail?: string;
}

export interface SourceValidationAssessment {
  sourceId: string;
  status: ValidationStatus;
  primaryReason: ValidationReasonCode;
  reasons: ValidationReasonCode[];
  evidence: ValidationEvidence[];
  capabilities: ValidationCapabilities;
  checkedAt: string;
}

export interface ValidationSnapshotSource {
  sourceId: string;
  originalIndex: number;
  originalSource: BookSource;
  assessment: SourceValidationAssessment;
  /** Hard input filters are validation facts but never become export candidates. */
  hardFilterPassed: boolean;
  score?: number;
  warnings?: string[];
  risks?: string[];
  originalName?: string;
  baseCleanName?: string;
  originalUrl?: string;
}

export interface ValidationSnapshot {
  schemaVersion: number;
  snapshotId: string;
  /** Legacy source-only hash retained for profile compatibility. */
  inputHash: string;
  /** Canonical hash of every business-relevant snapshot field. */
  snapshotContentHash: string;
  createdAt: string;
  sourceCount: number;
  summary: {
    verified: number;
    complexUnverified: number;
    unknown: number;
    hardInvalid: number;
  };
  sources: ValidationSnapshotSource[];
}

export interface ValidationSnapshotSeed {
  originalIndex: number;
  status?: ValidationStatus;
  sourceId?: string;
  originalSource?: BookSource;
  assessment?: SourceValidationAssessment;
  hardFilterPassed?: boolean;
  score?: number;
  warnings?: string[];
  risks?: string[];
  originalName?: string;
  baseCleanName?: string;
  originalUrl?: string;
}

export interface ExportPreview {
  outputScope: OutputScope;
  exportCount: number;
  scopeExcludedCount: number;
  hardInvalidCount: number;
  includedSourceIds: string[];
}

const REASON_EXPLANATIONS: Record<ValidationReasonCode, string> = {
  VERIFIED_STRUCTURE: '结构校验通过',
  VERIFIED_CONNECTIVITY: '连通性校验通过',
  VERIFIED_SEARCH: '搜索校验通过',
  VERIFIED_FULL_CHAIN: '已完成完整验证链路',
  REQUIRES_WEBVIEW: '需要 WebView 环境',
  REQUIRES_COOKIE: '需要 Cookie',
  REQUIRES_LOGIN: '需要登录',
  UNSUPPORTED_JAVASCRIPT: '包含当前工具不支持的 JavaScript',
  UNSUPPORTED_RULE: '包含当前工具不支持的规则',
  NETWORK_TIMEOUT: '网络请求超时',
  CONNECTION_RESET: '连接失败或被重置',
  DNS_TEMPORARY_FAILURE: 'DNS 临时异常',
  HTTP_FORBIDDEN: 'HTTP 403，访问被拒绝',
  HTTP_RATE_LIMITED: 'HTTP 429，触发限流',
  SEARCH_EMPTY: '搜索未返回结果',
  NOT_TESTED: '未执行在线验证',
  VALIDATION_CANCELLED: '校验被取消',
  VALIDATOR_INTERNAL_ERROR: '校验器发生内部异常',
  INVALID_SOURCE_OBJECT: '输入不是合法书源对象',
  MISSING_REQUIRED_FIELD: '缺少必需字段',
  INVALID_URL: 'URL 格式明确无效',
  UNSUPPORTED_PROTOCOL: 'URL 协议不受支持',
  BROKEN_REQUIRED_RULE: '必需规则结构损坏',
  USER_MARKED_INVALID: '用户明确标记为不可用',
};

export function validationReasonExplanation(code: ValidationReasonCode): string {
  return REASON_EXPLANATIONS[code];
}

export function shouldIncludeByScope(status: ValidationStatus, outputScope: OutputScope): boolean {
  if (status === 'hard_invalid') return false;
  if (outputScope === 'maximum') return true;
  if (outputScope === 'recommended') return status === 'verified' || status === 'complex_unverified';
  return status === 'verified';
}

/** Compatibility boundary: explicit outputScope always wins over legacy include flags. */
export function resolveOutputScope(input: {
  outputScope?: OutputScope;
  includeUnknown?: boolean;
  includeComplex?: boolean;
  includeUnavailable?: boolean;
}): OutputScope {
  if (input.outputScope) return input.outputScope;
  if (input.includeUnknown) return 'maximum';
  if (input.includeComplex) return 'recommended';
  return 'verified-only';
}

export function normalizeLegacyValidationStatus(
  legacyStatus: AvailabilityStatus | string | undefined,
  legacyReasons: string[],
): Pick<SourceValidationAssessment, 'status' | 'primaryReason' | 'reasons'> {
  const reasonText = legacyReasons.join(' ').toLowerCase();
  if (legacyStatus === 'invalid') {
    return { status: 'hard_invalid', primaryReason: reasonText.includes('url') ? 'INVALID_URL' : 'BROKEN_REQUIRED_RULE', reasons: [reasonText.includes('url') ? 'INVALID_URL' : 'BROKEN_REQUIRED_RULE'] };
  }
  if (legacyStatus === 'usable') {
    return { status: 'verified', primaryReason: 'VERIFIED_FULL_CHAIN', reasons: ['VERIFIED_FULL_CHAIN'] };
  }
  if (legacyStatus === 'probably_usable') {
    return { status: 'unknown', primaryReason: 'NOT_TESTED', reasons: ['NOT_TESTED'] };
  }
  if (legacyStatus === 'complex_unverified' || legacyStatus === 'needs_login' || legacyStatus === 'login_related') {
    const reason: ValidationReasonCode = legacyStatus === 'needs_login' ? 'REQUIRES_LOGIN' : 'UNSUPPORTED_JAVASCRIPT';
    return { status: 'complex_unverified', primaryReason: reason, reasons: [reason] };
  }
  if (legacyStatus === 'timeout') return { status: 'unknown', primaryReason: 'NETWORK_TIMEOUT', reasons: ['NETWORK_TIMEOUT'] };
  if (legacyStatus === 'forbidden') return { status: 'unknown', primaryReason: 'HTTP_FORBIDDEN', reasons: ['HTTP_FORBIDDEN'] };
  if (legacyStatus === 'dead') return { status: 'unknown', primaryReason: 'CONNECTION_RESET', reasons: ['CONNECTION_RESET'] };
  return { status: 'unknown', primaryReason: 'NOT_TESTED', reasons: ['NOT_TESTED'] };
}

export function buildValidationAssessment(sourceId: string, analysis: SourceAnalysis): SourceValidationAssessment {
  const legacy = normalizeLegacyValidationStatus(analysis.availability, analysis.validationReason);
  let status = legacy.status;
  let primaryReason = legacy.primaryReason;
  let reasons = legacy.reasons;

  if (analysis.validationStatus === 'STRUCTURE_INVALID') {
    status = 'hard_invalid';
    primaryReason = analysis.urlStatus === 'INVALID_URL' ? 'INVALID_URL' : 'BROKEN_REQUIRED_RULE';
    reasons = [primaryReason];
  } else if (analysis.loginStatus === 'needsLogin') {
    status = 'complex_unverified';
    primaryReason = 'REQUIRES_LOGIN';
    reasons = ['REQUIRES_LOGIN'];
  } else if (analysis.js.highestRequirement === 'core' || analysis.searchStatus === 'SEARCH_COMPLEX_JS_SKIPPED' || analysis.searchStatus === 'SEARCH_SKIPPED_JS' || analysis.searchStatus === 'SEARCH_TEMPLATE_COMPLEX') {
    status = 'complex_unverified';
    primaryReason = 'UNSUPPORTED_JAVASCRIPT';
    reasons = ['UNSUPPORTED_JAVASCRIPT'];
  } else if (analysis.connectivityStatus === 'CONNECT_TIMEOUT') {
    status = 'unknown';
    primaryReason = 'NETWORK_TIMEOUT';
    reasons = ['NETWORK_TIMEOUT'];
  } else if (analysis.connectivityStatus === 'CONNECT_FORBIDDEN') {
    status = 'unknown';
    primaryReason = 'HTTP_FORBIDDEN';
    reasons = ['HTTP_FORBIDDEN'];
  } else if (analysis.connectivityStatus === 'CONNECT_ERROR') {
    status = 'unknown';
    primaryReason = 'CONNECTION_RESET';
    reasons = ['CONNECTION_RESET'];
  } else if (analysis.connectivityStatus === 'NOT_CHECKED') {
    status = 'unknown';
    primaryReason = 'NOT_TESTED';
    reasons = ['NOT_TESTED'];
  } else if (analysis.connectivityStatus === 'CONNECT_OK' && (analysis.searchStatus === 'SEARCH_HTTP_OK' || analysis.searchStatus === 'SEARCH_PARSE_OK' || analysis.searchStatus === 'SEARCH_RULE_LIKELY_OK')) {
    status = 'verified';
    primaryReason = 'VERIFIED_SEARCH';
    reasons = ['VERIFIED_CONNECTIVITY', 'VERIFIED_SEARCH'];
  }

  const evidence = reasons.map(code => ({ code, detail: validationReasonExplanation(code) }));
  return {
    sourceId,
    status,
    primaryReason,
    reasons,
    evidence,
    capabilities: {
      structurePassed: analysis.validationStatus !== 'STRUCTURE_INVALID',
      connectivityPassed: analysis.connectivityStatus === 'CONNECT_OK',
      searchPassed: analysis.searchStatus === 'SEARCH_HTTP_OK' || analysis.searchStatus === 'SEARCH_PARSE_OK' || analysis.searchStatus === 'SEARCH_RULE_LIKELY_OK',
      detailPassed: analysis.ruleVerifyBookInfoStatus === 'PASS',
      tocPassed: analysis.ruleVerifyTocStatus === 'PASS',
      contentPassed: analysis.ruleVerifyContentStatus === 'PASS',
    },
    checkedAt: analysis.processedAt,
  };
}

export function buildValidationSnapshot(entries: ValidationSnapshotSeed[]): ValidationSnapshot {
  const createdAt = new Date().toISOString();
  const sourceIds = new Set<string>();
  const sources = entries.map((entry) => {
    const sourceId = entry.sourceId ?? `source-${entry.originalIndex}`;
    if (sourceIds.has(sourceId)) throw new Error(`Validation snapshot sourceId is not unique: ${sourceId}`);
    sourceIds.add(sourceId);
    const assessment = entry.assessment ?? {
      sourceId,
      status: entry.status ?? 'unknown',
      primaryReason: entry.status === 'hard_invalid' ? 'BROKEN_REQUIRED_RULE' : entry.status === 'complex_unverified' ? 'UNSUPPORTED_JAVASCRIPT' : entry.status === 'verified' ? 'VERIFIED_FULL_CHAIN' : 'NOT_TESTED',
      reasons: [entry.status === 'hard_invalid' ? 'BROKEN_REQUIRED_RULE' : entry.status === 'complex_unverified' ? 'UNSUPPORTED_JAVASCRIPT' : entry.status === 'verified' ? 'VERIFIED_FULL_CHAIN' : 'NOT_TESTED'] as ValidationReasonCode[],
      evidence: [],
      capabilities: { structurePassed: entry.status !== 'hard_invalid' },
      checkedAt: createdAt,
    } satisfies SourceValidationAssessment;
    return {
      sourceId,
      originalIndex: entry.originalIndex,
      originalSource: sanitizeSource(entry.originalSource ?? {} as BookSource),
      assessment,
      hardFilterPassed: entry.hardFilterPassed ?? true,
      score: entry.score,
      warnings: entry.warnings,
      risks: entry.risks,
      originalName: entry.originalName,
      baseCleanName: entry.baseCleanName,
      originalUrl: entry.originalUrl,
    };
  });
  const summary = summarizeSnapshotSources(sources);
  const snapshot: ValidationSnapshot = {
    schemaVersion: VALIDATION_SNAPSHOT_SCHEMA_VERSION,
    snapshotId: randomUUID(),
    inputHash: hashJson(sources.map(source => ({ sourceId: source.sourceId, originalSource: source.originalSource }))),
    snapshotContentHash: '',
    createdAt,
    sourceCount: sources.length,
    summary,
    sources,
  };
  snapshot.snapshotContentHash = hashSnapshotContent(snapshot);
  assertValidationSnapshot(snapshot);
  return snapshot;
}

export function createExportPreview(snapshot: ValidationSnapshot, outputScope: OutputScope): ExportPreview {
  assertValidationSnapshot(snapshot);
  const included = snapshot.sources.filter(source => source.hardFilterPassed && shouldIncludeByScope(source.assessment.status, outputScope));
  const hardInvalidCount = snapshot.summary.hardInvalid;
  return {
    outputScope,
    exportCount: included.length,
    scopeExcludedCount: snapshot.sources.length - included.length - hardInvalidCount,
    hardInvalidCount,
    includedSourceIds: included.map(source => source.sourceId),
  };
}

export function writeValidationSnapshot(filePath: string, snapshot: ValidationSnapshot): void {
  assertValidationSnapshot(snapshot);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
}

export function readValidationSnapshot(filePath: string): ValidationSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取校验快照: ${error instanceof Error ? error.message : String(error)}`);
  }
  assertValidationSnapshot(parsed);
  return parsed;
}

export function assertValidationSnapshot(value: unknown): asserts value is ValidationSnapshot {
  if (!value || typeof value !== 'object') throw snapshotError('SNAPSHOT_CONTENT_INVALID', '校验快照格式错误');
  const snapshot = value as Partial<ValidationSnapshot>;
  if (snapshot.schemaVersion !== VALIDATION_SNAPSHOT_SCHEMA_VERSION) throw snapshotError('SNAPSHOT_SCHEMA_UNSUPPORTED', '校验快照版本不受支持，请重新处理生成新快照');
  if (!Array.isArray(snapshot.sources) || !snapshot.summary || typeof snapshot.inputHash !== 'string') throw snapshotError('SNAPSHOT_CONTENT_INVALID', '校验快照结构无效');
  if (typeof snapshot.snapshotContentHash !== 'string' || !snapshot.snapshotContentHash) throw snapshotError('SNAPSHOT_HASH_MISSING', '校验快照缺少完整内容哈希，请重新处理生成新快照');
  if (snapshot.sourceCount !== snapshot.sources.length) throw snapshotError('SNAPSHOT_SOURCE_COUNT_MISMATCH', '校验快照数量不一致');
  const actual = summarizeSnapshotSources(snapshot.sources);
  if (actual.verified !== snapshot.summary.verified || actual.complexUnverified !== snapshot.summary.complexUnverified || actual.unknown !== snapshot.summary.unknown || actual.hardInvalid !== snapshot.summary.hardInvalid) {
    throw snapshotError('SNAPSHOT_SUMMARY_MISMATCH', '校验快照状态数量不一致');
  }
  const ids = new Set<string>();
  for (const source of snapshot.sources) {
    if (!source?.sourceId || ids.has(source.sourceId) || !source.assessment?.primaryReason || !source.assessment?.status || typeof source.hardFilterPassed !== 'boolean') throw snapshotError('SNAPSHOT_CONTENT_INVALID', '校验快照书源记录无效');
    ids.add(source.sourceId);
  }
  if (hashSnapshotContent(snapshot as ValidationSnapshot) !== snapshot.snapshotContentHash) throw snapshotError('SNAPSHOT_HASH_MISMATCH', '校验快照完整内容哈希不匹配');
}

function summarizeSnapshotSources(sources: ValidationSnapshotSource[]): ValidationSnapshot['summary'] {
  const summary = { verified: 0, complexUnverified: 0, unknown: 0, hardInvalid: 0 };
  for (const source of sources) {
    if (source.assessment.status === 'verified') summary.verified++;
    else if (source.assessment.status === 'complex_unverified') summary.complexUnverified++;
    else if (source.assessment.status === 'unknown') summary.unknown++;
    else summary.hardInvalid++;
  }
  return summary;
}

function hashJson(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function hashSnapshotContent(snapshot: Pick<ValidationSnapshot, 'schemaVersion' | 'sourceCount' | 'summary' | 'sources'>): string {
  // checkedAt is capture metadata, not a validation fact; excluding it keeps the
  // business hash stable across independent runs of identical input.
  const sources = snapshot.sources.map(({ assessment, ...source }) => ({
    ...source,
    assessment: { ...assessment, checkedAt: undefined },
  }));
  return hashJson({ schemaVersion: snapshot.schemaVersion, sourceCount: snapshot.sourceCount, summary: snapshot.summary, sources });
}

function stableJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify({ $number: String(value) });
  if (typeof value === 'undefined') return '{"$undefined":true}';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // Object properties with undefined are absent from persisted JSON; omit them here too.
    return `{${Object.keys(record).filter(key => record[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  throw snapshotError('SNAPSHOT_CONTENT_INVALID', `校验快照包含不支持的值类型: ${typeof value}`);
}

function snapshotError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function sanitizeSource<T>(value: T): T {
  if (Array.isArray(value)) return value.map(sanitizeSource) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => {
    if (/cookie|authorization|token|password/i.test(key)) return [key, '[REDACTED]'];
    // Legado stores request headers as JSON text; redact its nested credentials too.
    if (key === 'header' && typeof child === 'string') {
      try { return [key, JSON.stringify(sanitizeSource(JSON.parse(child)))]; } catch { return [key, child]; }
    }
    return [key, sanitizeSource(child)];
  })) as T;
}
