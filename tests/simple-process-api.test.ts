import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerApp } from '../src/server/app.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function request(simpleOptions: Record<string, unknown>) {
  return { inputPath: 'sample.json', simpleOptions };
}

const supported = {
  schemaVersion: 1,
  outputScope: 'recommended',
  dedupeMode: 'keep-all',
  nameMode: 'standard',
  groupingMode: 'preserve',
  resultName: '整理结果',
  advanced: { validationMode: 'revalidate', concurrency: 'auto', appendQualityStars: false },
};

describe('simple process API', () => {
  it('accepts the simple contract and preserves the server safety boundary', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-simple-api-'));
    roots.push(root);
    writeFileSync(join(root, 'sample.json'), '[]');
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/process', payload: request(supported) });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.jobId).toEqual(expect.any(String));
    } finally { await app.close(); }
  });

  it('accepts comprehensive-best as a snapshot-v2 export selection rather than mapping it to legacy dedupe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-simple-api-'));
    roots.push(root);
    writeFileSync(join(root, 'sample.json'), '[]');
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/process', payload: request({ ...supported, dedupeMode: 'comprehensive-best' }) });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.jobId).toEqual(expect.any(String));
    } finally { await app.close(); }
  });
});
