/**
 * upload-store.ts — F-004: Managed upload storage
 *
 * All uploads are stored under uploads/ with UUID-based filenames.
 * Original filenames are preserved as metadata only.
 */

import { randomUUID } from 'node:crypto';
import fs from 'fs-extra';
import path from 'node:path';

const UPLOADS_DIR = path.resolve('uploads');

export interface UploadMeta {
  uploadId: string;
  absPath: string;
  relPath: string;
  fileName: string;
  size: number;
  createdAt: number;
}

const uploadsById = new Map<string, UploadMeta>();

export async function saveUpload(
  filename: string,
  buffer: Buffer,
): Promise<UploadMeta> {
  await fs.ensureDir(UPLOADS_DIR);

  // Use UUID as disk filename (original name is metadata only)
  const uploadId = randomUUID();
  const diskName = `${uploadId}.json`;
  const destPath = path.join(UPLOADS_DIR, diskName);

  // Exclusive create — never overwrite
  await fs.writeFile(destPath, buffer, { flag: 'wx' });

  const meta: UploadMeta = {
    uploadId,
    absPath: destPath,
    relPath: path.relative(process.cwd(), destPath).replace(/\\/g, '/'),
    fileName: filename.slice(0, 256), // metadata only, length-limited
    size: buffer.length,
    createdAt: Date.now(),
  };
  uploadsById.set(uploadId, meta);

  // Evict oldest if too many
  if (uploadsById.size > 50) {
    let oldest: { id: string; ts: number } | null = null;
    for (const [id, m] of uploadsById) {
      if (!oldest || m.createdAt < oldest.ts) oldest = { id, ts: m.createdAt };
    }
    if (oldest) {
      const oldMeta = uploadsById.get(oldest.id);
      if (oldMeta) {
        try { await fs.remove(oldMeta.absPath); } catch { /* ignore */ }
      }
      uploadsById.delete(oldest.id);
    }
  }

  return meta;
}

export function getUploadedFile(uploadId: string): UploadMeta | null {
  return uploadsById.get(uploadId) ?? null;
}

export async function removeUpload(uploadId: string): Promise<void> {
  const meta = uploadsById.get(uploadId);
  if (meta) {
    try { await fs.remove(meta.absPath); } catch { /* ignore */ }
    uploadsById.delete(uploadId);
  }
}

export async function clearUploads(): Promise<void> {
  for (const [id, meta] of uploadsById) {
    try { await fs.remove(meta.absPath); } catch { /* ignore */ }
    uploadsById.delete(id);
  }
}

export async function listUploads(): Promise<string[]> {
  try {
    const files = await fs.readdir(UPLOADS_DIR);
    return files.map((f) => path.join(UPLOADS_DIR, f));
  } catch {
    return [];
  }
}
