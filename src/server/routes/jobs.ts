import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createExportPreview, readValidationSnapshot, shouldIncludeByScope } from '../../core/validation-retention.js';
import { createExportProfile, listExportProfiles, listExportRuns, previewExportFromSnapshot, reexportFromSnapshot, type ExportProfileInput } from '../../core/snapshot-reexport.js';
import { JobStore, jobStore } from '../services/job-store.js';
import type { ArtifactRepository } from '../services/artifact-repository.js';

function buildProgressBlock(done: number, total: number) {
  const safeTotal = Math.max(0, total);
  const safeDone = Math.min(Math.max(0, done), safeTotal);
  return { done: safeDone, total: safeTotal, percent: safeTotal > 0 ? Math.floor((safeDone / safeTotal) * 100) : 0 };
}

const OUTPUT_SCOPE_SCHEMA = z.object({ outputScope: z.enum(['verified-only', 'recommended', 'maximum']) });
const EXPORT_PROFILE_SCHEMA = z.object({
  profileName: z.string().min(1).max(120),
  resultName: z.string().min(1).max(120).refine(value => !/[\\/]/.test(value), '结果名称不能包含路径分隔符'),
  outputScope: z.enum(['verified-only', 'recommended', 'maximum']),
  dedupeMode: z.enum(['keep-all', 'same-url-best', 'comprehensive-best']),
  nameMode: z.enum(['cautious', 'standard', 'pure']),
  groupingMode: z.enum(['preserve', 'auto']),
  appendQualityStars: z.boolean(),
  safeUrlRewrite: z.boolean().optional().default(false),
}).strict();
const EXPORT_BODY_SCHEMA = z.object({ profile: EXPORT_PROFILE_SCHEMA }).strict();

function readJobSnapshot(store: JobStore, id: string) {
  const job = store.get(id);
  if (!job || !job.resultDir) return { error: 'NOT_FOUND' as const };
  const snapshotPath = path.join(job.resultDir, 'reports', 'validation-snapshot.json');
  if (!fs.existsSync(snapshotPath)) return { error: 'SNAPSHOT_NOT_FOUND' as const };
  try {
    return { job, snapshot: readValidationSnapshot(snapshotPath), snapshotPath };
  } catch {
    return { error: 'INVALID_VALIDATION_SNAPSHOT' as const };
  }
}

