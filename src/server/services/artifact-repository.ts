/**
 * Workspace-scoped artifact metadata with an allowlist-only atomic JSON journal.
 * ponytail: JSON is sufficient for the current single-process Fastify runtime;
 * replace this repository behind the same API if multi-process writers are introduced.
 */
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import fs from 'fs-extra';
import path from 'node:path';
import { assertNoSymlinkEscape, assertRegularFile, assertWithinRoot } from '../security/file-boundary.js';
import type { ExportRunManifest } from '../../core/snapshot-reexport.js';

const JOURNAL_VERSION = 1;
const ARTIFACT_TYPES = new Set([
  'validation_snapshot', 'initial_export', 'reexport', 'verification_report', 'risk_report',
  'dedupe_report', 'url_rewrite_report', 'name_cleaning_report', 'processing_report',
  'manifest', 'build_report',
  // Compatibility aliases for previously persisted journals; new process code never emits them.
  'export', 'report', 'snapshot',
] as const);

type ArtifactType =
  | 'validation_snapshot'
  | 'initial_export'
  | 'reexport'
  | 'verification_report'
  | 'risk_report'
  | 'dedupe_report'
  | 'url_rewrite_report'
  | 'name_cleaning_report'
  | 'processing_report'
  | 'manifest'
  | 'build_report'
  | 'export'
  | 'report'
  | 'snapshot';
type ArtifactStatus = 'ready' | 'deleted';
type ResolvedArtifactStatus = ArtifactStatus | 'missing' | 'tampered';

export interface ArtifactRecord {
  artifactId: string;
  jobId?: string;
  artifactType: ArtifactType;
  relativePath: string;
  size: number;
  sha256: string;
  createdAt: string;
  schemaVersion: 1;
  immutable: true;
  status: ArtifactStatus;
  deletedAt?: string;
  sourceSnapshotHash?: string;
  buildIdentity?: string;
  exportRunId?: string;
  mediaType?: string;
  originalName?: string;
  safeDownloadName: string;
}

export interface RegisterArtifactInput {
  artifactId?: string;
  jobId?: string;
  artifactType: ArtifactType;
  relativePath: string;
  size: number;
  sha256: string;
  sourceSnapshotHash?: string;
  buildIdentity?: string;
  exportRunId?: string;
  mediaType?: string;
  originalName?: string;
  safeDownloadName?: string;
}

export interface ResolvedArtifact {
  record: ArtifactRecord;
  status: ResolvedArtifactStatus;
  absolutePath?: string;
}

interface ArtifactJournal {
  schemaVersion: number;
  artifacts: ArtifactRecord[];
}

function hashFile(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function normalizeRelativePath(value: string): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('Artifact path is invalid');
  const normalized = value.replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || normalized.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Artifact path escapes the workspace');
  }
  return normalized;
}

