/**
 * files.ts — F-004: Hardened file upload/download routes
 *
 * Uses file-boundary.ts for path validation.
 */

import { realpathSync } from 'node:fs';
import fs from 'fs-extra';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { saveUpload, listUploads, clearUploads, getUploadedFile } from '../services/upload-store.js';
import {
  resolveSafeOutputDir,
  checkWindowsPathHazards,
  assertNoSymlinkEscape,
  assertWithinRoot,
  assertRegularFile,
} from '../security/file-boundary.js';

// ── Download path resolver (hardened) ──

function resolveDownloadPath(fileParam: string): { safe: boolean; resolved?: string; error?: string } {
  if (!fileParam || typeof fileParam !== 'string') return { safe: false, error: '请指定 file 参数' };
  if (fileParam.includes('\0')) return { safe: false, error: '路径包含非法字符' };
  if (fileParam.includes('..')) return { safe: false, error: '路径穿越被阻止' };

  const parts = fileParam.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length < 2) return { safe: false, error: '路径格式错误，需要 "目录/文件名"' };

  const dirName = parts[0];
  const fileRel = parts.slice(1).join('/');

  if (!fileRel || fileRel.includes('..') || path.isAbsolute(fileRel)) {
    return { safe: false, error: '文件路径不合法' };
  }

  // Validate dir name via shared resolver
  let absDir: string;
  try {
    const resolved = resolveSafeOutputDir(dirName, process.cwd());
    absDir = resolved.absolutePath;
  } catch {
    return { safe: false, error: '不允许下载该路径文件' };
  }

  const resolvedFile = path.resolve(absDir, fileRel);
  const fileRelCheck = path.relative(absDir, resolvedFile);
  if (fileRelCheck.startsWith('..') || path.isAbsolute(fileRelCheck)) {
    return { safe: false, error: '文件路径越权' };
  }

  // Symlink/junction escape check (always, even if file doesn't exist yet)
  try {
    assertNoSymlinkEscape(resolvedFile, absDir);
  } catch (e) {
    return { safe: false, error: `不允许的路径（${e instanceof Error ? e.message : '符号链接越权'}）` };
  }

  // Realpath check for existing files
  try {
    const real = realpathSync(resolvedFile);
    const realRel = path.relative(absDir, real);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return { safe: false, error: '不允许的路径（符号链接越权）' };
    }
  } catch {
    // File may not exist yet — that's ok if the caller catches it
  }

  return { safe: true, resolved: resolvedFile };
}

function clamp(n: number, min: number, max: number): number {
  if (Number.isNaN(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

// ── Route registration ──

export function registerFilesRoutes(app: FastifyInstance): void {
  // ── Upload file ──
  app.post('/api/upload', async (request, reply) => {
    const data = await request.file();
    if (!data) {
      return reply.status(400).send({
        success: false,
        error: { code: 'NO_FILE', message: '请选择要上传的文件' },
      });
    }

    // Validate extension
    const ext = path.extname(data.filename).toLowerCase();
    if (ext !== '.json') {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_TYPE', message: '只允许上传 .json 文件' },
      });
    }

    // Check Windows path hazards
    const hazard = checkWindowsPathHazards(data.filename);
    if (hazard) {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_FILENAME', message: hazard },
      });
    }

    const MAX_SIZE = 50 * 1024 * 1024;
    const buffer = await data.toBuffer();
    if (buffer.length > MAX_SIZE) {
      return reply.status(400).send({
        success: false,
        error: { code: 'FILE_TOO_LARGE', message: `文件大小不能超过 ${MAX_SIZE / 1024 / 1024}MB` },
      });
    }

    try {
      JSON.parse(buffer.toString('utf-8'));
    } catch {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_JSON', message: '文件内容不是有效的 JSON' },
      });
    }

    const meta = await saveUpload(data.filename, buffer);
    return {
      success: true,
      data: {
        uploadId: meta.uploadId,
        path: meta.relPath,
        name: meta.fileName,
        size: meta.size,
      },
    };
  });

  // ── List uploads ──
  app.get('/api/uploads', async () => {
    const files = await listUploads();
    const relFiles = files.map(f => path.relative(process.cwd(), f).replace(/\\/g, '/'));
    return { success: true, data: { files: relFiles } };
  });

  // ── Preview uploaded file ──
  app.get('/api/uploads/preview', async (request, reply) => {
    const { uploadId, limit: limitRaw } = request.query as { uploadId?: string; limit?: string };
    const limit = clamp(Number(limitRaw) || 5, 1, 50);

    if (!uploadId || typeof uploadId !== 'string') {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_REQUEST', message: '请提供 uploadId' },
      });
    }

    const meta = getUploadedFile(uploadId);
    if (!meta) {
      return reply.status(404).send({
        success: false,
        error: { code: 'UPLOAD_EXPIRED', message: '上传记录已失效，请重新上传' },
      });
    }

    // Path validation
    const uploadsDir = path.resolve('uploads');
    const resolved = path.resolve(meta.absPath);
    const rel = path.relative(uploadsDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return reply.status(403).send({
        success: false,
        error: { code: 'FORBIDDEN', message: '不允许访问该文件' },
      });
    }
    if (!resolved.toLowerCase().endsWith('.json')) {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_TYPE', message: '只允许预览 JSON 文件' },
      });
    }

    // Realpath check
    try {
      const real = realpathSync(resolved);
      assertWithinRoot(real, uploadsDir, 'upload preview');
    } catch {
      return reply.status(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: '文件不存在，请重新上传' },
      });
    }

    if (!(await fs.pathExists(resolved))) {
      return reply.status(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: '文件不存在，请重新上传' },
      });
    }

    // Read and validate JSON
    let parsed: unknown;
    try {
      const raw = await fs.readFile(resolved, 'utf-8');
      parsed = JSON.parse(raw);
    } catch {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_JSON', message: '文件不是有效的 JSON' },
      });
    }

    if (!Array.isArray(parsed)) {
      return reply.status(400).send({
        success: false,
        error: { code: 'NOT_ARRAY', message: '文件不是 JSON 数组' },
      });
    }

    return {
      success: true,
      data: {
        uploadId: meta.uploadId,
        fileName: meta.fileName,
        path: meta.relPath,
        count: parsed.length,
        limit,
        preview: (parsed as unknown[]).slice(0, limit),
      },
    };
  });

  // ── Download a result file ──
  app.get('/api/download', async (request, reply) => {
    const { file } = request.query as { file?: string };
    const check = resolveDownloadPath(file ?? '');
    if (!check.safe || !check.resolved) {
      return reply.status(403).send({
        success: false,
        error: { code: 'FORBIDDEN', message: check.error || '不允许下载该路径文件' },
      });
    }

    if (!(await fs.pathExists(check.resolved))) {
      return reply.status(404).send({
        success: false,
        error: { code: 'NOT_FOUND', message: '文件不存在' },
      });
    }

    const filename = path.basename(check.resolved);
    return reply
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .send(fs.createReadStream(check.resolved));
  });

  // ── Clear uploads ──
  app.delete('/api/uploads', async () => {
    await clearUploads();
    return { success: true, data: { message: '已清理' } };
  });
}
