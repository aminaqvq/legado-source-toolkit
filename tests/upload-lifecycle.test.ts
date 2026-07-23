import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UploadStore } from '../src/server/services/upload-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('UploadStore lifecycle and integrity', () => {
  it('removes expired uploads idempotently without leaving journal or file records', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-lifecycle-'));
    roots.push(root);
    const store = new UploadStore(root);
    const expired = await store.saveStream('expired.json', Readable.from(['[]']));
    const retained = await store.saveStream('retained.json', Readable.from(['[{"id":1}]']));
    expect(await store.cleanupExpired(Date.now() + 2 * 24 * 60 * 60 * 1000)).toBe(2);
    expect(await store.cleanupExpired(Date.now() + 2 * 24 * 60 * 60 * 1000)).toBe(0);
    expect(store.get(expired.uploadId)).toBeNull();
    expect(store.get(retained.uploadId)).toBeNull();
  });

  it('fails closed when a persisted upload is replaced or its metadata is malformed', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-integrity-'));
    roots.push(root);
    const first = new UploadStore(root);
    const saved = await first.saveStream('source.json', Readable.from(['[{"id":1}]']));
    await writeFile(path.join(root, saved.relPath), '[{"id":2}]');
    expect(new UploadStore(root).get(saved.uploadId)).toBeNull();

    await mkdir(path.join(root, 'uploads'), { recursive: true });
    await writeFile(path.join(root, 'uploads', 'index.json'), JSON.stringify({ schemaVersion: 1, uploads: [{ uploadId: 'not-a-uuid', absPath: '../escape.json', relPath: '../escape.json', fileName: 'x.json', size: 0, sha256: 'bad', createdAt: 'bad', status: 'ready' }] }));
    expect(new UploadStore(root).get(saved.uploadId)).toBeNull();
  });

  it('removes orphan temp files at startup and only lists journal-backed validated uploads', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-temp-'));
    roots.push(root);
    await mkdir(path.join(root, 'uploads'), { recursive: true });
    await writeFile(path.join(root, 'uploads', 'orphan.json.1.tmp'), 'partial');
    await writeFile(path.join(root, 'uploads', 'orphan.json'), '[]');
    const store = new UploadStore(root);
    expect(await store.cleanupOrphanTemps()).toBe(0);
    expect(await store.list()).toEqual([]);
    const saved = await store.saveStream('trusted.json', Readable.from(['[]']));
    expect(await store.list()).toEqual([saved.absPath]);
  });

  it('uses UUID disk names, Windows-safe metadata names, and stable SHA-256 under concurrent streams', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-upload-concurrent-'));
    roots.push(root);
    const store = new UploadStore(root);
    const content = '[{"id":"same"}]';
    const uploads = await Promise.all(['CON.json', 'file.json:stream', '..\\x.json', 'name.'].map(name => store.saveStream(name, Readable.from([content]))));
    expect(new Set(uploads.map(upload => upload.uploadId)).size).toBe(4);
    expect(new Set(uploads.map(upload => upload.relPath)).size).toBe(4);
    expect(uploads.every(upload => /^uploads\/[0-9a-f-]{36}\.json$/.test(upload.relPath))).toBe(true);
    expect(uploads.every(upload => upload.sha256 === createHash('sha256').update(content).digest('hex'))).toBe(true);
    expect(uploads.map(upload => upload.fileName)).toEqual(expect.arrayContaining(['upload-CON.json', 'file.json_stream', 'x.json', 'name']));
    expect((await new UploadStore(root).list()).length).toBe(4);
  });
});
