import type { FastifyInstance } from 'fastify';
import fs from 'fs-extra';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { z } from 'zod';
import { createProgressSnapshot, type JobProgressSnapshot } from '../../contracts/job-progress.js';
import pLimit from 'p-limit';
import { randomUUID } from 'node:crypto';
import { resolveSafeOutputDir, OUTPUT_RESERVED_DIRS, assertNoSymlinkEscape, assertWithinRoot, getResultsRoot } from '../security/file-boundary.js';
import { readValidationSnapshot } from '../../core/validation-retention.js';
import { createExportProfile, listExportProfiles, listExportRuns, previewExportFromSnapshot, readDedupeDecisions, reexportFromSnapshot, writeDedupeDecisions, type ExportProfileInput } from '../../core/snapshot-reexport.js';
import { buildDedupePlan, DEDUPE_ALGORITHM_VERSION, validateDecisionForGroup, type DuplicateUserDecision, type PersistedDedupeDecision } from '../../core/dedupe-v2.js';
import { assessUrlRewrite, generateConservativeUrlRewriteCandidate, readUrlRewriteAssessments, summarizeUrlRewrites, writeUrlRewriteAssessments, type UrlRewriteValidationRunner } from '../../core/url-rewrite.js';
import type { ArtifactRepository } from '../services/artifact-repository.js';

function resolveResultDir(dirParam: string, workspaceRoot: string, _reply: { status: (code: number) => { send: (body: unknown) => void } }): string | null {
  try {
    const resolved = resolveSafeOutputDir(dirParam, workspaceRoot);
    // Verify no symlink escape in output dir
    assertNoSymlinkEscape(resolved.absolutePath, workspaceRoot);
    return resolved.absolutePath;
  } catch (err: unknown) {
    _reply.status(403).send({
      success: false,
      error: { code: 'FORBIDDEN', message: err instanceof Error ? err.message : '目录参数不合法' },
    });
    return null;
  }
}

const NAME_DECISIONS_SCHEMA = z.array(z.object({
  sourceIndex: z.number().int().min(0),
  selectedName: z.string().trim().min(1).max(512),
  selectedMode: z.enum(['original', 'cautious', 'standard', 'pure', 'manual']),
  reason: z.string().trim().min(1).max(512),
  sourceFingerprint: z.string().length(16),
})).max(10000);
const DEDUPE_DECISIONS_SCHEMA = z.array(z.object({
  groupId: z.number().int().min(0),
  retainedIndices: z.array(z.number().int().min(0)).max(10000),
  notDuplicate: z.boolean().optional(),
  reason: z.string().trim().min(1).max(512),
  groupFingerprint: z.string().length(16),
})).max(10000);
const REEXPORT_PROFILE_SCHEMA = z.object({
  profileName: z.string().min(1).max(120),
  resultName: z.string().min(1).max(120).refine(value => !/[\\/]/.test(value), '结果名称不能包含路径分隔符'),
  outputScope: z.enum(['verified-only', 'recommended', 'maximum']),
  dedupeMode: z.enum(['keep-all', 'same-url-best', 'comprehensive-best']),
  nameMode: z.enum(['cautious', 'standard', 'pure']),
  groupingMode: z.enum(['preserve', 'auto']),
  appendQualityStars: z.boolean(),
  safeUrlRewrite: z.boolean().optional().default(false),
}).strict();
const REEXPORT_REQUEST_SCHEMA = z.object({ profile: REEXPORT_PROFILE_SCHEMA }).strict();
const DEDUPE_MODE_SCHEMA = z.enum(['keep-all', 'same-url-best', 'comprehensive-best']);
const DEDUPE_DECISION_SCHEMA = z.discriminatedUnion('type', [
  z.object({ type: z.literal('automatic') }).strict(),
  z.object({ type: z.literal('keep-selected'), sourceIds: z.array(z.string().min(1).max(256)).min(1).max(10000) }).strict(),
  z.object({ type: z.literal('keep-all') }).strict(),
  z.object({ type: z.literal('not-duplicate') }).strict(),
]);
const DEDUPE_DECISION_REQUEST_SCHEMA = z.object({ outputScope: z.enum(['verified-only', 'recommended', 'maximum']), dedupeMode: DEDUPE_MODE_SCHEMA, decision: DEDUPE_DECISION_SCHEMA }).strict();
const touchUrlRewriteJob = (job: UrlRewriteJob) => { job.revision++; job.updatedAt = new Date().toISOString(); };

