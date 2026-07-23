import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactRepository } from '../src/server/services/artifact-repository.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lst-artifact-'));
  roots.push(root);
  const relativePath = 'results/run-1/exports/export-1/sources.json';
  const absolutePath = join(root, ...relativePath.split('/'));
  mkdirSync(join(absolutePath, '..'), { recursive: true });
  writeFileSync(absolutePath, '[{"bookSourceName":"Local"}]\n');
  return { root, relativePath, absolutePath, content: '[{"bookSourceName":"Local"}]\n' };
}

describe('ArtifactRepository persistence', () => {
  it('preserves an immutable artifact ID and resolves it after restart without persisting paths or credentials', () => {
    const { root, relativePath, absolutePath, content } = fixture();
    const artifactId = randomUUID();
    const first = new ArtifactRepository(root);
    first.register({
      artifactId,
      jobId: 'job-1',
      artifactType: 'export',
      relativePath,
      size: Buffer.byteLength(content),
      sha256: sha256(content),
      sourceSnapshotHash: 'snapshot-hash',
      buildIdentity: 'development-build',
      exportRunId: 'export-1',
      mediaType: 'application/json',
      originalName: 'sources.json',
      safeDownloadName: 'sources.json',
    });

    const restarted = new ArtifactRepository(root);
    expect(restarted.get(artifactId)).toMatchObject({ artifactId, jobId: 'job-1', relativePath, status: 'ready' });
    expect(restarted.resolve(artifactId)).toMatchObject({ status: 'ready', absolutePath });

    const journal = readFileSync(join(root, 'artifacts', 'index.json'), 'utf8');
    expect(journal).not.toContain(root);
    expect(journal).not.toMatch(/authorization|cookie|bearer|token|password|private key/i);
  });

  it('normalizes Windows reserved download basenames in persisted metadata', () => {
    const { root, relativePath, content } = fixture();
    const artifact = new ArtifactRepository(root).register({
      jobId: 'job-1', artifactType: 'report', relativePath, size: Buffer.byteLength(content), sha256: sha256(content), safeDownloadName: 'CON.json',
    });
    expect(artifact.safeDownloadName).toBe('upload-CON.json');
  });

  it('marks missing and tampered files without resolving an unsafe artifact', () => {
    const { root, relativePath, absolutePath, content } = fixture();
    const repository = new ArtifactRepository(root);
    const missingId = randomUUID();
    const tamperedId = randomUUID();
    repository.register({ artifactId: missingId, jobId: 'job-1', artifactType: 'report', relativePath, size: Buffer.byteLength(content), sha256: sha256(content) });
    repository.register({ artifactId: tamperedId, jobId: 'job-1', artifactType: 'report', relativePath, size: Buffer.byteLength(content), sha256: sha256(content) });
    rmSync(absolutePath);
    expect(repository.resolve(missingId)).toMatchObject({ status: 'missing' });

    writeFileSync(absolutePath, 'tampered\n');
    expect(repository.resolve(tamperedId)).toMatchObject({ status: 'tampered' });
  });
});
