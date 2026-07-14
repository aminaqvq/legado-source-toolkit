import type { FastifyInstance } from 'fastify';
import { processSources } from '../../core/process.js';
import { jobStore } from '../services/job-store.js';
import type { ProcessOptions } from '../../types/analysis.js';
import { resolveSafeInputPath, resolveSafeOutputDir } from '../security/paths.js';
import { normalizeValidateMode } from '../../core/batch-validate.js';
import type { BatchValidationMode } from '../../types/book-source.js';
import { FetchRemoteError } from '../../core/fetch-remote.js';
import { z } from 'zod';

const PROCESS_BODY_SCHEMA = z.object({
  inputPath: z.string().min(1, '需要输入路径').max(4096, '输入路径过长'),
  inputPaths: z.array(z.string().min(1).max(4096)).max(20, '最多20个额外输入').optional(),
  outDir: z.string().max(256).optional(),
  online: z.boolean().optional(),
  dedupeLevel: z.enum(['none', 'exact', 'url', 'conservative', 'host', 'aggressive']).optional(),
  groupMode: z.enum(['category-first', 'preserve', 'append', 'overwrite']).optional(),
  nameMode: z.enum(['loose', 'strict', 'smart']).optional(),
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

export function registerProcessRoutes(app: FastifyInstance): void {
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
    const body = parsed.data as Partial<ProcessOptions> & { inputPath: string };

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
      safeInputPath = resolveSafeInputPath(body.inputPath, process.cwd());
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
          extraInputPaths.push(resolveSafeInputPath(p, process.cwd()));
        } catch (err: unknown) {
          return reply.status(400).send({
            success: false,
            error: { code: 'FORBIDDEN', message: `inputPaths[${i}]: ${err instanceof Error ? err.message : '路径不合法'}` },
          });
        }
      }
    }

    // Validate outDir
    const outDir = body.outDir || 'output-ui';
    let safeOutDir: string;
    let displayDir: string;
    try {
      const resolved = resolveSafeOutputDir(outDir, process.cwd());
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
    const created = jobStore.create(jobId);
    if (!created) {
      return reply.status(429).send({
        success: false,
        error: { code: 'JOB_LIMIT', message: '已有任务正在运行，请等待完成后再试' },
      });
    }

    jobStore.setInputPath(jobId, safeInputPath);
    jobStore.setResultDir(jobId, safeOutDir);
    jobStore.setDisplayResultDir(jobId, displayDir);

    // Run async — don't await
    processSources({
      inputPath: safeInputPath,
      inputPaths: extraInputPaths.length > 0 ? extraInputPaths : undefined,
      outDir: safeOutDir,
      online: body.online ?? false,
      dedupeLevel: body.dedupeLevel ?? 'conservative',
      groupMode: body.groupMode ?? 'category-first',
      nameMode: body.nameMode ?? 'loose',
      concurrency: body.concurrency ?? 16,
      timeout: body.timeout ?? 8000,
      retry: body.retry ?? 1,
      dryRun: body.dryRun ?? false,
      writeMeta: body.writeMeta ?? false,
      outputFormat: body.outputFormat ?? 'pretty',
      keepDisabled: body.keepDisabled ?? false,
      onlyEnabled: body.onlyEnabled ?? false,
      includeNonHttp: body.includeNonHttp ?? true,
      keepLatinWhenNeeded: body.keepLatinWhenNeeded ?? false,
      allowRiskyDedupe: body.allowRiskyDedupe ?? false,
      includeUnknown: body.includeUnknown ?? false,
      includeComplex: body.includeComplex ?? false,
      includeUnavailable: body.includeUnavailable ?? false,
      writeNormalizedUrl: body.writeNormalizedUrl ?? false,
      strict: body.strict ?? false,
      validateMode: resolvedValidateMode,
      batchConcurrency,
      // ── GUI progress callbacks ──
      onPhaseChange: (phase: string) => jobStore.setPhase(jobId, phase),
      onLog: (message: string) => jobStore.addLog(jobId, message),
      onProgress: (label, done, total) => jobStore.updateProgress(jobId, label, done, total),
    })
      .then((report) => {
        jobStore.complete(jobId, report);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : '处理失败';
        jobStore.fail(jobId, message);
        // Propagate structured error info when available
        if (err instanceof FetchRemoteError) {
          jobStore.setStructuredError(jobId, err.errorCode, err.errorDetails);
        }
      });

    // Start status
    jobStore.start(jobId);

    return {
      success: true,
      data: { jobId },
    };
  });
}