interface UrlRewriteJob {
  id: string;
  revision: number;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  totalCandidates: number;
  completed: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  error?: string;
  cancelled: boolean;
  runDir: string;
  summary?: ReturnType<typeof summarizeUrlRewrites>;
}

function urlRewriteProgress(job: UrlRewriteJob): JobProgressSnapshot {
  const stage = job.status === 'completed' ? 'completed' : job.status === 'failed' ? 'failed' : job.status === 'cancelled' ? 'cancelled' : 'validating';
  return createProgressSnapshot({
    jobId: job.id, jobType: 'url-rewrite', revision: job.revision, status: job.status,
    stage, completedSources: job.completed, totalSources: job.totalCandidates,
    stageCompleted: job.completed, stageTotal: job.totalCandidates,
    message: job.status === 'cancelled' ? '候选验证已取消' : job.status === 'failed' ? '候选验证失败' : job.status === 'completed' ? '候选验证完成' : '正在验证候选地址',
    artifacts: { snapshotAvailable: true, reportAvailable: job.status === 'completed', exportAvailable: false, outputCommitted: false },
    startedAt: job.createdAt, updatedAt: job.updatedAt, finishedAt: job.completedAt,
    failure: job.status === 'failed' ? { code: 'URL_REWRITE_FAILED', message: job.error ?? '候选验证失败', stage: 'failed', retryable: true } : job.status === 'cancelled' ? { code: 'URL_REWRITE_CANCELLED', message: '候选验证已取消', stage: 'cancelled', retryable: true } : undefined,
  });
}

function reexportProgress(exportId: string, totalSources: number, createdAt: string): JobProgressSnapshot {
  return createProgressSnapshot({
    jobId: exportId, jobType: 'reexport', revision: 1, status: 'completed', stage: 'completed',
    completedSources: totalSources, totalSources, stageCompleted: totalSources, stageTotal: totalSources,
    message: '离线重新导出完成', artifacts: { snapshotAvailable: true, reportAvailable: true, exportAvailable: true, outputCommitted: true },
    startedAt: createdAt, updatedAt: createdAt, finishedAt: createdAt,
  });
}

