import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerApp } from '../src/server/app.js';
import { JobStore } from '../src/server/services/job-store.js';
import { buildValidationSnapshot, writeValidationSnapshot } from '../src/core/validation-retention.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function setupSnapshot() {
  const root = mkdtempSync(join(tmpdir(), 'lst-validation-api-'));
  roots.push(root);
  const resultDir = join(root, 'validation-run');
  const snapshot = buildValidationSnapshot([
    { originalIndex: 0, status: 'verified', originalSource: { bookSourceName: '已验证', bookSourceUrl: 'https://verified.example.com' } },
    { originalIndex: 1, status: 'complex_unverified', originalSource: { bookSourceName: '复杂', bookSourceUrl: 'https://complex.example.com' } },
    { originalIndex: 2, status: 'unknown', originalSource: { bookSourceName: '未知', bookSourceUrl: 'https://unknown.example.com' } },
    { originalIndex: 3, status: 'hard_invalid', originalSource: { bookSourceName: '无效', bookSourceUrl: 'bad://' } },
  ]);
  writeValidationSnapshot(join(resultDir, 'reports', 'validation-snapshot.json'), snapshot);
  const jobId = `validation-${Date.now()}-${Math.random()}`;
  const jobStore = new JobStore(root);
  expect(jobStore.create(jobId)).not.toBeNull();
  jobStore.setResultDir(jobId, resultDir);
  return { root, resultDir, snapshot, jobId, jobStore };
}

describe('validation snapshot API', () => {
  it('previews and exports a new scope without mutating the saved snapshot', async () => {
    const { root, resultDir, snapshot, jobId, jobStore } = setupSnapshot();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__', jobStore });
    try {
      const snapshotBefore = readFileSync(join(resultDir, 'reports', 'validation-snapshot.json'), 'utf8');
      const read = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/validation-snapshot` });
      expect(read.statusCode).toBe(200);
      expect(read.json().data.sourceCount).toBe(4);

      const preview = await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/export-preview`, payload: { outputScope: 'maximum' } });
      expect(preview.statusCode).toBe(200);
      expect(preview.json().data).toMatchObject({ outputScope: 'maximum', exportCount: 3, hardInvalidCount: 1 });

      const exported = await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/export`, payload: { outputScope: 'recommended' } });
      expect(exported.statusCode).toBe(200);
      expect(exported.json().data).toMatchObject({ outputScope: 'recommended', exportCount: 2, exportId: expect.any(String) });
      expect(readFileSync(join(resultDir, 'reports', 'validation-snapshot.json'), 'utf8')).toBe(snapshotBefore);
      expect(JSON.parse(readFileSync(join(resultDir, 'exports', exported.json().data.exportId, 'sources.json'), 'utf8'))).toHaveLength(2);
      expect(snapshot.sources.map(source => source.assessment.status)).toEqual(['verified', 'complex_unverified', 'unknown', 'hard_invalid']);
    } finally {
      await app.close();
    }
  });

  it('rejects invalid scopes, missing jobs, and malformed snapshots without accepting paths', async () => {
    const { root, resultDir, jobId, jobStore } = setupSnapshot();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__', jobStore });
    try {
      expect((await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/export-preview`, payload: { outputScope: 'all' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: '/api/jobs/../../windows/validation-snapshot' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/api/jobs/missing/validation-snapshot' })).statusCode).toBe(404);
      writeFileSync(join(resultDir, 'reports', 'validation-snapshot.json'), '{"schemaVersion":999}', 'utf8');
      const corrupt = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}/validation-snapshot` });
      expect(corrupt.statusCode).toBe(422);
      expect(corrupt.json().error.code).toBe('INVALID_VALIDATION_SNAPSHOT');
    } finally {
      await app.close();
    }
  });
});
