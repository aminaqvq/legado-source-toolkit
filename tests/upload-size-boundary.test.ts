import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { UploadStore } from '../src/server/services/upload-store.js';

const MiB = 1024 * 1024;
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

function chunkedBytes(totalBytes: number): Readable {
  const chunk = Buffer.alloc(MiB, 0x61);
  async function* chunks() {
    let remaining = totalBytes;
    while (remaining > 0) {
      yield remaining >= chunk.length ? chunk : chunk.subarray(0, remaining);
      remaining -= chunk.length;
    }
  }
  return Readable.from(chunks());
}

function expectedHash(totalBytes: number): string {
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(MiB, 0x61);
  let remaining = totalBytes;
  while (remaining > 0) {
    hash.update(remaining >= chunk.length ? chunk : chunk.subarray(0, remaining));
    remaining -= chunk.length;
  }
  return hash.digest('hex');
}

async function root(): Promise<string> {
  const value = await mkdtemp(path.join(tmpdir(), 'lst-upload-boundary-'));
  roots.push(value);
  return value;
}

describe('UploadStore streaming size boundary', () => {
  it('accepts 49 MiB and the exact 50 MiB contract boundary without full buffering', async () => {
    const workspaceRoot = await root();
    const store = new UploadStore(workspaceRoot);
    const fortyNine = await store.saveStream('49.json', chunkedBytes(49 * MiB));
    const fifty = await store.saveStream('50.json', chunkedBytes(50 * MiB));

    expect(fortyNine.size).toBe(49 * MiB);
    expect(fifty.size).toBe(50 * MiB);
    expect(fifty.sha256).toBe(expectedHash(50 * MiB));
    expect(await store.list()).toHaveLength(2);
  }, 30_000);

  it('rejects 50 MiB plus one byte during streaming and leaves no ready file or journal entry', async () => {
    const workspaceRoot = await root();
    const store = new UploadStore(workspaceRoot);

    await expect(store.saveStream('over.json', chunkedBytes(50 * MiB + 1))).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    const names = await readdir(path.join(workspaceRoot, 'uploads'));
    expect(names.filter(name => name.endsWith('.json') && name !== 'index.json')).toEqual([]);
    expect(names.some(name => name.endsWith('.tmp'))).toBe(false);
    expect((await store.list())).toEqual([]);
  }, 30_000);
});
