import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanSourceName, NAME_CLEANING_ALGORITHM_VERSION } from './name-cleaning/index.js';
import type { NameDecision } from '../types/analysis.js';
import { autoFixLegadoIssues } from './legado-compat.js';
import { buildDedupePlan, type PersistedDedupeDecision, type UserDedupeMode } from './dedupe-v2.js';
import { assertValidationSnapshot, shouldIncludeByScope, type OutputScope, type ValidationSnapshot } from './validation-retention.js';
import type { BookSource } from '../types/book-source.js';
import { readUrlRewriteAssessments, selectUrlForExport, summarizeUrlRewrites, type UrlRewriteSummary, type UrlRewriteTransformationEvent } from './url-rewrite.js';

export const EXPORT_PROFILE_SCHEMA_VERSION = 1;
export const EXPORT_RUN_MANIFEST_SCHEMA_VERSION = 1;

export type ExportDedupeMode = UserDedupeMode;
export type ExportGroupingMode = 'preserve' | 'auto';
export type ExportRunStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface ExportProfile {
  schemaVersion: number;
  profileId: string;
  profileName: string;
  snapshotId: string;
  snapshotInputHash: string;
  resultName: string;
  outputScope: OutputScope;
  dedupeMode: ExportDedupeMode;
  nameMode: 'cautious' | 'standard' | 'pure';
  groupingMode: ExportGroupingMode;
  appendQualityStars: boolean;
  safeUrlRewrite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExportProfileInput {
  profileName: string;
  resultName: string;
  outputScope: OutputScope;
  dedupeMode: ExportDedupeMode;
  nameMode: 'cautious' | 'standard' | 'pure';
  groupingMode: ExportGroupingMode;
  appendQualityStars: boolean;
  /** Defaults off. A candidate is only applied when a persisted assessment proves full-chain equivalence. */
  safeUrlRewrite?: boolean;
}

export interface ExportPreview {
  snapshotId: string;
  profile: ExportProfile;
  counts: {
    input: number;
    verified: number;
    complexUnverified: number;
    unknown: number;
    hardInvalid: number;
    selectedByScope: number;
    estimatedRemovedByDedupe: number;
    estimatedFinal: number;
    estimatedRenamed: number;
    estimatedRegrouped: number;
  };
  warnings: string[];
  dedupe: ReturnType<typeof buildDedupePlan>['summary'];
}

export interface ExportRunManifest {
  schemaVersion: number;
  exportId: string;
  snapshotId: string;
  snapshotInputHash: string;
  profileId: string;
  status: ExportRunStatus;
  pipelineMode: 'snapshot-v2';
  createdAt: string;
  completedAt?: string;
  contentHash?: string;
  nameCleaningAlgorithmVersion: number;
  summary: {
    snapshotSourceCount: number;
    selectedByScope: number;
    excludedHardInvalid: number;
    excludedByScope: number;
    removedByDedupe: number;
    finalOutputCount: number;
    renamedCount: number;
    regroupedCount: number;
  };
  profile: ExportProfile;
  artifacts: Array<{ name: string; relativePath: string; size: number; sha256: string }>;
  error?: { code: string; message: string };
  dedupe?: ReturnType<typeof buildDedupePlan>['summary'];
  dedupeEvents?: ReturnType<typeof buildDedupePlan>['events'];
  urlRewriteSummary: UrlRewriteSummary;
  urlRewriteEvents?: UrlRewriteTransformationEvent[];
}

export interface ReexportRuntimeOptions {
  runDir: string;
  networkPolicy: 'forbid';
}

export type ReexportResult = ExportRunManifest;

const ALLOWED_PROFILE_KEYS = new Set(['profileName', 'resultName', 'outputScope', 'dedupeMode', 'nameMode', 'groupingMode', 'appendQualityStars', 'safeUrlRewrite']);

/** Creates a profile with no network, path, secret, or source-list fields. */
export function createExportProfile(snapshot: ValidationSnapshot, input: ExportProfileInput): ExportProfile {
  assertValidationSnapshot(snapshot);
  validateProfileInput(input);
  const now = new Date().toISOString();
  return {
    schemaVersion: EXPORT_PROFILE_SCHEMA_VERSION,
    profileId: randomUUID(),
    profileName: input.profileName.trim(),
    snapshotId: snapshot.snapshotId,
    snapshotInputHash: snapshot.inputHash,
    resultName: input.resultName.trim(),
    outputScope: input.outputScope,
    dedupeMode: input.dedupeMode,
    nameMode: input.nameMode,
    groupingMode: input.groupingMode,
    appendQualityStars: input.appendQualityStars,
    safeUrlRewrite: input.safeUrlRewrite === true,
    createdAt: now,
    updatedAt: now,
  };
}

export function previewExportFromSnapshot(snapshot: ValidationSnapshot, profile: ExportProfile, decisions: PersistedDedupeDecision[] = []): ExportPreview {
  validateSnapshotForProfile(snapshot, profile);
  const selected = snapshot.sources.filter(source => source.hardFilterPassed && shouldIncludeByScope(source.assessment.status, profile.outputScope));
  const plan = buildDedupePlan(snapshot, { outputScope: profile.outputScope, dedupeMode: profile.dedupeMode, decisions });
  const deduped = selected.filter(source => plan.members.find(member => member.sourceId === source.sourceId)?.finalKeep);
  return {
    snapshotId: snapshot.snapshotId,
    profile,
    counts: {
      input: snapshot.sourceCount,
      verified: snapshot.summary.verified,
      complexUnverified: snapshot.summary.complexUnverified,
      unknown: snapshot.summary.unknown,
      hardInvalid: snapshot.summary.hardInvalid,
      selectedByScope: selected.length,
      estimatedRemovedByDedupe: selected.length - deduped.length,
      estimatedFinal: deduped.length,
      estimatedRenamed: countRenames(deduped, profile.nameMode),
      estimatedRegrouped: profile.groupingMode === 'auto' ? deduped.length : 0,
    },
    warnings: plan.invalidUrlWarnings.map(warning => warning.message),
    dedupe: plan.summary,
  };
}

/**
 * Offline-only reexport boundary. This module imports no network clients and only accepts
 * `networkPolicy: 'forbid'`; changing the policy is rejected before writing artifacts.
 */
export function reexportFromSnapshot(snapshot: ValidationSnapshot, profile: ExportProfile, options: ReexportRuntimeOptions): ReexportResult {
  if (options.networkPolicy !== 'forbid') throw reexportError('SNAPSHOT_REEXPORT_NETWORK_FORBIDDEN', '重新生成只能在禁止网络的模式下运行');
  validateSnapshotForProfile(snapshot, profile);

  const decisions = readDedupeDecisions(options.runDir);
  const plan = buildDedupePlan(snapshot, { outputScope: profile.outputScope, dedupeMode: profile.dedupeMode, decisions });
  const preview = previewExportFromSnapshot(snapshot, profile, decisions);
  const selected = snapshot.sources.filter(source => source.hardFilterPassed && shouldIncludeByScope(source.assessment.status, profile.outputScope));
  const deduped = selected.filter(source => plan.members.find(member => member.sourceId === source.sourceId)?.finalKeep);
  const assessments = readUrlRewriteAssessments(options.runDir, snapshot);
  const assessmentsBySourceId = new Map(assessments.map(assessment => [assessment.sourceId, assessment]));
  const nameDecisions = new Map(readNameDecisions(options.runDir).map(decision => [decision.sourceFingerprint, decision]));
  const sources = deduped.map(source => ({ sourceId: source.sourceId, bookSource: transformSource(source.originalSource, source.originalName, profile, selectUrlForExport(source, assessmentsBySourceId.get(source.sourceId), profile.safeUrlRewrite, snapshot.snapshotId), nameDecisions.get(source.sourceId.split(':', 1)[0])), score: source.score ?? 0, originalIndex: source.originalIndex }));
  if (profile.appendQualityStars) applyQualityStars(sources, plan);
  const outputSources = sources.map(source => source.bookSource);
  const urlRewriteEvents = deduped.flatMap(source => {
    const assessment = assessmentsBySourceId.get(source.sourceId);
    return assessment && selectUrlForExport(source, assessment, profile.safeUrlRewrite, snapshot.snapshotId) !== (source.originalUrl ?? source.originalSource.bookSourceUrl ?? '') && assessment.transformationEvent ? [assessment.transformationEvent] : [];
  });
  const urlRewriteSummary = summarizeUrlRewrites(snapshot, assessments, profile.safeUrlRewrite, new Set(deduped.map(source => source.sourceId)));
  if (urlRewriteEvents.length !== urlRewriteSummary.applied) throw reexportError('URL_REWRITE_INVARIANT', '安全地址应用记录不完整，未生成导出结果。');
  const exportId = randomUUID();
  const exportsDir = path.join(options.runDir, 'exports');
  const tempDir = path.join(exportsDir, `.tmp-${exportId}`);
  const finalDir = path.join(exportsDir, exportId);
  const createdAt = new Date().toISOString();

  fs.mkdirSync(tempDir, { recursive: true });
  try {
    const sourcesPath = path.join(tempDir, 'sources.json');
    const namedSourcesPath = path.join(tempDir, `${safeArtifactName(profile.resultName)}.json`);
    writeJson(sourcesPath, outputSources);
    writeJson(namedSourcesPath, outputSources);
    // Content hashes identify replayable business output, not a particular runtime snapshot/profile UUID.
    const contentHash = hashJson({ snapshotContentHash: snapshot.snapshotContentHash, inputHash: snapshot.inputHash, profile: businessProfile(profile), nameCleaningAlgorithmVersion: NAME_CLEANING_ALGORITHM_VERSION, sources: outputSources });
    const manifest: ExportRunManifest = {
      schemaVersion: EXPORT_RUN_MANIFEST_SCHEMA_VERSION,
      exportId,
      snapshotId: snapshot.snapshotId,
      snapshotInputHash: snapshot.inputHash,
      profileId: profile.profileId,
      status: 'completed',
      pipelineMode: 'snapshot-v2',
      createdAt,
      completedAt: new Date().toISOString(),
      contentHash,
      nameCleaningAlgorithmVersion: NAME_CLEANING_ALGORITHM_VERSION,
      summary: {
        snapshotSourceCount: snapshot.sourceCount,
        selectedByScope: preview.counts.selectedByScope,
        excludedHardInvalid: snapshot.summary.hardInvalid,
        excludedByScope: snapshot.sourceCount - preview.counts.selectedByScope - snapshot.summary.hardInvalid,
        removedByDedupe: preview.counts.estimatedRemovedByDedupe,
        finalOutputCount: outputSources.length,
        renamedCount: preview.counts.estimatedRenamed,
        regroupedCount: preview.counts.estimatedRegrouped,
      },
      profile,
      dedupe: plan.summary,
      dedupeEvents: plan.events,
      urlRewriteSummary,
      urlRewriteEvents,
      artifacts: [
        { name: 'sources.json', relativePath: 'sources.json', size: fs.statSync(sourcesPath).size, sha256: hashFile(sourcesPath) },
        { name: `${safeArtifactName(profile.resultName)}.json`, relativePath: `${safeArtifactName(profile.resultName)}.json`, size: fs.statSync(namedSourcesPath).size, sha256: hashFile(namedSourcesPath) },
      ],
    };
    writeJson(path.join(tempDir, 'export-manifest.json'), manifest);
    fs.renameSync(tempDir, finalDir);
    try {
      saveProfile(options.runDir, profile);
      updateExportIndex(options.runDir);
    } catch (cause) {
      fs.rmSync(finalDir, { recursive: true, force: true });
      fs.rmSync(path.join(options.runDir, 'export-profiles', `${profile.profileId}.json`), { force: true });
      throw cause;
    }
    return manifest;
  } catch (cause) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw cause;
  }
}

