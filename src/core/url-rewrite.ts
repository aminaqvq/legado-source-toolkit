import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BookSource } from '../types/book-source.js';
import type { ValidationSnapshot, ValidationSnapshotSource } from './validation-retention.js';
import { verifyAllRules } from './verify-rules.js';
import { checkConnectivity } from './validate-online.js';
import { isIpSafe, parseSecureUrl } from './secure-http-client.js';

export const URL_REWRITE_SCHEMA_VERSION = 1;
export const URL_REWRITE_VALIDATOR_VERSION = 'full-chain-secure-v1';
export const URL_REWRITE_CANDIDATE_GENERATOR_VERSION = 'conservative-v1';
export const URL_REWRITE_SSRF_POLICY_VERSION = 'secure-http-client-v1';
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type UrlRewriteStatus = 'not-requested' | 'unchanged' | 'candidate-generated' | 'verified-safe' | 'rejected-regression' | 'rejected-security' | 'unknown' | 'stale';
export type UrlRewriteVerificationLevel = 'none' | 'connectivity' | 'search' | 'full-chain';
export type UrlRewriteReasonCode =
  | 'FEATURE_DISABLED' | 'NO_MEANINGFUL_CHANGE' | 'CANDIDATE_READY' | 'FULL_CHAIN_EQUIVALENT'
  | 'CANDIDATE_CONNECTION_FAILED' | 'CANDIDATE_SEARCH_FAILED' | 'CANDIDATE_DETAIL_FAILED'
  | 'CANDIDATE_TOC_FAILED' | 'CANDIDATE_CONTENT_FAILED' | 'CANDIDATE_RESULT_MISMATCH'
  | 'CANDIDATE_REDIRECT_UNSAFE' | 'CANDIDATE_PRIVATE_NETWORK' | 'CANDIDATE_UNSUPPORTED_PROTOCOL'
  | 'CANDIDATE_HAS_CREDENTIALS' | 'NETWORK_TIMEOUT' | 'HTTP_FORBIDDEN' | 'HTTP_RATE_LIMITED'
  | 'REQUIRES_WEBVIEW' | 'REQUIRES_COOKIE' | 'REQUIRES_LOGIN' | 'VALIDATOR_UNSUPPORTED'
  | 'VALIDATOR_INTERNAL_ERROR' | 'ASSESSMENT_STALE' | 'INVALID_URL';

export interface SourceUrlState {
  originalUrl: string;
  comparisonKey?: string;
  rewriteCandidate?: string;
  selectedUrl: string;
}

export interface ValidationStepEvidence {
  status: 'passed' | 'failed' | 'unknown' | 'not-applicable' | 'unsupported';
  reasonCode?: string;
  summary?: { statusCode?: number; resultCount?: number; extractedFields?: string[]; tocCount?: number; contentLength?: number };
}

export interface UrlValidationEvidence {
  checkedUrl: string;
  connectivity: ValidationStepEvidence;
  search?: ValidationStepEvidence;
  detail?: ValidationStepEvidence;
  toc?: ValidationStepEvidence;
  content?: ValidationStepEvidence;
  redirects: Array<{ from: string; to: string; statusCode: number }>;
  finalUrl?: string;
  elapsedMs?: number;
}

export interface UrlRewriteTransformationEvent {
  id: string;
  stage: 'url-rewrite';
  ruleId: 'url.apply-verified-safe-candidate';
  sourceId: string;
  field: 'bookSourceUrl';
  before: string;
  after: string;
  reason: string;
  confidence: 1;
  reversible: true;
  metadata: { assessmentStatus: 'verified-safe'; verificationLevel: 'full-chain'; snapshotId: string; validatorVersion: string; candidateGeneratorVersion: string };
}

export interface UrlRewriteAssessment {
  schemaVersion: number;
  sourceId: string;
  snapshotId: string;
  sourceContentHash: string;
  originalUrl: string;
  candidateUrl?: string;
  status: UrlRewriteStatus;
  verificationLevel: UrlRewriteVerificationLevel;
  originalEvidence?: UrlValidationEvidence;
  candidateEvidence?: UrlValidationEvidence;
  reasonCode: UrlRewriteReasonCode;
  reason: string;
  validatorVersion: string;
  candidateGeneratorVersion: string;
  ssrfPolicyVersion: string;
  createdAt: string;
  checkedAt?: string;
  expiresAt?: string;
  staleReasons?: string[];
  transformationEvent?: UrlRewriteTransformationEvent;
}

