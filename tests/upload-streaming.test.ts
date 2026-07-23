import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UploadStore } from '../src/server/services/upload-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('UploadStore streaming', () => {
  it('hashes a streamed JSON upload without a full request buffer', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-stream-'));
    roots.push(root);
    const store = new UploadStore(root);
    const meta = await store.saveStream('streamed.json', Readable.from(['[', '{"id":1}', ']']), 1024);

    expect(meta.size).toBe(Buffer.byteLength('[{"id":1}]'));
    expect(meta.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(store.get(meta.uploadId)?.fileName).toBe('streamed.json');
  });

  it('removes a committed file and in-memory metadata when the journal commit fails', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-journal-failure-'));
    roots.push(root);
    const store = new UploadStore(root);
    const originalRename = (await import('fs-extra')).default.rename;
    const fs = (await import('fs-extra')).default;
    let renameCalls = 0;
    fs.rename = async (...args: Parameters<typeof fs.rename>) => {
      renameCalls++;
      if (renameCalls === 2) throw Object.assign(new Error('journal rename denied'), { code: 'EACCES' });
      return originalRename(...args);
    };
    try {
      await expect(store.saveStream('journal-failure.json', Readable.from(['[]']))).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      fs.rename = originalRename;
    }
    const names = await readdir(path.join(root, 'uploads'));
    expect(names.filter(name => name.endsWith('.json') && name !== 'index.json')).toEqual([]);
    expect(await store.list()).toEqual([]);
  });

  it('aborts an oversize stream and leaves no partial upload file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-limit-'));
    roots.push(root);
    const store = new UploadStore(root);

    await expect(store.saveStream('large.json', Readable.from([Buffer.alloc(9)]), 8)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    const names = await readdir(path.join(root, 'uploads'));
    expect(names.filter(name => name.endsWith('.json') && name !== 'index.json')).toEqual([]);
    expect(names.some(name => name.endsWith('.tmp'))).toBe(false);
  });
});
