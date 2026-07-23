import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { processSources } from '../../core/process.js';
import { JobStore, jobStore } from '../services/job-store.js';
import type { ArtifactRepository } from '../services/artifact-repository.js';
import type { ProcessOptions } from '../../types/analysis.js';
import { resolveSafeInputPath, resolveSafeOutputDir } from '../security/paths.js';
import { normalizeValidateMode } from '../../core/batch-validate.js';
import type { BatchValidationMode } from '../../types/book-source.js';
import { splitProcessOptions, type SimpleProcessOptions } from '../../contracts/simple-process-options.js';
import { FetchRemoteError } from '../../core/fetch-remote.js';
import { z } from 'zod';

const SIMPLE_PROCESS_OPTIONS_SCHEMA = z.object({
  schemaVersion: z.literal(1),
  outputScope: z.enum(['verified-only', 'recommended', 'maximum']),
  dedupeMode: z.enum(['keep-all', 'same-url-best', 'comprehensive-best']),
  nameMode: z.enum(['cautious', 'standard', 'pure']),
  groupingMode: z.enum(['preserve', 'auto']),
  resultName: z.string().min(1, '需要结果名称').max(256, '结果名称过长'),
  advanced: z.object({
    validationMode: z.enum(['reuse-snapshot', 'revalidate']),
    concurrency: z.enum(['auto', 'stable', 'fast']),
    appendQualityStars: z.boolean(),
  }),
});

const PROCESS_BODY_SCHEMA = z.object({
  inputPath: z.string().min(1, '需要输入路径').max(4096, '输入路径过长'),
  simpleOptions: SIMPLE_PROCESS_OPTIONS_SCHEMA.optional(),
  inputPaths: z.array(z.string().min(1).max(4096)).max(20, '最多20个额外输入').optional(),
  outDir: z.string().max(256).optional(),
  online: z.boolean().optional(),
  dedupeLevel: z.enum(['none', 'exact', 'url', 'conservative', 'host', 'aggressive', 'rule-fingerprint']).optional(),
  groupMode: z.enum(['category-first', 'preserve', 'append', 'overwrite', 'report-only']).optional(),
  nameMode: z.enum(['cautious', 'standard', 'pure', 'zh-only', 'loose']).optional(),
  appendQualityStars: z.boolean().optional(),
  outputScope: z.enum(['verified-only', 'recommended', 'maximum']).optional(),
  nameDecisions: z.array(z.object({ sourceIndex: z.number().int().min(0), selectedName: z.string().min(1).max(512), selectedMode: z.enum(['original', 'cautious', 'standard', 'pure', 'manual']), reason: z.string().min(1).max(512), sourceFingerprint: z.string().length(16) })).max(10000).optional(),
  dedupeDecisions: z.array(z.object({ groupId: z.number().int().min(0), retainedIndices: z.array(z.number().int().min(0)).max(10000), notDuplicate: z.boolean().optional(), reason: z.string().min(1).max(512), groupFingerprint: z.string().length(16) })).max(10000).optional(),
  concurrency: z.number().int().min(1).max(50).optional(),
  batchConcurrency: z.number().int().min(1).max(100).optional(),
  timeout: z.number().int().min(1000).max(300000).optional(),
  retry: z.number().int().min(0).max(10).optional(),
  dryRun: z.boolean().optional(),
  writeMeta: z.boolean().optional(),
  outputFormat: z.enum(['pretty', 'minified']).optional(),
  keepDisabled: z.boolean().optional(),
  onlyEnabled: z.boolean().optional(),
  includeNonHttp: z.boolean().optional(),
  keepLatinWhenNeeded: z.boolean().optional(),
  allowRiskyDedupe: z.boolean().optional(),
  includeUnknown: z.boolean().optional(),
  includeComplex: z.boolean().optional(),
  includeUnavailable: z.boolean().optional(),
  writeNormalizedUrl: z.boolean().optional(),
  strict: z.boolean().optional(),
  validateMode: z.string().optional(),
});

function registerInitialArtifacts(artifactRepository: ArtifactRepository, workspaceRoot: string, resultDir: string, jobId: string, report: Awaited<ReturnType<typeof processSources>>): void {
  const register = (relativePath: string, artifactType: Parameters<ArtifactRepository['registerFile']>[0]['artifactType'], mediaType = 'application/json') => {
    const absolutePath = path.join(resultDir, relativePath);
    if (fs.existsSync(absolutePath)) artifactRepository.registerFile({ jobId, artifactType, absolutePath, mediaType, safeDownloadName: path.basename(relativePath) });
  };
  register('reports/validation-snapshot.json', 'validation_snapshot');
  register('cleaned-sources.json', 'initial_export');
  register('legado-import-ready.json', 'initial_export');
  register('reports/summary.json', 'verification_report');
  register('reports/output-consistency.json', 'verification_report');
  register('reports/risky.json', 'risk_report');
  register('reports/duplicates.json', 'dedupe_report');
  register('reports/name-cleaning.json', 'name_cleaning_report');
  register('reports/transformations.json', 'url_rewrite_report');
  register('reports/process-report.json', 'processing_report');
  const manifest = report.initialExport?.manifest;
  if (manifest) {
    artifactRepository.registerExportManifest(workspaceRoot, resultDir, manifest, jobId, 'initial_export');
    register(`exports/${manifest.exportId}/export-manifest.json`, 'manifest');
  }
}