export interface UrlCandidateResult {
  originalUrl: string;
  candidateUrl?: string;
  status: 'unchanged' | 'candidate-generated' | 'rejected-security';
  reasonCode: UrlRewriteReasonCode;
  reason: string;
}

export type UrlRewriteValidationRunner = (source: BookSource, checkedUrl: string) => Promise<UrlValidationEvidence>;

export interface UrlRewriteAssessmentStore {
  schemaVersion: number;
  snapshotId: string;
  assessments: UrlRewriteAssessment[];
}

export interface UrlRewriteSummary {
  enabled: boolean;
  candidates: number;
  verifiedSafe: number;
  applied: number;
  unchanged: number;
  rejectedRegression: number;
  rejectedSecurity: number;
  unknown: number;
  stale: number;
}

/** Rewrite candidates deliberately do less than normalizeUrl(): no scheme upgrades, path/query edits, host-prefix changes, or decoding. */
export function generateConservativeUrlRewriteCandidate(originalUrl: string): UrlCandidateResult {
  const original = originalUrl;
  const trimmed = original.trim();
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { return rejected(original, 'INVALID_URL', '地址不是可安全解析的 HTTP(S) URL。'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) return rejected(original, 'CANDIDATE_UNSUPPORTED_PROTOCOL', '仅 HTTP(S) 地址可以生成安全候选。');
  if (parsed.username || parsed.password) return rejected(original, 'CANDIDATE_HAS_CREDENTIALS', '地址包含用户名或密码，不能生成候选。');
  // ponytail: URL 序列化会折叠 literal/encoded dot segments；保守写回宁可不生成候选，未来若要支持需保留原始路径字节并做等价证明。
  if (hasAmbiguousPathSerialization(trimmed)) return { originalUrl: original, status: 'unchanged', reasonCode: 'NO_MEANINGFUL_CHANGE', reason: '路径含可能被标准序列化改变语义的片段，未生成候选。' };

  const candidate = new URL(trimmed);
  candidate.protocol = candidate.protocol.toLowerCase();
  candidate.hostname = candidate.hostname.toLowerCase();
  if ((candidate.protocol === 'http:' && candidate.port === '80') || (candidate.protocol === 'https:' && candidate.port === '443')) candidate.port = '';
  candidate.hash = '';
  if (!candidate.pathname) candidate.pathname = '/';
  const candidateUrl = candidate.toString();
  if (candidateUrl === original) return { originalUrl: original, status: 'unchanged', reasonCode: 'NO_MEANINGFUL_CHANGE', reason: '没有需要安全优化的地址变化。' };
  return { originalUrl: original, candidateUrl, status: 'candidate-generated', reasonCode: 'CANDIDATE_READY', reason: '已生成保守候选，尚未验证。' };
}

export function sourceUrlState(source: ValidationSnapshotSource, comparisonKey?: string, assessment?: UrlRewriteAssessment, enabled = false, snapshotId?: string): SourceUrlState {
  const originalUrl = source.originalUrl ?? source.originalSource.bookSourceUrl ?? '';
  return { originalUrl, comparisonKey, rewriteCandidate: assessment?.candidateUrl, selectedUrl: selectUrlForExport(source, assessment, enabled, snapshotId) };
}

export function selectUrlForExport(source: ValidationSnapshotSource, assessment: UrlRewriteAssessment | undefined, enabled: boolean, snapshotId?: string, now = Date.now()): string {
  const originalUrl = source.originalUrl ?? source.originalSource.bookSourceUrl ?? '';
  return enabled && assessment?.candidateUrl && assessment.status === 'verified-safe' && assessmentIsCurrent(assessment, source, snapshotId, now)
    ? assessment.candidateUrl
    : originalUrl;
}

export function assessmentIsCurrent(assessment: UrlRewriteAssessment, source: ValidationSnapshotSource, snapshotId?: string, now = Date.now()): boolean {
  const originalUrl = source.originalUrl ?? source.originalSource.bookSourceUrl ?? '';
  const generated = generateConservativeUrlRewriteCandidate(originalUrl);
  const security = assessment.candidateUrl ? parseSecureUrl(assessment.candidateUrl) : undefined;
  return assessment.status === 'verified-safe'
    && hasVerifiedFullChainProof(assessment, originalUrl)
    && generated.status === 'candidate-generated'
    && generated.candidateUrl === assessment.candidateUrl
    && Boolean(security?.ok && !isLiteralPrivateAddress(security.url.dnsHostname))
    && (!snapshotId || assessment.snapshotId === snapshotId)
    && assessment.originalUrl === originalUrl
    && assessment.sourceContentHash === hashSourceContent(source.originalSource)
    && assessment.validatorVersion === URL_REWRITE_VALIDATOR_VERSION
    && assessment.candidateGeneratorVersion === URL_REWRITE_CANDIDATE_GENERATOR_VERSION
    && assessment.ssrfPolicyVersion === URL_REWRITE_SSRF_POLICY_VERSION
    && Boolean(assessment.expiresAt && Date.parse(assessment.expiresAt) > now);
}

/** Evaluates both URLs immediately with the same full-chain verifier; unsupported inputs fail closed. */
export async function assessUrlRewrite(snapshot: ValidationSnapshot, source: ValidationSnapshotSource, now = new Date(), ttlMs = DEFAULT_TTL_MS, validate: UrlRewriteValidationRunner = validateFullChain): Promise<UrlRewriteAssessment> {
  const originalUrl = source.originalUrl ?? source.originalSource.bookSourceUrl ?? '';
  const candidate = generateConservativeUrlRewriteCandidate(originalUrl);
  const base = assessmentBase(snapshot, source, originalUrl, now);
  if (candidate.status !== 'candidate-generated' || !candidate.candidateUrl) return { ...base, candidateUrl: candidate.candidateUrl, status: candidate.status, verificationLevel: 'none', reasonCode: candidate.reasonCode, reason: candidate.reason };
  const security = parseSecureUrl(candidate.candidateUrl);
  if (!security.ok) return { ...base, candidateUrl: candidate.candidateUrl, status: 'rejected-security', verificationLevel: 'none', reasonCode: security.error.includes('userinfo') ? 'CANDIDATE_HAS_CREDENTIALS' : security.error.includes('Protocol') ? 'CANDIDATE_UNSUPPORTED_PROTOCOL' : security.error.includes('Local') || security.error.includes('port') ? 'CANDIDATE_PRIVATE_NETWORK' : 'INVALID_URL', reason: `候选地址未通过安全策略：${security.error}` };
  if (isLiteralPrivateAddress(security.url.dnsHostname)) return { ...base, candidateUrl: candidate.candidateUrl, status: 'rejected-security', verificationLevel: 'none', reasonCode: 'CANDIDATE_PRIVATE_NETWORK', reason: '候选地址指向私网、回环或链路本地地址。' };
  if (!hasFullChainBaseline(source) || requiresUnsupportedEnvironment(source.originalSource)) {
    const reasonCode = unsupportedReason(source.originalSource);
    return { ...base, candidateUrl: candidate.candidateUrl, status: 'unknown', verificationLevel: 'none', reasonCode, reason: '原地址没有可复用的完整验证基线，继续使用原地址。' };
  }

  try {
    const originalEvidence = await validate(source.originalSource, originalUrl);
    if (!isFullChainPassed(originalEvidence)) return { ...base, candidateUrl: candidate.candidateUrl, status: 'unknown', verificationLevel: 'full-chain', originalEvidence, reasonCode: classifyEvidenceFailure(originalEvidence), reason: '原地址当前无法建立完整验证基线，继续使用原地址。' };
    const candidateSource = { ...source.originalSource, bookSourceUrl: candidate.candidateUrl };
    const candidateEvidence = await validate(candidateSource, candidate.candidateUrl);
    if (!isFullChainPassed(candidateEvidence)) {
      const reasonCode = classifyEvidenceFailure(candidateEvidence);
      const status: UrlRewriteStatus = isSecurityFailure(reasonCode) ? 'rejected-security' : isTransientFailure(reasonCode) ? 'unknown' : 'rejected-regression';
      return { ...base, candidateUrl: candidate.candidateUrl, status, verificationLevel: 'full-chain', originalEvidence, candidateEvidence, reasonCode, reason: status === 'unknown' ? '候选地址暂时无法完成验证，继续使用原地址。' : status === 'rejected-security' ? '候选地址触发安全策略，继续使用原地址。' : '候选地址没有通过原地址已经通过的完整验证链，继续使用原地址。' };
    }
    if (!equivalentEvidence(originalEvidence, candidateEvidence)) return { ...base, candidateUrl: candidate.candidateUrl, status: 'rejected-regression', verificationLevel: 'full-chain', originalEvidence, candidateEvidence, reasonCode: 'CANDIDATE_RESULT_MISMATCH', reason: '候选地址的结构化验证结果与原地址不等价，继续使用原地址。' };
    const checkedAt = now.toISOString();
    return { ...base, candidateUrl: candidate.candidateUrl, status: 'verified-safe', verificationLevel: 'full-chain', originalEvidence, candidateEvidence, reasonCode: 'FULL_CHAIN_EQUIVALENT', reason: '候选地址已通过当前完整验证，且未降低可用性。', checkedAt, expiresAt: new Date(now.getTime() + ttlMs).toISOString(), transformationEvent: makeEvent(source.sourceId, snapshot.snapshotId, originalUrl, candidate.candidateUrl) };
  } catch (error) {
    return { ...base, candidateUrl: candidate.candidateUrl, status: 'unknown', verificationLevel: 'none', reasonCode: 'VALIDATOR_INTERNAL_ERROR', reason: error instanceof Error ? error.message : '候选验证发生未分类错误，继续使用原地址。' };
  }
}

export function markAssessmentStale(assessment: UrlRewriteAssessment, source: ValidationSnapshotSource, snapshotId?: string): UrlRewriteAssessment {
  const reasons: string[] = [];
  if (snapshotId && assessment.snapshotId !== snapshotId) reasons.push('snapshotId');
  if (assessment.originalUrl !== (source.originalUrl ?? source.originalSource.bookSourceUrl ?? '')) reasons.push('originalUrl');
  if (assessment.sourceContentHash !== hashSourceContent(source.originalSource)) reasons.push('sourceContentHash');
  if (assessment.validatorVersion !== URL_REWRITE_VALIDATOR_VERSION) reasons.push('validatorVersion');
  if (assessment.candidateGeneratorVersion !== URL_REWRITE_CANDIDATE_GENERATOR_VERSION) reasons.push('candidateGeneratorVersion');
  if (assessment.ssrfPolicyVersion !== URL_REWRITE_SSRF_POLICY_VERSION) reasons.push('ssrfPolicyVersion');
  if (assessment.status === 'verified-safe' && !hasVerifiedFullChainProof(assessment, source.originalUrl ?? source.originalSource.bookSourceUrl ?? '')) reasons.push('verificationProof');
  if (!assessment.expiresAt || Date.parse(assessment.expiresAt) <= Date.now()) reasons.push('expiresAt');
  return reasons.length ? { ...assessment, status: 'stale', reasonCode: 'ASSESSMENT_STALE', reason: '候选评估已过期，继续使用原地址。', staleReasons: reasons } : assessment;
}

export function readUrlRewriteAssessments(runDir: string, snapshot: ValidationSnapshot): UrlRewriteAssessment[] {
  const filePath = assessmentsPath(runDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as UrlRewriteAssessmentStore;
    if (parsed.schemaVersion !== URL_REWRITE_SCHEMA_VERSION || !Array.isArray(parsed.assessments)) throw new Error('schema');
    const byId = new Map(snapshot.sources.map(source => [source.sourceId, source]));
    return parsed.assessments.map(item => byId.has(item.sourceId) ? markAssessmentStale(item, byId.get(item.sourceId)!, snapshot.snapshotId) : { ...item, status: 'stale' as const, reasonCode: 'ASSESSMENT_STALE' as const, reason: '书源已不存在，评估不可用。', staleReasons: ['sourceId'] });
  } catch { return []; }
}

export function writeUrlRewriteAssessments(runDir: string, snapshotId: string, assessments: UrlRewriteAssessment[]): void {
  const filePath = assessmentsPath(runDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify({ schemaVersion: URL_REWRITE_SCHEMA_VERSION, snapshotId, assessments } satisfies UrlRewriteAssessmentStore, null, 2), 'utf8'); fs.renameSync(temp, filePath); }
  finally { fs.rmSync(temp, { force: true }); }
}