export function registerJobsRoutes(app: FastifyInstance, store: JobStore = jobStore, artifactRepository?: ArtifactRepository): void {
  app.get('/api/jobs/:id/export-profiles', async (request, reply) => {
    const { id } = request.params as { id: string };
    const result = readJobSnapshot(store, id);
    if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '没有可用的校验结果' } });
    return { success: true, data: listExportProfiles(result.job.resultDir) };
  });

  app.get('/api/jobs/:id/exports', async (request, reply) => {
    const { id } = request.params as { id: string };
    const result = readJobSnapshot(store, id);
    if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '没有可用的校验结果' } });
    return { success: true, data: listExportRuns(result.job.resultDir) };
  });

  app.get('/api/jobs/:id/exports/:exportId', async (request, reply) => {
    const { id, exportId } = request.params as { id: string; exportId: string };
    if (!/^[0-9a-f-]{36}$/i.test(exportId)) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: 'exportId 格式无效' } });
    const result = readJobSnapshot(store, id);
    if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '没有可用的校验结果' } });
    const run = listExportRuns(result.job.resultDir).find(item => item.exportId === exportId);
    if (!run) return reply.status(404).send({ success: false, error: { code: 'EXPORT_NOT_FOUND', message: '导出结果不存在' } });
    return { success: true, data: run };
  });

  app.get('/api/jobs/:id/artifacts', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!store.get(id)) return reply.status(404).send({ success: false, error: { code: 'NOT_FOUND', message: '任务不存在' } });
    return { success: true, data: artifactRepository?.listByJob(id) ?? [] };
  });

  app.get('/api/jobs/:id/validation-snapshot', async (request, reply) => {
    const { id } = request.params as { id: string };
    const result = readJobSnapshot(store, id);
    if ('error' in result) {
      const status = result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404;
      const message = result.error === 'INVALID_VALIDATION_SNAPSHOT' ? '校验快照损坏或不兼容' : '校验快照不存在';
      return reply.status(status).send({ success: false, error: { code: result.error, message } });
    }
    return { success: true, data: result.snapshot };
  });

  app.post('/api/jobs/:id/export-preview', async (request, reply) => {
    const { id } = request.params as { id: string };
    const profileRequest = EXPORT_BODY_SCHEMA.safeParse(request.body);
    if (profileRequest.success) {
      const result = readJobSnapshot(store, id);
      if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '校验快照不存在或已损坏' } });
      try { return { success: true, data: previewExportFromSnapshot(result.snapshot, createExportProfile(result.snapshot, profileRequest.data.profile as ExportProfileInput)) }; }
      catch (error) { return reply.status(400).send({ success: false, error: { code: 'INVALID_EXPORT_PROFILE', message: error instanceof Error ? error.message : '导出方案无效' } }); }
    }
    const parsed = OUTPUT_SCOPE_SCHEMA.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '必须提交合法的导出方案' } });
    const result = readJobSnapshot(store, id);
    if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '校验快照不存在或已损坏' } });
    return { success: true, data: createExportPreview(result.snapshot, parsed.data.outputScope) };
  });

  app.post('/api/jobs/:id/exports', async (request, reply) => {
    const parsed = EXPORT_BODY_SCHEMA.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: '必须提交合法且不含路径/书源列表的导出方案' } });
    const { id } = request.params as { id: string };
    const result = readJobSnapshot(store, id);
    if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '校验快照不存在或已损坏' } });
    try {
      const profile = createExportProfile(result.snapshot, parsed.data.profile as ExportProfileInput);
      const manifest = reexportFromSnapshot(result.snapshot, profile, { runDir: result.job.resultDir, networkPolicy: 'forbid' });
      const artifacts = artifactRepository?.registerExportManifest(app.workspaceRoot, result.job.resultDir, manifest, id) ?? [];
      return { success: true, data: { ...manifest, artifacts: manifest.artifacts.map((artifact, index) => ({ ...artifact, artifactId: artifacts[index]?.artifactId, downloadUrl: artifacts[index] ? `/api/artifacts/${artifacts[index].artifactId}/download` : undefined })) } };
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : 'EXPORT_FAILED';
      return reply.status(500).send({ success: false, error: { code, message: error instanceof Error ? error.message : '新结果生成失败，旧结果没有受到影响。' } });
    }
  });

  // Compatibility endpoint: it now delegates to the same snapshot-v2 engine.
  app.post('/api/jobs/:id/export', async (request, reply) => {
    const parsed = OUTPUT_SCOPE_SCHEMA.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: 'outputScope 必须是 verified-only、recommended 或 maximum' } });
    const { id } = request.params as { id: string };
    const result = readJobSnapshot(store, id);
    if ('error' in result) return reply.status(result.error === 'INVALID_VALIDATION_SNAPSHOT' ? 422 : 404).send({ success: false, error: { code: result.error, message: '校验快照不存在或已损坏' } });
    try {
      const profile = createExportProfile(result.snapshot, {
        profileName: parsed.data.outputScope,
        resultName: `${parsed.data.outputScope}-sources`,
        outputScope: parsed.data.outputScope,
        dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false,
      });
      const manifest = reexportFromSnapshot(result.snapshot, profile, { runDir: result.job.resultDir, networkPolicy: 'forbid' });
      return { success: true, data: { ...createExportPreview(result.snapshot, parsed.data.outputScope), exportId: manifest.exportId, file: `exports/${manifest.exportId}/sources.json` } };
    } catch (error) {
      return reply.status(500).send({ success: false, error: { code: 'EXPORT_FAILED', message: error instanceof Error ? error.message : '新结果生成失败，旧结果没有受到影响。' } });
    }
  });

  app.post('/api/jobs/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!store.cancel(id)) return reply.status(409).send({ success: false, error: { code: 'JOB_NOT_CANCELLABLE', message: '任务已结束或不存在' } });
    return { success: true, data: store.getProgressSnapshot(id) };
  });

  app.get('/api/jobs/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    reply.header('Cache-Control', 'no-store');
    const job = store.get(id);

    if (!job) {
      return reply.status(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: '任务不存在' },
      });
    }

    return {
      success: true,
      data: {
        id: job.id,
        // Compatibility field: older clients know `success`; new clients consume
        // the canonical `progressSnapshot.status` below.
        status: job.status === 'completed' ? 'success' : job.status,
        progress: job.progress,
        createdAt: job.createdAt,
        completedAt: job.completedAt,
        result: job.status === 'completed' ? job.result : undefined,
        error: job.status === 'failed' || job.status === 'cancelled' || job.status === 'interrupted' ? job.error ?? job.failure?.message : undefined,
        errorCode: job.errorCode,
        errorDetails: job.errorDetails,
        snapshotAvailable: job.snapshotAvailable,
        reportAvailable: job.reportAvailable,
        exportAvailable: job.exportAvailable,
        outputCommitted: job.outputCommitted,
        failureStage: job.failureStage,
        progressSnapshot: store.getProgressSnapshot(id),
        // ── Legacy structured progress fields ──
        logs: job.logs,
        phase: job.phase,
        completedPhases: job.completedPhases,
        totalProgress: job.totalProgress,
        phaseProgress: job.phaseProgress,
        connProgress: buildProgressBlock(job.connDone, job.connTotal),
        searchProgress: buildProgressBlock(job.searchDone, job.searchTotal),
        batchProgress: buildProgressBlock(job.batchDone, job.batchTotal),
        resultDir: job.displayResultDir || job.resultDir,
        displayResultDir: job.displayResultDir,
        inputPath: job.inputPath,
      },
    };
  });

  app.get('/api/jobs/:id/events', async (request, reply) => {
    const { id } = request.params as { id: string };

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const sendEvent = (data: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const interval = setInterval(() => {
      const job = store.get(id);
      if (!job) {
        sendEvent({ type: 'error', message: '任务不存在' });
        clearInterval(interval);
        reply.raw.end();
        return;
      }

      sendEvent({
        type: 'progress', id: job.id, status: job.status === 'completed' ? 'success' : job.status,
        phase: job.phase, completedPhases: job.completedPhases, totalProgress: job.totalProgress,
        connProgress: buildProgressBlock(job.connDone, job.connTotal),
        searchProgress: buildProgressBlock(job.searchDone, job.searchTotal),
        logs: job.logs, resultDir: job.displayResultDir || job.resultDir,
      });

      if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled' || job.status === 'interrupted') {
        sendEvent({
          type: job.status === 'completed' ? 'success' : job.status, id: job.id, status: job.status === 'completed' ? 'success' : job.status,
          result: job.result, error: job.error,
          errorCode: job.errorCode, errorDetails: job.errorDetails,
          resultDir: job.displayResultDir || job.resultDir,
          progressSnapshot: store.getProgressSnapshot(id),
        });
        clearInterval(interval);
        reply.raw.end();
      }
    }, 500);

    request.raw.on('close', () => { clearInterval(interval); });
  });
}