export function listExportRuns(runDir: string): ExportRunManifest[] {
  const exportsDir = path.join(runDir, 'exports');
  if (!fs.existsSync(exportsDir) || !fs.statSync(exportsDir).isDirectory()) return [];
  const manifests: ExportRunManifest[] = [];
  for (const entry of fs.readdirSync(exportsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.tmp-')) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(exportsDir, entry.name, 'export-manifest.json'), 'utf8')) as ExportRunManifest;
      if (manifest.status === 'completed' && manifest.exportId === entry.name) manifests.push(manifest);
    } catch { /* ignore an incomplete/corrupt run while retaining its files */ }
  }
  manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.exportId.localeCompare(a.exportId));
  return manifests;
}

export function listExportProfiles(runDir: string): ExportProfile[] {
  const dir = path.join(runDir, 'export-profiles');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs.readdirSync(dir).filter(name => name.endsWith('.json')).flatMap(name => {
    try { return [JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as ExportProfile]; } catch { return []; }
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function transformSource(source: BookSource, originalName: string | undefined, profile: ExportProfile, selectedUrl: string, manualDecision?: NameDecision): BookSource {
  // The snapshot is immutable evidence. Compatibility repair mutates nested rules,
  // so the export work object must not retain any nested references to the snapshot.
  const transformed = { ...structuredClone(source), bookSourceUrl: selectedUrl };
  const automaticName = cleanSourceName(originalName ?? source.bookSourceName ?? '', { mode: profile.nameMode, sourceIndex: 0 }).selectedName;
  const name = manualDecision?.selectedName || automaticName;
  transformed.bookSourceName = name || transformed.bookSourceName;
  if (profile.groupingMode === 'auto') transformed.bookSourceGroup = categoryForSource(transformed);
  // Export artifacts and manifests must describe the same Legado-safe object.
  autoFixLegadoIssues(transformed as unknown as Record<string, unknown>);
  return transformed;
}

function applyQualityStars(sources: Array<{ sourceId: string; bookSource: BookSource; score: number; originalIndex: number }>, plan: ReturnType<typeof buildDedupePlan>): void {
  const byId = new Map(sources.map(source => [source.sourceId, source]));
  for (const group of plan.groups) {
    // Candidate-only groups must not decorate names. Users explicitly confirm
    // a duplicate group through a non-automatic decision before stars apply.
    if (group.userDecision.type === 'automatic' || group.userDecision.type === 'not-duplicate') continue;
    const kept = group.members.filter(member => member.finalKeep).map(member => byId.get(member.sourceId)).filter((source): source is NonNullable<typeof source> => Boolean(source));
    if (kept.length < 2) continue;
    kept.sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex);
    kept.forEach((source, rank) => {
      const stars = Math.max(0, Math.min(3, kept.length - 1 - rank));
      if (stars && source.bookSource.bookSourceName) source.bookSource.bookSourceName = `${source.bookSource.bookSourceName}${'★'.repeat(stars)}`;
    });
  }
}

function safeArtifactName(value: string): string {
  const name = value.replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || '书源-整理结果';
  return ['sources', 'export-manifest'].includes(name.toLowerCase()) ? `${name}-导出` : name;
}

function categoryForSource(source: BookSource): string {
  switch (source.bookSourceType) {
    case 1: return '有声';
    case 2: return '漫画';
    case 3: return '下载';
    default: return '小说';
  }
}

function countRenames(sources: Array<{ originalSource: BookSource; originalName?: string }>, mode: ExportProfile['nameMode']): number {
  return sources.filter(source => cleanSourceName(source.originalName ?? source.originalSource.bookSourceName ?? '', { mode, sourceIndex: 0 }).selectedName !== source.originalSource.bookSourceName).length;
}

function readNameDecisions(runDir: string): NameDecision[] {
  const filePath = path.join(runDir, 'reports', 'name-decisions.json');
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isNameDecision) : [];
  } catch { return []; }
}