export function summarizeUrlRewrites(snapshot: ValidationSnapshot, assessments: UrlRewriteAssessment[], enabled: boolean, appliedSourceIds?: ReadonlySet<string>): UrlRewriteSummary {
  const byId = new Map(assessments.map(item => [item.sourceId, item]));
  const summary: UrlRewriteSummary = { enabled, candidates: 0, verifiedSafe: 0, applied: 0, unchanged: 0, rejectedRegression: 0, rejectedSecurity: 0, unknown: 0, stale: 0 };
  for (const source of snapshot.sources) {
    const assessment = byId.get(source.sourceId);
    if (!assessment) continue;
    if (assessment.candidateUrl) summary.candidates++;
    if (assessment.status === 'verified-safe') {
      summary.verifiedSafe++;
      if ((!appliedSourceIds || appliedSourceIds.has(source.sourceId)) && selectUrlForExport(source, assessment, enabled, snapshot.snapshotId) !== (source.originalUrl ?? source.originalSource.bookSourceUrl ?? '')) summary.applied++;
    } else if (assessment.status === 'unchanged') summary.unchanged++;
    else if (assessment.status === 'rejected-regression') summary.rejectedRegression++;
    else if (assessment.status === 'rejected-security') summary.rejectedSecurity++;
    else if (assessment.status === 'stale') summary.stale++;
    else if (assessment.status === 'unknown') summary.unknown++;
  }
  return summary;
}

