import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerApp } from '../src/server/app.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

const simpleOptions = {
  schemaVersion: 1 as const, outputScope: 'maximum' as const, dedupeMode: 'keep-all' as const,
  nameMode: 'standard' as const, groupingMode: 'preserve' as const, resultName: 'artifact-result',
  advanced: { validationMode: 'reuse-snapshot' as const, concurrency: 'auto' as const, appendQualityStars: false },
};

async function waitForTerminal(app: Awaited<ReturnType<typeof createServerApp>>, jobId: string) {
  let response = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
  for (let attempt = 0; attempt < 100 && ['pending', 'running'].includes(response.json().data.status); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    response = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
  }
  return response.json().data;
}

describe('initial process artifact registration', () => {
  it('registers committed snapshot, initial exports, reports, and manifests for controlled download', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-initial-artifacts-'));
    roots.push(root);
    writeFileSync(join(root, 'input.json'), JSON.stringify([{
      bookSourceName: '离线产物书源', bookSourceUrl: 'https://example.test', bookSourceType: 0,
      ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' },
      ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
    }]));
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const started = await app.inject({ method: 'POST', url: '/api/process', payload: { inputPath: 'input.json', simpleOptions, online: false } });
      const jobId = started.json().data.jobId as string;
      expect(await waitForTerminal(app, jobId)).toMatchObject({ status: 'success' });

      const listed = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/artifacts` });
      const artifacts = listed.json().data as Array<{ artifactId: string; artifactType: string; sha256: string; safeDownloadName: string }>;
      expect(artifacts.map(item => item.artifactType)).toEqual(expect.arrayContaining(['validation_snapshot', 'initial_export', 'verification_report', 'processing_report', 'manifest']));
      const snapshot = artifacts.find(item => item.artifactType === 'validation_snapshot');
      const initialExport = artifacts.find(item => item.artifactType === 'initial_export');
      expect(snapshot?.artifactId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(initialExport?.safeDownloadName).toMatch(/\.json$/);

      const metadata = await app.inject({ method: 'GET', url: `/api/artifacts/${initialExport!.artifactId}` });
      expect(metadata.statusCode).toBe(200);
      expect(JSON.stringify(metadata.json().data)).not.toMatch(/[A-Z]:\\|Authorization|Cookie|Bearer/i);
      const download = await app.inject({ method: 'GET', url: `/api/artifacts/${initialExport!.artifactId}/download` });
      expect(download.statusCode).toBe(200);
      expect(download.headers['content-type']).toContain('application/json');
      expect(download.headers['content-disposition']).toContain(initialExport!.safeDownloadName);
      expect(createHash('sha256').update(download.body).digest('hex')).toBe(initialExport!.sha256);
      expect(download.body).toContain('离线产物书源');
    } finally { await app.close(); }
  });

  it('keeps artifact downloads fail-closed after missing or tampered content', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-artifact-tamper-'));
    roots.push(root);
    writeFileSync(join(root, 'input.json'), JSON.stringify([{ bookSourceName: '源', bookSourceUrl: 'https://example.test', bookSourceType: 0 }]));
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const started = await app.inject({ method: 'POST', url: '/api/process', payload: { inputPath: 'input.json', simpleOptions, online: false } });
      const jobId = started.json().data.jobId as string;
      expect(await waitForTerminal(app, jobId)).toMatchObject({ status: 'success' });
      const artifact = (await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/artifacts` })).json().data.find((item: { artifactType: string }) => item.artifactType === 'initial_export') as { artifactId: string; relativePath: string };
      writeFileSync(join(root, artifact.relativePath), 'tampered');
      await expect(app.inject({ method: 'GET', url: `/api/artifacts/${artifact.artifactId}/download` })).resolves.toMatchObject({ statusCode: 409 });
      rmSync(join(root, artifact.relativePath));
      await expect(app.inject({ method: 'GET', url: `/api/artifacts/${artifact.artifactId}/download` })).resolves.toMatchObject({ statusCode: 409 });
    } finally { await app.close(); }
  });
});
