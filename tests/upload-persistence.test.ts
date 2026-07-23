import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UploadStore } from '../src/server/services/upload-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('UploadStore persistence', () => {
  it('preserves uploadId and metadata when a new store opens the same workspace', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-persistence-'));
    roots.push(root);
    const first = new UploadStore(root);
    const saved = await first.saveBuffer('sources.json', Buffer.from('[{"bookSourceName":"Local"}]'));

    const restarted = new UploadStore(root);

    expect(restarted.get(saved.uploadId)).toMatchObject({
      uploadId: saved.uploadId,
      relPath: saved.relPath,
      size: saved.size,
      sha256: saved.sha256,
      status: 'ready',
    });
  });
});
