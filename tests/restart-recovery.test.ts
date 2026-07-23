import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { JobStore } from '../src/server/services/job-store.js';
import { createServerApp } from '../src/server/app.js';

const roots: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('Fastify restart recovery', () => {
  it('serves the original interrupted jobId from a new app using the same data directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-restart-app-'));
    roots.push(root);
    const journal = new JobStore(root);
    journal.create('job-survives-restart');
    journal.start('job-survives-restart');
    journal.setInputPath('job-survives-restart', 'uploads/input.json');

    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    apps.push(app);
    const response = await app.inject({ method: 'GET', url: '/api/jobs/job-survives-restart' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      data: {
        id: 'job-survives-restart',
        status: 'interrupted',
        inputPath: 'uploads/input.json',
        progressSnapshot: { status: 'interrupted' },
      },
    });
  });

  it('preserves an uploadId and preview after Fastify is closed and recreated', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-restart-upload-'));
    roots.push(root);
    const uploadId = randomUUID();
    const boundary = `----lst-restart-${uploadId}`;
    const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sources.json"\r\nContent-Type: application/json\r\n\r\n[{"bookSourceName":"Restart"}]\r\n--${boundary}--\r\n`);

    const first = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    const upload = await first.inject({
      method: 'POST',
      url: '/api/upload',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(upload.statusCode).toBe(200);
    const originalUploadId = upload.json().data.uploadId as string;
    await first.close();

    const restarted = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    apps.push(restarted);
    const preview = await restarted.inject({ method: 'GET', url: `/api/uploads/preview?uploadId=${encodeURIComponent(originalUploadId)}` });

    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ success: true, data: { uploadId: originalUploadId, count: 1, preview: [{ bookSourceName: 'Restart' }] } });
  });
});