function safeName(value: string | undefined, fallback: string): string {
  const name = path.basename(value ?? fallback).replace(/[\p{Cc}<>:"/\\|?*]/gu, '_').replace(/[. ]+$/g, '').slice(0, 120);
  if (!name) return 'artifact.json';
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? `upload-${name}` : name;
}

function isRecord(value: unknown): value is ArtifactRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<ArtifactRecord>;
  return record.schemaVersion === 1
    && typeof record.artifactId === 'string'
    && ARTIFACT_TYPES.has(record.artifactType as ArtifactType)
    && typeof record.relativePath === 'string'
    && typeof record.size === 'number'
    && typeof record.sha256 === 'string'
    && typeof record.createdAt === 'string'
    && record.immutable === true
    && (record.status === 'ready' || record.status === 'deleted')
    && typeof record.safeDownloadName === 'string';
}

/** Persists only allowlisted artifact metadata; source content, URLs, headers, credentials, and absolute paths are excluded. */
export class ArtifactRepository {
  private readonly root: string;
  private readonly journalDir: string;
  private readonly journalPath: string;
  private readonly artifacts = new Map<string, ArtifactRecord>();

  constructor(workspaceRoot = process.cwd()) {
    this.root = path.resolve(workspaceRoot);
    this.journalDir = path.join(this.root, 'artifacts');
    this.journalPath = path.join(this.journalDir, 'index.json');
    this.restore();
  }

  registerFile(input: Omit<RegisterArtifactInput, 'relativePath' | 'size' | 'sha256'> & { absolutePath: string }): ArtifactRecord {
    const absolutePath = path.resolve(input.absolutePath);
    const relativePath = path.relative(this.root, absolutePath).replace(/\\/g, '/');
    const normalized = normalizeRelativePath(relativePath);
    const resolved = path.resolve(this.root, normalized);
    assertNoSymlinkEscape(resolved, this.root);
    assertRegularFile(resolved);
    const stat = fs.statSync(resolved);
    return this.register({
      ...input,
      relativePath: normalized,
      size: stat.size,
      sha256: hashFile(resolved),
    });
  }

  register(input: RegisterArtifactInput): ArtifactRecord {
    const relativePath = normalizeRelativePath(input.relativePath);
    const artifactId = input.artifactId ?? randomUUID();
    if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new Error('Artifact ID is invalid');
    if (!ARTIFACT_TYPES.has(input.artifactType)) throw new Error('Artifact type is invalid');
    if (!Number.isSafeInteger(input.size) || input.size < 0) throw new Error('Artifact size is invalid');
    if (!/^[0-9a-f]{64}$/i.test(input.sha256)) throw new Error('Artifact hash is invalid');
    const record: ArtifactRecord = {
      artifactId,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      artifactType: input.artifactType,
      relativePath,
      size: input.size,
      sha256: input.sha256.toLowerCase(),
      createdAt: new Date().toISOString(),
      schemaVersion: 1,
      immutable: true,
      status: 'ready',
      ...(input.sourceSnapshotHash ? { sourceSnapshotHash: input.sourceSnapshotHash } : {}),
      ...(input.buildIdentity ? { buildIdentity: input.buildIdentity } : {}),
      ...(input.exportRunId ? { exportRunId: input.exportRunId } : {}),
      ...(input.mediaType ? { mediaType: input.mediaType } : {}),
      ...(input.originalName ? { originalName: safeName(input.originalName, relativePath) } : {}),
      safeDownloadName: safeName(input.safeDownloadName, relativePath),
    };
    const existing = this.artifacts.get(artifactId);
    if (existing && JSON.stringify(existing) !== JSON.stringify(record)) throw new Error('Artifact ID already belongs to different metadata');
    this.assertReady(record);
    this.artifacts.set(artifactId, record);
    this.persist();
    return record;
  }

  get(artifactId: string): ArtifactRecord | null {
    const record = this.artifacts.get(artifactId);
    return record?.status === 'ready' ? record : null;
  }

  listByJob(jobId: string): ArtifactRecord[] {
    return [...this.artifacts.values()].filter(record => record.status === 'ready' && record.jobId === jobId);
  }

  listWithin(relativeDir: string): ArtifactRecord[] {
    const prefix = `${normalizeRelativePath(relativeDir)}/`;
    return [...this.artifacts.values()].filter(record => record.status === 'ready' && record.relativePath.startsWith(prefix));
  }

  registerExportManifest(workspaceRoot: string, runDir: string, manifest: ExportRunManifest, jobId?: string, artifactType: 'initial_export' | 'reexport' = 'reexport'): ArtifactRecord[] {
    const root = path.resolve(workspaceRoot);
    const runRelative = path.relative(root, runDir).replace(/\\/g, '/');
    if (!runRelative || runRelative.startsWith('..') || path.isAbsolute(runRelative)) throw new Error('Export run is outside the workspace');
    return manifest.artifacts.map(artifact => this.register({
      ...(jobId ? { jobId } : {}),
      artifactType,
      relativePath: `${runRelative}/exports/${manifest.exportId}/${artifact.relativePath}`,
      size: artifact.size,
      sha256: artifact.sha256,
      sourceSnapshotHash: manifest.snapshotInputHash,
      exportRunId: manifest.exportId,
      mediaType: 'application/json',
      originalName: artifact.name,
      safeDownloadName: artifact.name,
    }));
  }

  resolve(artifactId: string): ResolvedArtifact | null {
    const record = this.get(artifactId);
    if (!record) return null;
    try {
      const absolutePath = this.safeAbsolutePath(record);
      const stat = fs.statSync(absolutePath);
      if (stat.size !== record.size || hashFile(absolutePath) !== record.sha256) return { record, status: 'tampered' };
      return { record, status: 'ready', absolutePath };
    } catch {
      return { record, status: 'missing' };
    }
  }

  private assertReady(record: ArtifactRecord): void {
    const resolved = this.safeAbsolutePath(record);
    const stat = fs.statSync(resolved);
    if (stat.size !== record.size || hashFile(resolved) !== record.sha256) throw new Error('Artifact contents do not match metadata');
  }

  private safeAbsolutePath(record: ArtifactRecord): string {
    const resolved = path.resolve(this.root, record.relativePath);
    const rel = path.relative(this.root, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Artifact path escapes the workspace');
    assertNoSymlinkEscape(resolved, this.root);
    const real = realpathSync(resolved);
    assertWithinRoot(real, this.root, 'artifact');
    assertRegularFile(real);
    return real;
  }

  private restore(): void {
    try {
      const journal = fs.readJsonSync(this.journalPath) as ArtifactJournal;
      if (journal.schemaVersion !== JOURNAL_VERSION || !Array.isArray(journal.artifacts)) return;
      for (const record of journal.artifacts) {
        if (!isRecord(record)) continue;
        try {
          const sanitized: ArtifactRecord = {
            ...record,
            relativePath: normalizeRelativePath(record.relativePath),
            safeDownloadName: safeName(record.safeDownloadName, record.relativePath),
            ...(record.originalName ? { originalName: safeName(record.originalName, record.relativePath) } : {}),
          };
          this.artifacts.set(sanitized.artifactId, sanitized);
        } catch { /* reject malformed journal rows without guessing paths */ }
      }
    } catch { /* corrupt journals fail closed; .bak remains available for diagnosis */ }
  }

  private persist(): void {
    fs.ensureDirSync(this.journalDir);
    const tempPath = `${this.journalPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const journal: ArtifactJournal = { schemaVersion: JOURNAL_VERSION, artifacts: [...this.artifacts.values()] };
      fs.writeFileSync(tempPath, JSON.stringify(journal), 'utf8');
      const handle = fs.openSync(tempPath, 'r+');
      try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
      if (fs.existsSync(this.journalPath)) fs.copyFileSync(this.journalPath, `${this.journalPath}.bak`);
      fs.renameSync(tempPath, this.journalPath);
    } finally {
      if (fs.existsSync(tempPath)) fs.removeSync(tempPath);
    }
  }
}