async function readDecisionFile(filePath: string): Promise<unknown[]> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf-8'));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function registerResultsRoutes(app: FastifyInstance, options: { urlRewriteValidator?: UrlRewriteValidationRunner; artifactRepository?: ArtifactRepository } = {}): void {
  const urlRewriteJobs = new Map<string, UrlRewriteJob>();
  app.get('/api/results/:dir/reexports', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir) return;
    const snapshotPath = path.join(runDir, 'reports', 'validation-snapshot.json');
    if (!fs.existsSync(snapshotPath)) return reply.status(404).send({ success: false, error: { code: 'SNAPSHOT_NOT_FOUND', message: '没有找到可用的校验结果，需要先执行一次校验。' } });
    try {
      const snapshot = readValidationSnapshot(snapshotPath);
      return { success: true, data: { snapshot: { snapshotId: snapshot.snapshotId, createdAt: snapshot.createdAt, sourceCount: snapshot.sourceCount, summary: snapshot.summary }, profiles: listExportProfiles(runDir), exports: listExportRuns(runDir) } };
    } catch { return reply.status(422).send({ success: false, error: { code: 'SNAPSHOT_CORRUPTED', message: '校验结果文件不完整，无法重新生成。旧结果仍然可用。' } }); }
  });

  app.get('/api/results/:dir/artifacts', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir) return;
    return { success: true, data: options.artifactRepository?.listWithin(dir) ?? [] };
  });

  app.post('/api/results/:dir/reexport-preview', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    const parsed = REEXPORT_REQUEST_SCHEMA.safeParse(request.body);
    if (!runDir) return;
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '导出方案无效' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      return { success: true, data: previewExportFromSnapshot(snapshot, createExportProfile(snapshot, parsed.data.profile as ExportProfileInput), readDedupeDecisions(runDir)) };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'SNAPSHOT_CORRUPTED', message: error instanceof Error ? error.message : '校验快照不可用' } }); }
  });

  app.post('/api/results/:dir/reexports', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    const parsed = REEXPORT_REQUEST_SCHEMA.safeParse(request.body);
    if (!runDir) return;
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '导出方案无效' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const profile = createExportProfile(snapshot, parsed.data.profile as ExportProfileInput);
      const manifest = reexportFromSnapshot(snapshot, profile, { runDir, networkPolicy: 'forbid' });
      const artifacts = options.artifactRepository?.registerExportManifest(app.workspaceRoot, runDir, manifest) ?? [];
      return { success: true, data: { ...manifest, artifacts: manifest.artifacts.map((artifact, index) => ({ ...artifact, artifactId: artifacts[index]?.artifactId, downloadUrl: artifacts[index] ? `/api/artifacts/${artifacts[index].artifactId}/download` : undefined })), progressSnapshot: reexportProgress(manifest.exportId, snapshot.sourceCount, manifest.createdAt) } };
    } catch (error) { return reply.status(500).send({ success: false, error: { code: 'REEXPORT_FAILED', message: error instanceof Error ? error.message : '新结果生成失败，旧结果没有受到影响。' } }); }
  });

  app.get('/api/results/:dir/url-rewrite/summary', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir) return;
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const assessments = readUrlRewriteAssessments(runDir, snapshot);
      return { success: true, data: summarizeUrlRewrites(snapshot, assessments, false) };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'URL_REWRITE_DATA_UNAVAILABLE', message: error instanceof Error ? error.message : '无法读取地址安全评估。' } }); }
  });

  app.get('/api/results/:dir/url-rewrite/assessments', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir) return;
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      return { success: true, data: readUrlRewriteAssessments(runDir, snapshot) };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'URL_REWRITE_DATA_UNAVAILABLE', message: error instanceof Error ? error.message : '无法读取地址安全评估。' } }); }
  });

  app.get('/api/results/:dir/url-rewrite/assessments/:sourceId', async (request, reply) => {
    const { dir, sourceId } = request.params as { dir: string; sourceId: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir || !/^[A-Za-z0-9:_-]{1,256}$/.test(sourceId)) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '书源标识无效。' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const assessment = readUrlRewriteAssessments(runDir, snapshot).find(item => item.sourceId === sourceId);
      if (!assessment) return reply.status(404).send({ success: false, error: { code: 'URL_REWRITE_ASSESSMENT_NOT_FOUND', message: '尚未找到该书源的地址评估。' } });
      return { success: true, data: assessment };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'URL_REWRITE_DATA_UNAVAILABLE', message: error instanceof Error ? error.message : '无法读取地址安全评估。' } }); }
  });

  app.post('/api/results/:dir/url-rewrite/preview', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir || !z.object({}).strict().safeParse(request.body ?? {}).success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '候选预览请求无效。' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const existing = new Map(readUrlRewriteAssessments(runDir, snapshot).map(item => [item.sourceId, item]));
      const assessments = snapshot.sources.map(source => existing.get(source.sourceId) ?? (() => {
        const originalUrl = source.originalUrl ?? source.originalSource.bookSourceUrl ?? '';
        const candidate = generateConservativeUrlRewriteCandidate(originalUrl);
        return { schemaVersion: 1, sourceId: source.sourceId, snapshotId: snapshot.snapshotId, sourceContentHash: '', originalUrl, candidateUrl: candidate.candidateUrl, status: candidate.status, verificationLevel: 'none' as const, reasonCode: candidate.reasonCode, reason: candidate.reason, validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1', ssrfPolicyVersion: 'secure-http-client-v1', createdAt: new Date().toISOString() };
      })());
      return { success: true, data: { summary: summarizeUrlRewrites(snapshot, assessments, false), assessments } };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'URL_REWRITE_PREVIEW_FAILED', message: error instanceof Error ? error.message : '无法生成地址候选预览。' } }); }
  });

  app.post('/api/results/:dir/url-rewrite/validate', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir || !z.object({}).strict().safeParse(request.body ?? {}).success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '候选验证请求无效。' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const candidates = snapshot.sources.filter(source => generateConservativeUrlRewriteCandidate(source.originalUrl ?? source.originalSource.bookSourceUrl ?? '').status === 'candidate-generated');
      if (candidates.length > 1_000) return reply.status(422).send({ success: false, error: { code: 'URL_REWRITE_CANDIDATE_LIMIT', message: '候选地址过多，请分批验证；当前单次最多验证 1,000 条。' } });
      const now = new Date().toISOString();
      const job: UrlRewriteJob = { id: randomUUID(), revision: 1, status: 'pending', totalCandidates: candidates.length, completed: 0, createdAt: now, updatedAt: now, cancelled: false, runDir };
      urlRewriteJobs.set(job.id, job);
      void (async () => {
        job.status = 'running'; touchUrlRewriteJob(job);
        try {
          const limit = pLimit(4);
          const assessments = await Promise.all(candidates.map(source => limit(async () => {
            if (job.cancelled) return undefined;
            const assessment = await assessUrlRewrite(snapshot, source, new Date(), undefined, options.urlRewriteValidator);
            if (job.cancelled) return undefined;
            job.completed++; touchUrlRewriteJob(job);
            return assessment;
          })));
          if (job.cancelled) return;
          const completed = assessments.filter((item): item is NonNullable<typeof item> => Boolean(item));
          writeUrlRewriteAssessments(runDir, snapshot.snapshotId, completed);
          job.summary = summarizeUrlRewrites(snapshot, completed, false);
          job.status = 'completed'; job.completedAt = new Date().toISOString(); touchUrlRewriteJob(job);
        } catch (error) {
          if (job.cancelled) return;
          job.status = 'failed'; job.completedAt = new Date().toISOString(); job.error = error instanceof Error ? error.message : '候选验证失败'; touchUrlRewriteJob(job);
        }
      })();
      return { success: true, data: { jobId: job.id, status: job.status, totalCandidates: job.totalCandidates, completed: job.completed, progressSnapshot: urlRewriteProgress(job) } };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'URL_REWRITE_VALIDATION_FAILED', message: error instanceof Error ? error.message : '候选验证未启动，原地址没有被修改。' } }); }
  });

  app.get('/api/results/:dir/url-rewrite/jobs/:jobId', async (request, reply) => {
    const { dir, jobId } = request.params as { dir: string; jobId: string };
    if (!resolveResultDir(dir, app.workspaceRoot, reply)) return;
    const job = urlRewriteJobs.get(jobId);
    if (!job || job.runDir !== resolveResultDir(dir, app.workspaceRoot, reply)) return reply.status(404).send({ success: false, error: { code: 'URL_REWRITE_JOB_NOT_FOUND', message: '候选验证任务不存在或已过期。' } });
    reply.header('Cache-Control', 'no-store');
    return { success: true, data: { id: job.id, status: job.status, totalCandidates: job.totalCandidates, completed: job.completed, createdAt: job.createdAt, completedAt: job.completedAt, error: job.error, summary: job.summary, progressSnapshot: urlRewriteProgress(job) } };
  });

  app.post('/api/results/:dir/url-rewrite/jobs/:jobId/cancel', async (request, reply) => {
    const { dir, jobId } = request.params as { dir: string; jobId: string };
    if (!resolveResultDir(dir, app.workspaceRoot, reply) || !z.object({}).strict().safeParse(request.body ?? {}).success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '取消请求无效。' } });
    const job = urlRewriteJobs.get(jobId);
    if (!job || job.runDir !== resolveResultDir(dir, app.workspaceRoot, reply)) return reply.status(404).send({ success: false, error: { code: 'URL_REWRITE_JOB_NOT_FOUND', message: '候选验证任务不存在或已过期。' } });
    if (!['pending', 'running'].includes(job.status)) return reply.status(409).send({ success: false, error: { code: 'URL_REWRITE_JOB_NOT_CANCELLABLE', message: '候选验证任务无法取消。' } });
    job.cancelled = true;
    job.status = 'cancelled';
    job.completedAt = new Date().toISOString();
    touchUrlRewriteJob(job);
    return { success: true, data: { jobId, status: 'cancelled', progressSnapshot: urlRewriteProgress(job) } };
  });

  app.get('/api/results/:dir/dedupe-summary', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    const query = z.object({ outputScope: z.enum(['verified-only', 'recommended', 'maximum']).default('recommended'), dedupeMode: DEDUPE_MODE_SCHEMA.default('keep-all') }).safeParse(request.query);
    if (!runDir || !query.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '去重预览参数无效' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      return { success: true, data: buildDedupePlan(snapshot, { ...query.data, decisions: readDedupeDecisions(runDir) }).summary };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'SNAPSHOT_OR_DECISION_CORRUPTED', message: error instanceof Error ? error.message : '去重数据无法读取' } }); }
  });

  app.get('/api/results/:dir/dedupe-groups', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    const query = z.object({ outputScope: z.enum(['verified-only', 'recommended', 'maximum']).default('recommended'), dedupeMode: DEDUPE_MODE_SCHEMA.default('keep-all') }).safeParse(request.query);
    if (!runDir || !query.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '去重预览参数无效' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      return { success: true, data: buildDedupePlan(snapshot, { ...query.data, decisions: readDedupeDecisions(runDir) }).groups };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'SNAPSHOT_OR_DECISION_CORRUPTED', message: error instanceof Error ? error.message : '去重数据无法读取' } }); }
  });

  app.get('/api/results/:dir/dedupe-groups/:groupId', async (request, reply) => {
    const { dir, groupId } = request.params as { dir: string; groupId: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    const query = z.object({ outputScope: z.enum(['verified-only', 'recommended', 'maximum']).default('recommended'), dedupeMode: DEDUPE_MODE_SCHEMA.default('keep-all') }).safeParse(request.query);
    if (!runDir || !query.success || !/^[a-f0-9]{20}$/i.test(groupId)) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '重复组请求无效' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const group = buildDedupePlan(snapshot, { ...query.data, decisions: readDedupeDecisions(runDir) }).groups.find(item => item.groupId === groupId);
      if (!group) return reply.status(404).send({ success: false, error: { code: 'DEDUPE_GROUP_NOT_FOUND', message: '当前方案中不存在该重复组' } });
      return { success: true, data: group };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'SNAPSHOT_OR_DECISION_CORRUPTED', message: error instanceof Error ? error.message : '去重数据无法读取' } }); }
  });

  app.put('/api/results/:dir/dedupe-groups/:groupId/decision', async (request, reply) => {
    const { dir, groupId } = request.params as { dir: string; groupId: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    const parsed = DEDUPE_DECISION_REQUEST_SCHEMA.safeParse(request.body);
    if (!runDir || !parsed.success || !/^[a-f0-9]{20}$/i.test(groupId)) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '去重决策请求无效' } });
    try {
      const snapshot = readValidationSnapshot(path.join(runDir, 'reports', 'validation-snapshot.json'));
      const decisions = readDedupeDecisions(runDir);
      const plan = buildDedupePlan(snapshot, { outputScope: parsed.data.outputScope, dedupeMode: parsed.data.dedupeMode, decisions });
      const group = plan.groups.find(item => item.groupId === groupId);
      if (!group) return reply.status(409).send({ success: false, error: { code: 'STALE_DEDUPE_GROUP', message: '重复组已变化，请重新查看后再操作。' } });
      validateDecisionForGroup(group, parsed.data.decision as DuplicateUserDecision);
      const now = new Date().toISOString();
      const previous = decisions.find(item => item.groupId === groupId);
      const next: PersistedDedupeDecision = { schemaVersion: 1, snapshotId: snapshot.snapshotId, groupId, algorithmVersion: DEDUPE_ALGORITHM_VERSION, dedupeMode: parsed.data.dedupeMode, decision: parsed.data.decision as DuplicateUserDecision, memberSourceIds: group.members.map(member => member.sourceId).sort(), createdAt: previous?.createdAt ?? now, updatedAt: now };
      writeDedupeDecisions(runDir, [...decisions.filter(item => item.groupId !== groupId), next]);
      return { success: true, data: next };
    } catch (error) { return reply.status(422).send({ success: false, error: { code: 'DEDUPE_DECISION_FAILED', message: error instanceof Error ? error.message : '去重决策未保存' } }); }
  });

  app.delete('/api/results/:dir/dedupe-groups/:groupId/decision', async (request, reply) => {
    const { dir, groupId } = request.params as { dir: string; groupId: string };
    const runDir = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!runDir || !/^[a-f0-9]{20}$/i.test(groupId)) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '重复组标识无效' } });
    try { const decisions = readDedupeDecisions(runDir); writeDedupeDecisions(runDir, decisions.filter(item => item.groupId !== groupId)); return { success: true, data: { groupId, decision: { type: 'automatic' } } }; }
    catch (error) { return reply.status(422).send({ success: false, error: { code: 'DEDUPE_DECISION_FAILED', message: error instanceof Error ? error.message : '去重决策未更新' } }); }
  });

  // List output directories — any directory under project root that contains reports/summary.json
  app.get('/api/results', async () => {
    const cwd = app.workspaceRoot;
    const dirs: { name: string; path: string; summary?: unknown }[] = [];
    const entries = await fs.readdir(cwd, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      if (OUTPUT_RESERVED_DIRS.has(e.name)) continue;
      const dirPath = path.join(cwd, e.name);
      const relPath = path.relative(cwd, dirPath).replace(/\\/g, '/');
      const summaryPath = path.join(dirPath, 'reports', 'summary.json');
      try {
        const raw = await fs.readFile(summaryPath, 'utf-8');
        dirs.push({ name: e.name, path: relPath, summary: JSON.parse(raw) });
      } catch {
        // No summary.json = not a tool output directory, skip
        continue;
      }
    }
    return { success: true, data: { outputs: dirs } };
  });

  // Load a specific report directory
  app.get('/api/results/:dir', async (request, _reply) => {
    const { dir } = request.params as { dir: string };
    const absPath = resolveResultDir(dir, app.workspaceRoot, _reply);
    if (!absPath) return;

    const reportDir = path.join(absPath, 'reports');
    const files: Record<string, unknown> = {};
    for (const file of ['summary.json', 'sources.json', 'structural-invalid.json', 'duplicates.json']) {
      try {
        files[file] = JSON.parse(await fs.readFile(path.join(reportDir, file), 'utf-8'));
      } catch { files[file] = null; }
    }
    return { success: true, data: { dir, files } };
  });

  // Saved human decisions live in the already-safe result report directory.
  // They are structured audit artifacts; callers pass them to a subsequent process run to apply them.
  app.get('/api/results/:dir/name-decisions', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const absPath = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!absPath) return;
    try { return { success: true, data: await readDecisionFile(path.join(absPath, 'reports', 'name-decisions.json')) }; }
    catch (error: unknown) { return reply.status(500).send({ success: false, error: { code: 'READ_ERROR', message: error instanceof Error ? error.message : '无法读取名称决策' } }); }
  });
  app.post('/api/results/:dir/name-decisions', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const absPath = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!absPath) return;
    const parsed = NAME_DECISIONS_SCHEMA.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: parsed.error.errors[0]?.message ?? '名称决策格式错误' } });
    await fs.writeFile(path.join(absPath, 'reports', 'name-decisions.json'), JSON.stringify(parsed.data, null, 2), 'utf-8');
    return { success: true, data: parsed.data };
  });
  app.get('/api/results/:dir/dedupe-decisions', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const absPath = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!absPath) return;
    try { return { success: true, data: await readDecisionFile(path.join(absPath, 'reports', 'dedupe-decisions.json')) }; }
    catch (error: unknown) { return reply.status(500).send({ success: false, error: { code: 'READ_ERROR', message: error instanceof Error ? error.message : '无法读取去重决策' } }); }
  });
  app.post('/api/results/:dir/dedupe-decisions', async (request, reply) => {
    const { dir } = request.params as { dir: string };
    const absPath = resolveResultDir(dir, app.workspaceRoot, reply);
    if (!absPath) return;
    const parsed = DEDUPE_DECISIONS_SCHEMA.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: parsed.error.errors[0]?.message ?? '去重决策格式错误' } });
    await fs.writeFile(path.join(absPath, 'reports', 'dedupe-decisions.json'), JSON.stringify(parsed.data, null, 2), 'utf-8');
    return { success: true, data: parsed.data };
  });

  // ── Audit endpoints ──

  app.get('/api/results/summary', async (request, _reply) => {
    const { dir } = request.query as { dir?: string };
    const outDir = dir || 'output-verify';
    const absPath = resolveResultDir(outDir, app.workspaceRoot, _reply);
    if (!absPath) return;

    const filePath = path.join(absPath, 'reports', 'summary.json');
    try {
      return { success: true, data: JSON.parse(await fs.readFile(filePath, 'utf-8')) };
    } catch {
      return _reply.status(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'summary.json not found' } });
    }
  });

  app.get('/api/results/consistency', async (request, _reply) => {
    const { dir } = request.query as { dir?: string };
    const outDir = dir || 'output-verify';
    const absPath = resolveResultDir(outDir, app.workspaceRoot, _reply);
    if (!absPath) return;

    const filePath = path.join(absPath, 'reports', 'output-consistency.json');
    try {
      return { success: true, data: JSON.parse(await fs.readFile(filePath, 'utf-8')) };
    } catch {
      return _reply.status(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'output-consistency.json not found' } });
    }
  });

  app.get('/api/results/issues', async (request, _reply) => {
    const { dir } = request.query as { dir?: string };
    const outDir = dir || 'output-verify';
    const absPath = resolveResultDir(outDir, app.workspaceRoot, _reply);
    if (!absPath) return;

    const reportDir = path.join(absPath, 'reports');
    const loadJson = async (name: string) => {
      try { return JSON.parse(await fs.readFile(path.join(reportDir, name), 'utf-8')); } catch { return null; }
    };
    const [consistency, dirtyNames, groupMismatches, cleanedGroupDiffs, duplicates, structuralInvalid, unavailable, risky] =
      await Promise.all([
        loadJson('output-consistency.json'), loadJson('dirty-names.json'), loadJson('group-mismatches.json'),
        loadJson('cleaned-vs-groups-diff.json'), loadJson('duplicates.json'), loadJson('structural-invalid.json'),
        loadJson('unavailable.json'), loadJson('risky.json'),
      ]);
    return {
      success: true,
      data: {
        consistency, dirtyNames: dirtyNames || [], groupMismatches: groupMismatches || [],
        cleanedGroupDiffs: cleanedGroupDiffs || [], duplicateRisks: (duplicates || []).filter((g: { reason?: string }) => g.reason?.includes('RISK')),
        duplicates: duplicates || [], structuralInvalid: structuralInvalid || [], unavailable: unavailable || [], risky: risky || [],
      },
    };
  });

  app.get('/api/results/source/:index', async (request, _reply) => {
    const { index } = request.params as { index: string };
    const { dir } = request.query as { dir?: string };
    const outDir = dir || 'output-verify';
    const absPath = resolveResultDir(outDir, app.workspaceRoot, _reply);
    if (!absPath) return;

    const idx = parseInt(index, 10);
    const filePath = path.join(absPath, 'reports', 'sources.json');
    try {
      const sources = JSON.parse(await fs.readFile(filePath, 'utf-8')) as { index: number }[];
      const source = sources.find((s) => s.index === idx);
      if (!source) return _reply.status(404).send({ success: false, error: { code: 'NOT_FOUND', message: `Source index ${idx} not found` } });
      return { success: true, data: source };
    } catch {
      return _reply.status(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'sources.json not found' } });
    }
  });
}
