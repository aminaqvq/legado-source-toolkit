import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp } from '../src/server/app.js';

const roots: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const simpleOptions = {
  schemaVersion: 1 as const, outputScope: 'maximum' as const, dedupeMode: 'keep-all' as const,
  nameMode: 'standard' as const, groupingMode: 'preserve' as const, resultName: 'restart-result',
  advanced: { validationMode: 'reuse-snapshot' as const, concurrency: 'auto' as const, appendQualityStars: false },
};
const reexportProfile = {
  profileName: 'Restart maximum', resultName: 'restart-reexport', outputScope: 'maximum', dedupeMode: 'keep-all',
  nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true,
};

async function waitForTerminal(app: FastifyInstance, jobId: string) {
  let response = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
  for (let attempt = 0; attempt < 100 && ['pending', 'running'].includes(response.json().data.status); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    response = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
  }
  return response.json().data;
}

function multipartJson(source: unknown) {
  const boundary = `----lst-restart-${randomUUID()}`;
  return {
    boundary,
    body: Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sources.json"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(source)}\r\n--${boundary}--\r\n`),
  };
}

describe('full Fastify artifact restart lifecycle', () => {
  it('preserves completed job, upload and artifact IDs through two restarts and reexports offline', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-full-restart-'));
    roots.push(root);
    const source = [{
      bookSourceName: '重启产物书源', bookSourceUrl: 'https://example.test', bookSourceType: 0,
      ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' },
      ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
    }];
    const multipart = multipartJson(source);

    const appA = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    const upload = await appA.inject({ method: 'POST', url: '/api/upload', headers: { 'content-type': `multipart/form-data; boundary=${multipart.boundary}` }, payload: multipart.body });
    expect(upload.statusCode).toBe(200);
    const uploadId = upload.json().data.uploadId as string;
    const inputPath = upload.json().data.path as string;
    const started = await appA.inject({ method: 'POST', url: '/api/process', payload: { inputPath, simpleOptions, online: false } });
    const jobId = started.json().data.jobId as string;
    expect(await waitForTerminal(appA, jobId)).toMatchObject({ status: 'success' });
    const initialArtifacts = (await appA.inject({ method: 'GET', url: `/api/jobs/${jobId}/artifacts` })).json().data as Array<{ artifactId: string; artifactType: string; sha256: string }>;
    const initialExport = initialArtifacts.find(item => item.artifactType === 'initial_export');
    const snapshot = initialArtifacts.find(item => item.artifactType === 'validation_snapshot');
    expect(initialExport?.artifactId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(snapshot?.artifactId).toMatch(/^[0-9a-f-]{36}$/i);
    const initialDownload = await appA.inject({ method: 'GET', url: `/api/artifacts/${initialExport!.artifactId}/download` });
    const initialHash = createHash('sha256').update(initialDownload.body).digest('hex');
    expect(initialHash).toBe(initialExport!.sha256);
    await appA.close();

    const appB = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    const restoredJob = await appB.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
    expect(restoredJob.json().data).toMatchObject({ id: jobId, status: 'success', progressSnapshot: { status: 'completed' } });
    expect((await appB.inject({ method: 'GET', url: `/api/uploads/preview?uploadId=${uploadId}` })).json().data).toMatchObject({ uploadId, count: 1 });
    const restoredInitial = await appB.inject({ method: 'GET', url: `/api/artifacts/${initialExport!.artifactId}/download` });
    expect(createHash('sha256').update(restoredInitial.body).digest('hex')).toBe(initialHash);
    const reexport = await appB.inject({ method: 'POST', url: `/api/jobs/${jobId}/exports`, payload: { profile: reexportProfile } });
    expect(reexport.statusCode).toBe(200);
    const reexportArtifactId = reexport.json().data.artifacts[0].artifactId as string;
    expect(reexportArtifactId).toMatch(/^[0-9a-f-]{36}$/i);
    await appB.close();

    const appC = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    apps.push(appC);
    expect((await appC.inject({ method: 'GET', url: `/api/jobs/${jobId}` })).json().data).toMatchObject({ id: jobId, status: 'success' });
    expect((await appC.inject({ method: 'GET', url: `/api/uploads/preview?uploadId=${uploadId}` })).json().data).toMatchObject({ uploadId });
    const afterSecondRestart = await appC.inject({ method: 'GET', url: `/api/artifacts/${initialExport!.artifactId}/download` });
    expect(createHash('sha256').update(afterSecondRestart.body).digest('hex')).toBe(initialHash);
    const reexportDownload = await appC.inject({ method: 'GET', url: `/api/artifacts/${reexportArtifactId}/download` });
    expect(reexportDownload.statusCode).toBe(200);
    expect(reexportDownload.body).toContain('重启产物书源');
  });
});