export function registerProcessRoutes(app: FastifyInstance, store: JobStore = jobStore, artifactRepository?: ArtifactRepository): void {
  app.post('/api/process', async (request, reply) => {
    // ── Zod schema validation upfront ──
    const parsed = PROCESS_BODY_SCHEMA.safeParse(request.body);
    if (!parsed.success) {
      const firstErr = parsed.error.errors[0];
      return reply.status(400).send({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `${firstErr.path.join('.')}: ${firstErr.message}`,
        },
      });
    }
    const body = parsed.data as Partial<ProcessOptions> & { inputPath: string; simpleOptions?: SimpleProcessOptions };
    // Simple Web options split into validation runtime settings and an initial
    // snapshot-v2 export profile. They never select the legacy dedupe engine.
    const simpleSplit = body.simpleOptions ? splitProcessOptions(body.simpleOptions) : undefined;

    if (!body.inputPath) {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_INPUT', message: '请提供 inputPath' },
      });
    }

    // ── Validate all inputs BEFORE creating job ──

    // Validate inputPath
    let safeInputPath: string;
    try {
      safeInputPath = resolveSafeInputPath(body.inputPath, app.workspaceRoot);
    } catch (err: unknown) {
      return reply.status(400).send({
        success: false,
        error: { code: 'FORBIDDEN', message: err instanceof Error ? err.message : '输入路径不合法' },
      });
    }

    // Validate additional inputPaths
    const extraInputPaths: string[] = [];
    if (Array.isArray(body.inputPaths) && body.inputPaths.length > 0) {
      for (let i = 0; i < body.inputPaths.length; i++) {
        const p = body.inputPaths[i];
        if (typeof p !== 'string') {
          return reply.status(400).send({
            success: false,
            error: { code: 'INVALID_INPUT', message: `inputPaths[${i}] 必须是字符串` },
          });
        }
        try {
          extraInputPaths.push(resolveSafeInputPath(p, app.workspaceRoot));
        } catch (err: unknown) {
          return reply.status(400).send({
            success: false,
            error: { code: 'FORBIDDEN', message: `inputPaths[${i}]: ${err instanceof Error ? err.message : '路径不合法'}` },
          });
        }
      }
    }

    // Validate outDir
    const outDir = body.simpleOptions?.resultName || body.outDir || 'output-ui';
    let safeOutDir: string;
    let displayDir: string;
    try {
      const resolved = resolveSafeOutputDir(outDir, app.workspaceRoot);
      safeOutDir = resolved.absolutePath;
      displayDir = resolved.name;
    } catch (err: unknown) {
      return reply.status(400).send({
        success: false,
        error: { code: 'FORBIDDEN', message: err instanceof Error ? err.message : '输出目录不合法' },
      });
    }

    // Validate validateMode
    const rawValidateMode: unknown = body.validateMode;
    let resolvedValidateMode: BatchValidationMode | undefined;
    if (rawValidateMode !== undefined && rawValidateMode !== null) {
      const mode = normalizeValidateMode(rawValidateMode);
      if (!mode) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'INVALID_VALIDATE_MODE',
            message: `Invalid validateMode "${String(rawValidateMode)}". Expected one of: fast, standard, deep.`,
          },
        });
      }
      resolvedValidateMode = mode;
    }

    // Validate batchConcurrency
    const rawBatchConcurrency: unknown = body.batchConcurrency;
    let batchConcurrency: number;
    if (rawBatchConcurrency === undefined || rawBatchConcurrency === null) {
      batchConcurrency = 8;
    } else {
      const n = Number(rawBatchConcurrency);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'INVALID_BATCH_CONCURRENCY',
            message: `batchConcurrency must be an integer between 1 and 100, got: ${JSON.stringify(rawBatchConcurrency)}`,
          },
        });
      }
      batchConcurrency = n;
    }

    // ── Create job (after all validation) ──

    const jobId = crypto.randomUUID();
    const created = store.create(jobId);
    if (!created) {
      return reply.status(429).send({
        success: false,
        error: { code: 'JOB_LIMIT', message: '已有任务正在运行，请等待完成后再试' },
      });
    }

    store.setInputPath(jobId, safeInputPath);
    store.setResultDir(jobId, safeOutDir);
    store.setDisplayResultDir(jobId, displayDir);
    store.setCompletionRequiresArtifacts(jobId, !(body.dryRun ?? false));

    // Run async — don't await
    processSources({
      inputPath: safeInputPath,
      inputPaths: extraInputPaths.length > 0 ? extraInputPaths : undefined,
      outDir: safeOutDir,
      // The simple UI uses its validationMode default; explicit API `online: false`
      // remains available for controlled local/offline test and recovery workflows.
      online: body.online ?? simpleSplit?.validationOptions.online ?? false,
      // A simple request never lets legacy dedupe affect validation or export.
      dedupeLevel: body.dedupeLevel ?? 'conservative',
      groupMode: body.groupMode ?? 'category-first',
      nameMode: body.nameMode ?? 'standard',
      appendQualityStars: simpleSplit?.validationOptions.appendQualityStars ?? body.appendQualityStars ?? false,
      // Simple requests take precedence; legacy include flags remain compatible.
      outputScope: simpleSplit?.validationOptions.outputScope ?? body.outputScope ?? (body.includeUnknown !== undefined || body.includeComplex !== undefined || body.includeUnavailable !== undefined ? undefined : 'recommended'),
      initialExportProfile: simpleSplit?.exportProfile,
      nameDecisions: body.nameDecisions,
      dedupeDecisions: body.dedupeDecisions,
      concurrency: simpleSplit?.validationOptions.concurrency ?? body.concurrency ?? 16,
      timeout: body.timeout ?? 8000,
      retry: body.retry ?? 1,
      dryRun: body.dryRun ?? false,
      writeMeta: body.writeMeta ?? false,
      outputFormat: body.outputFormat ?? 'pretty',
      keepDisabled: body.keepDisabled ?? false,
      onlyEnabled: body.onlyEnabled ?? false,
      includeNonHttp: body.includeNonHttp ?? true,
      keepLatinWhenNeeded: body.keepLatinWhenNeeded ?? false,
      allowRiskyDedupe: simpleSplit?.validationOptions.allowRiskyDedupe ?? body.allowRiskyDedupe ?? false,
      keepDuplicateVariants: simpleSplit?.validationOptions.keepDuplicateVariants,
      includeUnknown: simpleSplit?.validationOptions.includeUnknown ?? body.includeUnknown ?? false,
      includeComplex: simpleSplit?.validationOptions.includeComplex ?? body.includeComplex ?? false,
      includeUnavailable: simpleSplit?.validationOptions.includeUnavailable ?? body.includeUnavailable ?? false,
      writeNormalizedUrl: simpleSplit?.validationOptions.writeNormalizedUrl ?? body.writeNormalizedUrl ?? false,
      strict: simpleSplit?.validationOptions.strict ?? body.strict ?? false,
      validateMode: resolvedValidateMode,
      batchConcurrency,
      // ── GUI progress callbacks ──
      onPhaseChange: (phase: string) => store.setPhase(jobId, phase),
      onLog: (message: string) => store.addLog(jobId, message),
      onProgress: (label, done, total) => store.updateProgress(jobId, label, done, total),
      onSourceTotal: total => store.setSourceTotal(jobId, total),
      onSourceComplete: sourceId => store.completeSource(jobId, sourceId),
      onArtifacts: artifacts => store.setArtifacts(jobId, artifacts),
      shouldCancel: () => store.isCancelled(jobId),
    })
      .then((report) => {
        if (artifactRepository && !(body.dryRun ?? false)) registerInitialArtifacts(artifactRepository, app.workspaceRoot, safeOutDir, jobId, report);
        store.complete(jobId, report);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : '处理失败';
        if (message === 'JOB_CANCELLED' || store.isCancelled(jobId)) return;
        // Snapshot-v2 persists validation before its first export. Preserve the
        // recovery boundary when that offline export fails.
        const snapshotPath = path.join(safeOutDir, 'reports', 'validation-snapshot.json');
        if (simpleSplit && fs.existsSync(snapshotPath)) store.markValidatedExportFailed(jobId, message);
        else store.fail(jobId, { code: 'PROCESS_FAILED', message, stage: store.get(jobId)?.stage ?? 'analyzing', retryable: false });
        // Propagate structured error info when available
        if (err instanceof FetchRemoteError) {
          store.setStructuredError(jobId, err.errorCode, err.errorDetails);
        }
      });

    // Start status
    store.start(jobId);

    return {
      success: true,
      data: { jobId },
    };
  });
}