export function hashSourceContent(source: BookSource): string { return createHash('sha256').update(JSON.stringify(source)).digest('hex'); }

function rejected(originalUrl: string, reasonCode: UrlRewriteReasonCode, reason: string): UrlCandidateResult { return { originalUrl, status: 'rejected-security', reasonCode, reason }; }
function hasAmbiguousPathSerialization(rawUrl: string): boolean {
  const afterAuthority = rawUrl.slice(rawUrl.indexOf('://') + 3);
  const pathStart = afterAuthority.search(/[/?#]/);
  const pathAndAfter = pathStart === -1 ? '' : afterAuthority.slice(pathStart);
  const path = pathAndAfter.split(/[?#]/, 1)[0];
  return /(?:^|\/)\.\.?(?:\/|$)|%2e/i.test(path);
}
function isLiteralPrivateAddress(hostname: string): boolean { return /^[0-9.]+$/.test(hostname) || hostname.includes(':') ? !isIpSafe(hostname, false) : false; }
function assessmentBase(snapshot: ValidationSnapshot, source: ValidationSnapshotSource, originalUrl: string, now: Date): Omit<UrlRewriteAssessment, 'candidateUrl' | 'status' | 'verificationLevel' | 'reasonCode' | 'reason'> { return { schemaVersion: URL_REWRITE_SCHEMA_VERSION, sourceId: source.sourceId, snapshotId: snapshot.snapshotId, sourceContentHash: hashSourceContent(source.originalSource), originalUrl, validatorVersion: URL_REWRITE_VALIDATOR_VERSION, candidateGeneratorVersion: URL_REWRITE_CANDIDATE_GENERATOR_VERSION, ssrfPolicyVersion: URL_REWRITE_SSRF_POLICY_VERSION, createdAt: now.toISOString() }; }
function hasFullChainBaseline(source: ValidationSnapshotSource): boolean { const c = source.assessment.capabilities; return source.assessment.status === 'verified' && c.connectivityPassed === true && c.searchPassed === true && c.detailPassed === true && c.tocPassed === true && c.contentPassed === true; }
function requiresUnsupportedEnvironment(source: BookSource): boolean { return Boolean(source.enabledCookieJar || source.loginUrl || source.loginUi || source.loginCheckJs || /webview|java\.ajax/i.test([source.searchUrl, source.ruleContent?.webJs].filter(Boolean).join('\n'))); }
function unsupportedReason(source: BookSource): UrlRewriteReasonCode { if (source.enabledCookieJar) return 'REQUIRES_COOKIE'; if (source.loginUrl || source.loginUi || source.loginCheckJs) return 'REQUIRES_LOGIN'; if (/webview/i.test([source.searchUrl, source.ruleContent?.webJs].filter(Boolean).join('\n'))) return 'REQUIRES_WEBVIEW'; return 'VALIDATOR_UNSUPPORTED'; }
async function validateFullChain(source: BookSource, checkedUrl: string): Promise<UrlValidationEvidence> {
  const started = Date.now();
  // Both original and candidate receive the same no-retry, SSRF-bound connectivity probe.
  const connectivityResult = await checkConnectivity(source, { timeout: 8_000, retry: 0 });
  const connectivity: ValidationStepEvidence = connectivityResult.status === 'CONNECT_OK'
    ? { status: 'passed', summary: { statusCode: connectivityResult.statusCode } }
    : { status: 'failed', reasonCode: isUrlRewriteSecurityConnectivityFailure(connectivityResult.detail) ? 'ssrf_blocked' : connectivityResult.status, summary: { statusCode: connectivityResult.statusCode } };
  if (connectivity.status !== 'passed') return { checkedUrl, connectivity, redirects: [], elapsedMs: Date.now() - started };
  const result = await verifyAllRules(source, { maxStage: 'content', timeout: 8_000 });
  const steps = new Map(result.stages.map(step => [step.stage, step]));
  const evidence = (stage: 'search' | 'bookInfo' | 'toc' | 'content'): ValidationStepEvidence => {
    const step = steps.get(stage);
    return !step ? { status: 'unsupported', reasonCode: 'VALIDATOR_UNSUPPORTED' } : {
      status: step.status === 'RULE_VERIFIED' ? 'passed' : 'failed',
      reasonCode: step.errors?.[0],
      summary: { resultCount: step.resultCount, tocCount: stage === 'toc' ? step.resultCount : undefined, contentLength: stage === 'content' ? step.responseSize : undefined, extractedFields: step.extracted && typeof step.extracted === 'object' ? Object.keys(step.extracted as object) : undefined },
    };
  };
  const search = evidence('search'); const detail = evidence('bookInfo'); const toc = evidence('toc'); const content = evidence('content');
  return { checkedUrl, connectivity, search, detail, toc, content, redirects: [], finalUrl: content.status === 'passed' ? steps.get('content')?.url : undefined, elapsedMs: Date.now() - started };
}
function isFullChainPassed(evidence: UrlValidationEvidence | undefined): boolean { return Boolean(evidence && [evidence.connectivity, evidence.search, evidence.detail, evidence.toc, evidence.content].every(step => step?.status === 'passed')); }
function hasVerifiedFullChainProof(assessment: UrlRewriteAssessment, originalUrl: string): boolean {
  return assessment.verificationLevel === 'full-chain'
    && isFullChainPassed(assessment.originalEvidence)
    && isFullChainPassed(assessment.candidateEvidence)
    && Boolean(assessment.checkedAt)
    && Boolean(assessment.transformationEvent
      && assessment.transformationEvent.sourceId === assessment.sourceId
      && assessment.transformationEvent.before === originalUrl
      && assessment.transformationEvent.after === assessment.candidateUrl
      && assessment.transformationEvent.metadata.snapshotId === assessment.snapshotId
      && assessment.transformationEvent.metadata.assessmentStatus === 'verified-safe'
      && assessment.transformationEvent.metadata.verificationLevel === 'full-chain'
      && assessment.transformationEvent.metadata.validatorVersion === assessment.validatorVersion
      && assessment.transformationEvent.metadata.candidateGeneratorVersion === assessment.candidateGeneratorVersion);
}
function equivalentEvidence(original: UrlValidationEvidence, candidate: UrlValidationEvidence): boolean {
  return ['search', 'detail', 'toc', 'content'].every(stage => {
    const left = original[stage as keyof UrlValidationEvidence] as ValidationStepEvidence | undefined;
    const right = candidate[stage as keyof UrlValidationEvidence] as ValidationStepEvidence | undefined;
    if (left?.status !== 'passed' || right?.status !== 'passed') return false;
    const leftFields = [...(left.summary?.extractedFields ?? [])].sort();
    const rightFields = [...(right.summary?.extractedFields ?? [])].sort();
    return left.summary?.resultCount === right.summary?.resultCount
      && left.summary?.tocCount === right.summary?.tocCount
      && left.summary?.contentLength === right.summary?.contentLength
      && JSON.stringify(leftFields) === JSON.stringify(rightFields);
  });
}
function classifyEvidenceFailure(evidence: UrlValidationEvidence): UrlRewriteReasonCode { const steps = [evidence.connectivity, evidence.search, evidence.detail, evidence.toc, evidence.content]; const code = steps.find(step => step?.status !== 'passed')?.reasonCode?.toLowerCase() ?? ''; if (code.includes('ssrf') || code.includes('private') || code.includes('blocked') || code.includes('userinfo') || code.includes('protocol')) return 'CANDIDATE_REDIRECT_UNSAFE'; if (code.includes('timeout')) return 'NETWORK_TIMEOUT'; if (code.includes('forbidden') || code.includes('403')) return 'HTTP_FORBIDDEN'; if (code.includes('429') || code.includes('rate')) return 'HTTP_RATE_LIMITED'; if (evidence.connectivity.status !== 'passed') return 'CANDIDATE_CONNECTION_FAILED'; if (evidence.search?.status !== 'passed') return 'CANDIDATE_SEARCH_FAILED'; if (evidence.detail?.status !== 'passed') return 'CANDIDATE_DETAIL_FAILED'; if (evidence.toc?.status !== 'passed') return 'CANDIDATE_TOC_FAILED'; if (evidence.content?.status !== 'passed') return 'CANDIDATE_CONTENT_FAILED'; return 'CANDIDATE_CONNECTION_FAILED'; }
function isSecurityFailure(reasonCode: UrlRewriteReasonCode): boolean { return ['CANDIDATE_REDIRECT_UNSAFE', 'CANDIDATE_PRIVATE_NETWORK', 'CANDIDATE_UNSUPPORTED_PROTOCOL', 'CANDIDATE_HAS_CREDENTIALS'].includes(reasonCode); }
export function isUrlRewriteSecurityConnectivityFailure(detail: string | undefined): boolean { return /\b(ssrf|blocked|private|localhost|link-local|metadata|protocol|userinfo|remote address)\b/i.test(detail ?? ''); }
function isTransientFailure(reasonCode: UrlRewriteReasonCode): boolean { return ['NETWORK_TIMEOUT', 'HTTP_FORBIDDEN', 'HTTP_RATE_LIMITED', 'CANDIDATE_CONNECTION_FAILED', 'VALIDATOR_INTERNAL_ERROR'].includes(reasonCode); }
function makeEvent(sourceId: string, snapshotId: string, before: string, after: string): UrlRewriteTransformationEvent { return { id: randomUUID(), stage: 'url-rewrite', ruleId: 'url.apply-verified-safe-candidate', sourceId, field: 'bookSourceUrl', before, after, reason: '候选地址已通过当前完整验证且未降低可用性。', confidence: 1, reversible: true, metadata: { assessmentStatus: 'verified-safe', verificationLevel: 'full-chain', snapshotId, validatorVersion: URL_REWRITE_VALIDATOR_VERSION, candidateGeneratorVersion: URL_REWRITE_CANDIDATE_GENERATOR_VERSION } }; }
function assessmentsPath(runDir: string): string { return path.join(runDir, 'url-rewrite', 'assessments.json'); }
