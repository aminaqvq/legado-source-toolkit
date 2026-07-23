import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JobStore } from '../src/server/services/job-store.js';
import { UploadStore } from '../src/server/services/upload-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('persistent journal corruption recovery', () => {
  it('does not reconstruct guessed jobs from a corrupt journal', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-corrupt-jobs-'));
    roots.push(root);
    await mkdir(path.join(root, '.lstk-state'), { recursive: true });
    await writeFile(path.join(root, '.lstk-state', 'jobs.json'), '{broken', 'utf8');

    const store = new JobStore(root);

    expect(store.get('invented-id')).toBeUndefined();
    expect(store.create('fresh-job')?.id).toBe('fresh-job');
  });

  it('does not trust orphan upload files without a valid metadata journal', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-corrupt-uploads-'));
    roots.push(root);
    await mkdir(path.join(root, 'uploads'), { recursive: true });
    await writeFile(path.join(root, 'uploads', 'orphan.json'), '[]', 'utf8');
    await writeFile(path.join(root, 'uploads', 'index.json'), '{broken', 'utf8');

    const store = new UploadStore(root);

    expect(store.get('orphan')).toBeNull();
  });
});
