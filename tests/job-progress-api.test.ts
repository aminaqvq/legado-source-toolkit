import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerApp } from '../src/server/app.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

const simpleOptions = {
  schemaVersion: 1 as const, outputScope: 'recommended' as const, dedupeMode: 'keep-all' as const,
  nameMode: 'standard' as const, groupingMode: 'preserve' as const, resultName: 'phase7-result',
  advanced: { validationMode: 'reuse-snapshot' as const, concurrency: 'auto' as const, appendQualityStars: false },
};

describe('Phase 7 job progress API', () => {
  it('returns a no-store canonical snapshot and only publishes 100 after output commit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-progress-api-'));
    roots.push(root);
    writeFileSync(join(root, 'input.json'), JSON.stringify([{ bookSourceName: '离线书源', bookSourceUrl: 'https://example.test', bookSourceType: 0, ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' } }]));
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const started = await app.inject({ method: 'POST', url: '/api/process', payload: { inputPath: 'input.json', simpleOptions, online: false } });
      const jobId = started.json().data.jobId as string;
      let response = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
      expect(response.headers['cache-control']).toBe('no-store');
      let job = response.json().data;
      for (let attempt = 0; attempt < 50 && ['pending', 'running'].includes(job.status); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        response = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
        job = response.json().data;
      }
      expect(job.status).toBe('success'); // legacy compatibility field
      expect(job.progressSnapshot).toMatchObject({ status: 'completed', stage: 'completed', overallPercent: 100, completedSources: 1, totalSources: 1, artifacts: { snapshotAvailable: true, reportAvailable: true, exportAvailable: true, outputCommitted: true } });
    } finally { await app.close(); }
  });

  it('completes an explicit dry run as a preview without pretending its artifacts exist', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-progress-dry-run-'));
    roots.push(root);
    writeFileSync(join(root, 'input.json'), JSON.stringify([{ bookSourceName: '预览书源', bookSourceUrl: 'https://example.test', bookSourceType: 0, ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' } }]));
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const started = await app.inject({ method: 'POST', url: '/api/process', payload: { inputPath: 'input.json', simpleOptions, online: false, dryRun: true } });
      const jobId = started.json().data.jobId as string;
      let job = (await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` })).json().data;
      for (let attempt = 0; attempt < 50 && ['pending', 'running'].includes(job.status); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        job = (await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` })).json().data;
      }
      expect(job.progressSnapshot).toMatchObject({ jobType: 'process-preview', status: 'completed', stage: 'completed', overallPercent: 100, completedSources: 1, totalSources: 1, artifacts: { snapshotAvailable: false, reportAvailable: false, exportAvailable: false, outputCommitted: false } });
    } finally { await app.close(); }
  });

  it('keeps an empty input non-successful until its output lifecycle is deliberately defined', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-progress-empty-'));
    roots.push(root);
    writeFileSync(join(root, 'input.json'), '[]');
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const started = await app.inject({ method: 'POST', url: '/api/process', payload: { inputPath: 'input.json', simpleOptions, online: false } });
      const jobId = started.json().data.jobId as string;
      let job = (await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` })).json().data;
      for (let attempt = 0; attempt < 50 && ['pending', 'running'].includes(job.status); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        job = (await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` })).json().data;
      }
      expect(job).toMatchObject({ status: 'failed', progressSnapshot: { overallPercent: 0, artifacts: { snapshotAvailable: false, reportAvailable: false, exportAvailable: false, outputCommitted: false } } });
    } finally { await app.close(); }
  });
});
