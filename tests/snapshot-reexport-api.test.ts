import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerApp } from '../src/server/app.js';
import { JobStore } from '../src/server/services/job-store.js';
import { buildValidationSnapshot, writeValidationSnapshot } from '../src/core/validation-retention.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function makeJob() {
  const root = mkdtempSync(join(tmpdir(), 'lst-reexport-api-'));
  roots.push(root);
  const resultDir = join(root, 'run');
  const jobId = `snapshot-${Date.now()}-${Math.random()}`;
  const jobStore = new JobStore(root);
  jobStore.create(jobId);
  jobStore.setResultDir(jobId, resultDir);
  writeValidationSnapshot(join(resultDir, 'reports', 'validation-snapshot.json'), buildValidationSnapshot([
    { originalIndex: 0, status: 'verified', originalSource: { bookSourceName: '确认', bookSourceUrl: 'https://one.example.com', bookSourceType: 0 } },
    { originalIndex: 1, status: 'unknown', originalSource: { bookSourceName: '未知', bookSourceUrl: 'https://one.example.com/', bookSourceType: 0 } },
  ]));
  return { root, resultDir, jobId, jobStore };
}

const profile = { profileName: '最大保留', resultName: '最大保留结果', outputScope: 'maximum', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true };

describe('snapshot reexport API', () => {
  it('creates preview, independent exports and persistent history without network', async () => {
    const { root, jobId, jobStore } = makeJob();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__', jobStore });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_CALL_FORBIDDEN_IN_REEXPORT'));
    try {
      const preview = await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/export-preview`, payload: { profile } });
      const first = await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/exports`, payload: { profile } });
      const second = await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/exports`, payload: { profile: { ...profile, resultName: '第二版' } } });
      const history = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/exports` });
      const profiles = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/export-profiles` });
      expect(preview.statusCode).toBe(200);
      expect(preview.json().data.counts.selectedByScope).toBe(2);
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(first.json().data.exportId).not.toBe(second.json().data.exportId);
      const artifactId = first.json().data.artifacts[0].artifactId as string;
      expect(artifactId).toMatch(/^[0-9a-f-]{36}$/i);
      expect((await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/artifacts` })).json().data).toContainEqual(expect.objectContaining({ artifactId }));
      expect((await app.inject({ method: 'GET', url: `/api/artifacts/${artifactId}/download` })).body).toContain('确认');
      expect(history.json().data).toHaveLength(2);
      expect(profiles.json().data).toHaveLength(2);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('restores persistent reexport history and artifacts through result routes without JobStore lookup', async () => {
    const { root } = makeJob();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const created = await app.inject({ method: 'POST', url: '/api/results/run/reexports', payload: { profile } });
      const restored = await app.inject({ method: 'GET', url: '/api/results/run/reexports' });
      expect(created.statusCode).toBe(200);
      expect(created.json().data.progressSnapshot).toMatchObject({ jobType: 'reexport', status: 'completed', stage: 'completed', overallPercent: 100, totalSources: 2, artifacts: { snapshotAvailable: true, reportAvailable: true, exportAvailable: true, outputCommitted: true } });
      expect(restored.statusCode).toBe(200);
      expect(restored.json().data.exports).toHaveLength(1);
      expect(restored.json().data.snapshot.sourceCount).toBe(2);
    } finally { await app.close(); }
    const restarted = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    try {
      const artifacts = await restarted.inject({ method: 'GET', url: '/api/results/run/artifacts' });
      const artifactId = artifacts.json().data[0].artifactId as string;
      expect(artifacts.statusCode).toBe(200);
      expect(artifactId).toMatch(/^[0-9a-f-]{36}$/i);
      expect((await restarted.inject({ method: 'GET', url: `/api/artifacts/${artifactId}/download` })).body).toContain('确认');
    } finally { await restarted.close(); }
  });

  it('persists group decisions through result routes and rejects stale or invalid selections without network', async () => {
    const { root } = makeJob();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_CALL_FORBIDDEN'));
    try {
      const groups = await app.inject({ method: 'GET', url: '/api/results/run/dedupe-groups?outputScope=maximum&dedupeMode=same-url-best' });
      expect(groups.statusCode).toBe(200);
      expect(groups.json().data).toHaveLength(1);
      const groupId = groups.json().data[0].groupId as string;
      const saved = await app.inject({ method: 'PUT', url: `/api/results/run/dedupe-groups/${groupId}/decision`, payload: { outputScope: 'maximum', dedupeMode: 'same-url-best', decision: { type: 'keep-all' } } });
      expect(saved.statusCode).toBe(200);
      const restored = await app.inject({ method: 'GET', url: `/api/results/run/dedupe-groups/${groupId}?outputScope=maximum&dedupeMode=same-url-best` });
      expect(restored.json().data.userDecision.type).toBe('keep-all');
      const invalid = await app.inject({ method: 'PUT', url: '/api/results/run/dedupe-groups/not-a-group/decision', payload: { outputScope: 'maximum', dedupeMode: 'same-url-best', decision: { type: 'keep-selected', sourceIds: [] } } });
      expect(invalid.statusCode).toBe(400);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('rejects malformed profiles and does not accept source or path injection', async () => {
    const { root, jobId, jobStore } = makeJob();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing__', jobStore });
    try {
      expect((await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/exports`, payload: { profile: { ...profile, resultName: '../escape' } } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/exports`, payload: { profile: { ...profile, outputScope: 'everything' }, sources: [{}] } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/exports`, payload: { profile: { ...profile, dedupeMode: 'comprehensive-best' } } })).statusCode).toBe(200);
    } finally { await app.close(); }
  });
});
