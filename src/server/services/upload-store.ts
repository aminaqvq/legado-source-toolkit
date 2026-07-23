/**
 * Workspace-scoped upload metadata with an atomic JSON journal.
 * ponytail: JSON is sufficient for the current single-process Fastify runtime;
 * replace this repository behind the same API if multi-process writers are introduced.
 */
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import fs from 'fs-extra';
import path from 'node:path';

const JOURNAL_VERSION = 1;

export interface UploadMeta {
  uploadId: string;
  absPath: string;
  relPath: string;
  fileName: string;
  size: number;
  sha256: string;
  createdAt: number;
  expiresAt: number;
  status: 'ready' | 'deleted';
  deletedAt?: number;
}

interface UploadJournal {
  schemaVersion: number;
  uploads: UploadMeta[];
}

function uploadsDir(workspaceRoot: string): string {
  return path.resolve(workspaceRoot, 'uploads');
}

function journalPath(workspaceRoot: string): string {
  return path.join(uploadsDir(workspaceRoot), 'index.json');
}

const WINDOWS_RESERVED_BASENAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const DEFAULT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

function sanitizeFilename(filename: string): string {
  const clean = path.basename(filename).replace(/[\p{Cc}<>:"/\\|?*]/gu, '_').replace(/[. ]+$/g, '').slice(0, 120) || 'upload.json';
  return WINDOWS_RESERVED_BASENAME.test(clean) ? `upload-${clean}` : clean;
}

function hashFile(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export class UploadStore {
  private readonly root: string;
  private readonly uploadRoot: string;
  private readonly journal: string;
  private readonly uploads = new Map<string, UploadMeta>();
  private persistQueue: Promise<void> = Promise.resolve();

  constructor(workspaceRoot = process.cwd()) {
    this.root = path.resolve(workspaceRoot);
    this.uploadRoot = uploadsDir(this.root);
    this.journal = journalPath(this.root);
    this.load();
    this.cleanupOrphanTempsSync();
  }

  async saveBuffer(filename: string, buffer: Buffer): Promise<UploadMeta> {
    return this.saveStream(filename, Readable.from(buffer));
  }

  async saveStream(filename: string, stream: Readable, maxBytes = 50 * 1024 * 1024): Promise<UploadMeta> {
    await fs.ensureDir(this.uploadRoot);
    const uploadId = randomUUID();
    const destPath = path.join(this.uploadRoot, `${uploadId}.json`);
    const tempPath = `${destPath}.${process.pid}.${randomUUID()}.tmp`;
    const hash = createHash('sha256');
    let size = 0;
    stream.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      hash.update(bytes);
      if (size > maxBytes) stream.destroy(Object.assign(new Error(`Upload exceeds ${maxBytes} bytes`), { code: 'FILE_TOO_LARGE' }));
    });
    try {
      await pipeline(stream, createWriteStream(tempPath, { flags: 'wx' }));
      if (size > maxBytes) throw Object.assign(new Error(`Upload exceeds ${maxBytes} bytes`), { code: 'FILE_TOO_LARGE' });
      await fs.rename(tempPath, destPath);
    } catch (error) {
      await fs.remove(tempPath);
      throw error;
    }
    const meta: UploadMeta = {
      uploadId,
      absPath: destPath,
      relPath: path.relative(this.root, destPath).replace(/\\/g, '/'),
      fileName: sanitizeFilename(filename),
      size,
      sha256: hash.digest('hex'),
      createdAt: Date.now(),
      expiresAt: Date.now() + DEFAULT_UPLOAD_TTL_MS,
      status: 'ready',
    };
    this.uploads.set(uploadId, meta);
    try {
      await this.persist();
      return meta;
    } catch (error) {
      // A visible file without durable metadata cannot be recovered safely after restart.
      this.uploads.delete(uploadId);
      await fs.remove(destPath);
      try { await this.persist(); } catch { /* preserve the original commit failure */ }
      throw error;
    }
  }

  get(uploadId: string): UploadMeta | null {
    const meta = this.uploads.get(uploadId);
    if (!meta || meta.status !== 'ready') return null;
    try {
      const real = realpathSync(meta.absPath);
      const rel = path.relative(this.uploadRoot, real);
      const stat = fs.statSync(real);
      if (rel.startsWith('..') || path.isAbsolute(rel) || !stat.isFile() || stat.size !== meta.size || hashFile(real) !== meta.sha256) return null;
      return { ...meta, absPath: real };
    } catch {
      return null;
    }
  }

  async remove(uploadId: string): Promise<void> {
    const meta = this.get(uploadId);
    if (!meta) return;
    await fs.remove(meta.absPath);
    this.uploads.set(uploadId, { ...meta, status: 'deleted', deletedAt: Date.now() });
    await this.persist();
  }

  async clear(): Promise<void> {
    await Promise.all([...this.uploads.keys()].map(uploadId => this.remove(uploadId)));
  }

  async list(): Promise<string[]> {
    return [...this.uploads.keys()].map(id => this.get(id)).filter((meta): meta is UploadMeta => meta !== null).map(meta => meta.absPath);
  }

  async cleanupExpired(now = Date.now()): Promise<number> {
    const expired = [...this.uploads.values()].filter(meta => meta.status === 'ready' && meta.expiresAt <= now);
    await Promise.all(expired.map(meta => this.remove(meta.uploadId)));
    return expired.length;
  }

  async cleanupOrphanTemps(): Promise<number> {
    try {
      const names = await fs.readdir(this.uploadRoot);
      const temps = names.filter(name => name.includes('.tmp'));
      await Promise.all(temps.map(name => fs.remove(path.join(this.uploadRoot, name))));
      return temps.length;
    } catch { return 0; }
  }

  private load(): void {
    try {
      const journal = fs.readJsonSync(this.journal) as UploadJournal;
      if (journal.schemaVersion !== JOURNAL_VERSION || !Array.isArray(journal.uploads)) return;
      for (const meta of journal.uploads) {
        if (!meta || meta.status !== 'ready' || typeof meta.uploadId !== 'string' || !/^[0-9a-f-]{36}$/i.test(meta.uploadId) || typeof meta.relPath !== 'string' || typeof meta.fileName !== 'string' || !Number.isSafeInteger(meta.size) || meta.size < 0 || !/^[0-9a-f]{64}$/i.test(meta.sha256) || !Number.isFinite(meta.createdAt)) continue;
        const resolved = path.resolve(this.root, meta.relPath);
        if (path.relative(this.uploadRoot, resolved).startsWith('..') || path.isAbsolute(path.relative(this.uploadRoot, resolved))) continue;
        if (!fs.existsSync(resolved)) continue;
        const expiresAt = Number.isFinite(meta.expiresAt) ? meta.expiresAt : meta.createdAt + DEFAULT_UPLOAD_TTL_MS;
        this.uploads.set(meta.uploadId, { ...meta, absPath: resolved, fileName: sanitizeFilename(meta.fileName), expiresAt });
      }
    } catch { /* absent/corrupt journal starts empty; upload files are never trusted without metadata */ }
  }

  private cleanupOrphanTempsSync(): void {
    try {
      for (const name of fs.readdirSync(this.uploadRoot)) if (name.includes('.tmp')) fs.removeSync(path.join(this.uploadRoot, name));
    } catch { /* upload directory is created lazily */ }
  }

  private persist(): Promise<void> {
    // Concurrent uploads may complete simultaneously. Serialize only the journal
    // commit; their file streams remain concurrent and every commit snapshots the current map.
    this.persistQueue = this.persistQueue.catch(() => undefined).then(() => this.persistNow());
    return this.persistQueue;
  }

  private async persistNow(): Promise<void> {
    await fs.ensureDir(this.uploadRoot);
    const temp = `${this.journal}.${process.pid}.${randomUUID()}.tmp`;
    const journal: UploadJournal = { schemaVersion: JOURNAL_VERSION, uploads: [...this.uploads.values()] };
    try {
      await fs.writeJson(temp, journal);
      const handle = fs.openSync(temp, 'r+');
      try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
      if (await fs.pathExists(this.journal)) await fs.copyFile(this.journal, `${this.journal}.bak`);
      await fs.rename(temp, this.journal);
    } finally {
      if (await fs.pathExists(temp)) await fs.remove(temp);
    }
  }
}

const stores = new Map<string, UploadStore>();
function storeFor(workspaceRoot = process.cwd()): UploadStore {
  const root = path.resolve(workspaceRoot);
  let store = stores.get(root);
  if (!store) { store = new UploadStore(root); stores.set(root, store); }
  return store;
}

export async function saveUpload(filename: string, buffer: Buffer, workspaceRoot = process.cwd()): Promise<UploadMeta> {
  return storeFor(workspaceRoot).saveBuffer(filename, buffer);
}
export async function saveUploadStream(filename: string, stream: Readable, workspaceRoot = process.cwd()): Promise<UploadMeta> {
  return storeFor(workspaceRoot).saveStream(filename, stream);
}
export function getUploadedFile(uploadId: string, workspaceRoot = process.cwd()): UploadMeta | null { return storeFor(workspaceRoot).get(uploadId); }
export async function removeUpload(uploadId: string, workspaceRoot = process.cwd()): Promise<void> { await storeFor(workspaceRoot).remove(uploadId); }
export async function clearUploads(workspaceRoot = process.cwd()): Promise<void> { await storeFor(workspaceRoot).clear(); }
export async function listUploads(workspaceRoot = process.cwd()): Promise<string[]> { return storeFor(workspaceRoot).list(); }