function isNameDecision(value: unknown): value is NameDecision & { sourceFingerprint: string } {
  if (!value || typeof value !== 'object') return false;
  const decision = value as Partial<NameDecision>;
  return typeof decision.sourceIndex === 'number' && typeof decision.sourceFingerprint === 'string' && typeof decision.selectedName === 'string' && decision.selectedName.trim().length > 0 && typeof decision.reason === 'string' && ['original', 'cautious', 'standard', 'pure', 'manual'].includes(String(decision.selectedMode));
}

function validateSnapshotForProfile(snapshot: ValidationSnapshot, profile: ExportProfile): void {
  assertValidationSnapshot(snapshot);
  if (snapshot.snapshotId !== profile.snapshotId) throw reexportError('SNAPSHOT_HASH_MISMATCH', '导出方案不属于当前校验快照');
  if (snapshot.inputHash !== profile.snapshotInputHash) throw reexportError('SNAPSHOT_HASH_MISMATCH', '校验快照内容哈希不匹配');
  if (snapshot.sourceCount !== snapshot.sources.length) throw reexportError('SNAPSHOT_COUNT_MISMATCH', '校验快照数量不一致');
  const count = snapshot.summary.verified + snapshot.summary.complexUnverified + snapshot.summary.unknown + snapshot.summary.hardInvalid;
  if (count !== snapshot.sourceCount) throw reexportError('SNAPSHOT_COUNT_MISMATCH', '校验快照状态数量不一致');
}

