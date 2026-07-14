import type { FastifyInstance } from 'fastify';
import fs from 'fs-extra';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { resolveSafeOutputDir, OUTPUT_RESERVED_DIRS, assertNoSymlinkEscape, assertWithinRoot, getResultsRoot } from '../security/file-boundary.js';

function resolveResultDir(dirParam: string, _reply: { status: (code: number) => { send: (body: unknown) => void } }): string | null {
  try {
    const resolved = resolveSafeOutputDir(dirParam, process.cwd());
    // Verify no symlink escape in output dir
    assertNoSymlinkEscape(resolved.absolutePath, process.cwd());
    return resolved.absolutePath;
  } catch (err: unknown) {
    _reply.status(403).send({
      success: false,
      error: { code: 'FORBIDDEN', message: err instanceof Error ? err.message : '目录参数不合法' },
    });
    return null;
  }
}

export function registerResultsRoutes(app: FastifyInstance): void {
  // List output directories — any directory under project root that contains reports/summary.json
  app.get('/api/results', async () => {
    const cwd = process.cwd();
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
    const absPath = resolveResultDir(dir, _reply);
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

  // ── Audit endpoints ──

  app.get('/api/results/summary', async (request, _reply) => {
    const { dir } = request.query as { dir?: string };
    const outDir = dir || 'output-verify';
    const absPath = resolveResultDir(outDir, _reply);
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
    const absPath = resolveResultDir(outDir, _reply);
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
    const absPath = resolveResultDir(outDir, _reply);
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
    const absPath = resolveResultDir(outDir, _reply);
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