function validateProfileInput(input: ExportProfileInput): void {
  const keys = Object.keys(input);
  if (keys.some(key => !ALLOWED_PROFILE_KEYS.has(key))) throw reexportError('INVALID_EXPORT_PROFILE', '导出方案包含不允许的字段');
  if (!input.profileName.trim() || !input.resultName.trim() || /[\\/]/.test(input.resultName)) throw reexportError('INVALID_EXPORT_PROFILE', '导出方案名称无效');
  if (!['verified-only', 'recommended', 'maximum'].includes(input.outputScope)) throw reexportError('INVALID_EXPORT_PROFILE', '保留范围无效');
  if (!['keep-all', 'same-url-best', 'comprehensive-best'].includes(input.dedupeMode)) throw reexportError('INVALID_EXPORT_PROFILE', '去重方式无效');
  if (!['cautious', 'standard', 'pure'].includes(input.nameMode)) throw reexportError('INVALID_EXPORT_PROFILE', '名称方式无效');
  if (!['preserve', 'auto'].includes(input.groupingMode) || typeof input.appendQualityStars !== 'boolean' || (input.safeUrlRewrite !== undefined && typeof input.safeUrlRewrite !== 'boolean')) throw reexportError('INVALID_EXPORT_PROFILE', '分组、星级或安全地址设置无效');
}

export function readDedupeDecisions(runDir: string): PersistedDedupeDecision[] {
  const filePath = path.join(runDir, 'dedupe-decisions.json');
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(isPersistedDedupeDecision)) throw reexportError('DEDUPE_DECISIONS_CORRUPTED', '去重决策文件格式错误');
    return parsed;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) throw error;
    throw reexportError('DEDUPE_DECISIONS_CORRUPTED', '去重决策文件损坏，未应用任何人工覆盖。');
  }
}

export function writeDedupeDecisions(runDir: string, decisions: PersistedDedupeDecision[]): void {
  writeJsonAtomic(path.join(runDir, 'dedupe-decisions.json'), decisions);
}

function isPersistedDedupeDecision(value: unknown): value is PersistedDedupeDecision {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<PersistedDedupeDecision>;
  if (item.schemaVersion !== 1 || typeof item.snapshotId !== 'string' || typeof item.groupId !== 'string' || typeof item.algorithmVersion !== 'string' || !['keep-all', 'same-url-best', 'comprehensive-best'].includes(String(item.dedupeMode)) || !Array.isArray(item.memberSourceIds) || !item.memberSourceIds.every(id => typeof id === 'string') || typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string') return false;
  const decision = item.decision;
  return Boolean(decision && typeof decision === 'object' && ['automatic', 'keep-all', 'not-duplicate', 'keep-selected'].includes((decision as { type?: unknown }).type as string) && ((decision as { type?: unknown }).type !== 'keep-selected' || (Array.isArray((decision as { sourceIds?: unknown }).sourceIds) && (decision as { sourceIds: unknown[] }).sourceIds.length > 0 && (decision as { sourceIds: unknown[] }).sourceIds.every(id => typeof id === 'string'))));
}

function saveProfile(runDir: string, profile: ExportProfile): void {
  const dir = path.join(runDir, 'export-profiles');
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, `${profile.profileId}.json`), profile);
}

function updateExportIndex(runDir: string): void {
  const entries = listExportRuns(runDir).map(run => ({ exportId: run.exportId, profileId: run.profileId, createdAt: run.createdAt, finalOutputCount: run.summary.finalOutputCount }));
  writeJsonAtomic(path.join(runDir, 'export-index.json'), entries);
}

function businessProfile(profile: ExportProfile) {
  return {
    schemaVersion: profile.schemaVersion,
    profileName: profile.profileName,
    resultName: profile.resultName,
    outputScope: profile.outputScope,
    dedupeMode: profile.dedupeMode,
    nameMode: profile.nameMode,
    groupingMode: profile.groupingMode,
    appendQualityStars: profile.appendQualityStars,
    safeUrlRewrite: profile.safeUrlRewrite,
  };
}

function writeJson(filePath: string, value: unknown): void { fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8'); }
function writeJsonAtomic(filePath: string, value: unknown): void {
  const temp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try { writeJson(temp, value); fs.renameSync(temp, filePath); } finally { fs.rmSync(temp, { force: true }); }
}
function hashJson(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function hashFile(filePath: string): string { return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'); }
function reexportError(code: string, message: string): Error & { code: string } { return Object.assign(new Error(message), { code }); }
