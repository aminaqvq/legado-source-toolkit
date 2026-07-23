import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createServerApp } from '../src/server/app.js';
import { buildValidationSnapshot, writeValidationSnapshot } from '../src/core/validation-retention.js';
import { hashSourceContent, writeUrlRewriteAssessments, type UrlRewriteAssessment, type UrlValidationEvidence } from '../src/core/url-rewrite.js';

const roots: string[] = [];
const fullChainEvidence = (checkedUrl: string): UrlValidationEvidence => ({ checkedUrl, connectivity: { status: 'passed' }, search: { status: 'passed', summary: { resultCount: 1, extractedFields: ['items'] } }, detail: { status: 'passed', summary: { extractedFields: ['name', 'tocUrl'] } }, toc: { status: 'passed', summary: { tocCount: 1 } }, content: { status: 'passed', summary: { contentLength: 100 } }, redirects: [] });
const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close())); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

function setup(sourceUrl = 'HTTP://EXAMPLE.COM:80/#fragment') {
  const root = mkdtempSync(join(tmpdir(), 'lst-url-rewrite-api-'));
  roots.push(root);
  const runDir = join(root, 'run');
  mkdirSync(join(runDir, 'reports'), { recursive: true });
  const snapshot = buildValidationSnapshot([{ originalIndex: 0, sourceId: 'source', status: 'verified', originalSource: { bookSourceUrl: sourceUrl }, assessment: { sourceId: 'source', status: 'verified', primaryReason: 'VERIFIED_FULL_CHAIN', reasons: ['VERIFIED_FULL_CHAIN'], evidence: [], capabilities: { structurePassed: true, connectivityPassed: true, searchPassed: true, detailPassed: true, tocPassed: true, contentPassed: true }, checkedAt: '2026-07-20T00:00:00.000Z' } }]);
  writeValidationSnapshot(join(runDir, 'reports', 'validation-snapshot.json'), snapshot);
  return { root, runDir, snapshot, source: snapshot.sources[0] };
}

describe('URL rewrite result API', () => {
  it('previews candidates without network and rejects client-controlled URLs or state', async () => {
    const { root } = setup();
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    apps.push(app);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));

    const preview = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/preview', payload: {} });
    const malformed = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/preview', payload: { candidateUrl: 'https://attacker.example' } });

    expect(preview.statusCode).toBe(200);
    expect(preview.json().data.assessments[0]).toMatchObject({ sourceId: 'source', status: 'candidate-generated', candidateUrl: 'http://example.com/' });
    expect(malformed.statusCode).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('recovers persisted assessments after app recreation without modifying snapshot', async () => {
    const { root, runDir, snapshot, source } = setup();
    const before = JSON.stringify(snapshot);
    const originalUrl = source.originalSource.bookSourceUrl!;
    const candidateUrl = 'http://example.com/';
    const assessment: UrlRewriteAssessment = { schemaVersion: 1, sourceId: source.sourceId, snapshotId: snapshot.snapshotId, sourceContentHash: hashSourceContent(source.originalSource), originalUrl, candidateUrl, status: 'verified-safe', verificationLevel: 'full-chain', originalEvidence: fullChainEvidence(originalUrl), candidateEvidence: fullChainEvidence(candidateUrl), reasonCode: 'FULL_CHAIN_EQUIVALENT', reason: '完整验证通过', validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1', ssrfPolicyVersion: 'secure-http-client-v1', createdAt: '2026-07-20T00:00:00.000Z', checkedAt: '2026-07-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', transformationEvent: { id: 'event-source', stage: 'url-rewrite', ruleId: 'url.apply-verified-safe-candidate', sourceId: source.sourceId, field: 'bookSourceUrl', before: originalUrl, after: candidateUrl, reason: '完整验证通过', confidence: 1, reversible: true, metadata: { assessmentStatus: 'verified-safe', verificationLevel: 'full-chain', snapshotId: snapshot.snapshotId, validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1' } } };
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, [assessment]);
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    apps.push(app);

    const [summary, list] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/results/run/url-rewrite/summary' }),
      app.inject({ method: 'GET', url: '/api/results/run/url-rewrite/assessments' }),
    ]);

    expect(summary.statusCode).toBe(200);
    expect(summary.json().data).toMatchObject({ verifiedSafe: 1, applied: 0 });
    expect(list.statusCode).toBe(200);
    expect(list.json().data[0]).toMatchObject({ status: 'verified-safe', candidateUrl: 'http://example.com/' });
    const detail = await app.inject({ method: 'GET', url: '/api/results/run/url-rewrite/assessments/source' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data).toMatchObject({ sourceId: 'source', status: 'verified-safe' });
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('runs an injected full-chain verifier through the real task, persists the assessment, and reexports offline', async () => {
    const { root, snapshot } = setup();
    const snapshotBefore = JSON.stringify(snapshot);
    const app = await createServerApp({
      workspaceRoot: root,
      webDistPath: '__missing_test_web_dist__',
      urlRewriteValidator: async (_source, checkedUrl) => fullChainEvidence(checkedUrl),
    });
    apps.push(app);

    const started = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/validate', payload: {} });
    expect(started.statusCode).toBe(200);
    const { jobId } = started.json().data;
    let job = (await app.inject({ method: 'GET', url: `/api/results/run/url-rewrite/jobs/${jobId}` })).json().data;
    for (let attempt = 0; attempt < 10 && ['pending', 'running'].includes(job.status); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      job = (await app.inject({ method: 'GET', url: `/api/results/run/url-rewrite/jobs/${jobId}` })).json().data;
    }

    expect(job).toMatchObject({ status: 'completed', completed: 1, summary: { verifiedSafe: 1 }, progressSnapshot: { jobType: 'url-rewrite', status: 'completed', stage: 'completed', overallPercent: 100, completedSources: 1, totalSources: 1 } });
    const persisted = await app.inject({ method: 'GET', url: '/api/results/run/url-rewrite/assessments/source' });
    expect(persisted.json().data).toMatchObject({ status: 'verified-safe', verificationLevel: 'full-chain', candidateUrl: 'http://example.com/' });
    const exported = await app.inject({ method: 'POST', url: '/api/results/run/reexports', payload: { profile: { profileName: 'safe', resultName: 'safe', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true } } });
    expect(exported.statusCode).toBe(200);
    expect(exported.json().data).toMatchObject({ urlRewriteSummary: { applied: 1 } });
    expect(JSON.stringify(snapshot)).toBe(snapshotBefore);
  });

  it('does not expose or cancel a URL rewrite task through another result directory', async () => {
    const { root } = setup('HTTP://LOCALHOST:80/#fragment');
    mkdirSync(join(root, 'other', 'reports'), { recursive: true });
    writeValidationSnapshot(join(root, 'other', 'reports', 'validation-snapshot.json'), buildValidationSnapshot([{ originalIndex: 0, sourceId: 'other', status: 'verified', originalSource: { bookSourceUrl: 'HTTP://LOCALHOST:80/#fragment' } }]));
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    apps.push(app);

    const started = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/validate', payload: {} });
    const { jobId } = started.json().data;
    expect((await app.inject({ method: 'GET', url: `/api/results/other/url-rewrite/jobs/${jobId}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/results/other/url-rewrite/jobs/${jobId}/cancel`, payload: {} })).statusCode).toBe(404);
  });

  it('publishes cancellation immediately and rejects late candidate progress', async () => {
    const { root } = setup();
    let releaseValidation!: () => void;
    const app = await createServerApp({
      workspaceRoot: root,
      webDistPath: '__missing_test_web_dist__',
      urlRewriteValidator: async (_source, checkedUrl) => {
        await new Promise<void>(resolve => { releaseValidation = resolve; });
        return fullChainEvidence(checkedUrl);
      },
    });
    apps.push(app);

    const started = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/validate', payload: {} });
    const { jobId } = started.json().data;
    for (let attempt = 0; attempt < 10 && !releaseValidation; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    const cancelled = await app.inject({ method: 'POST', url: `/api/results/run/url-rewrite/jobs/${jobId}/cancel`, payload: {} });
    expect(cancelled.json().data.progressSnapshot).toMatchObject({ status: 'cancelled', stage: 'cancelled', overallPercent: 0, completedSources: 0, totalSources: 1 });

    releaseValidation();
    await new Promise(resolve => setTimeout(resolve, 10));
    const finished = await app.inject({ method: 'GET', url: `/api/results/run/url-rewrite/jobs/${jobId}` });
    expect(finished.json().data.progressSnapshot).toMatchObject({ status: 'cancelled', completedSources: 0, totalSources: 1 });
  });

  it('keeps a cancelled URL rewrite task cancelled when a late validator rejects', async () => {
    const { root } = setup();
    let rejectValidation!: (error: Error) => void;
    const app = await createServerApp({
      workspaceRoot: root,
      webDistPath: '__missing_test_web_dist__',
      urlRewriteValidator: async () => new Promise<UrlValidationEvidence>((_resolve, reject) => { rejectValidation = reject; }),
    });
    apps.push(app);

    const started = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/validate', payload: {} });
    const { jobId } = started.json().data;
    for (let attempt = 0; attempt < 10 && !rejectValidation; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    await app.inject({ method: 'POST', url: `/api/results/run/url-rewrite/jobs/${jobId}/cancel`, payload: {} });
    rejectValidation(new Error('late validation failure'));
    await new Promise(resolve => setTimeout(resolve, 10));

    const status = await app.inject({ method: 'GET', url: `/api/results/run/url-rewrite/jobs/${jobId}` });
    expect(status.json().data.progressSnapshot).toMatchObject({ status: 'cancelled', stage: 'cancelled', completedSources: 0, totalSources: 1 });
  });

  it('starts a bounded asynchronous validation task instead of accepting replacement URLs from the client', async () => {
    const { root } = setup('HTTP://LOCALHOST:80/#fragment');
    const app = await createServerApp({ workspaceRoot: root, webDistPath: '__missing_test_web_dist__' });
    apps.push(app);
    const started = await app.inject({ method: 'POST', url: '/api/results/run/url-rewrite/validate', payload: {} });
    expect(started.statusCode).toBe(200);
    const { jobId } = started.json().data;
    const status = await app.inject({ method: 'GET', url: `/api/results/run/url-rewrite/jobs/${jobId}` });
    expect(status.statusCode).toBe(200);
    expect(status.json().data).toMatchObject({ id: jobId, totalCandidates: 1, progressSnapshot: { jobType: 'url-rewrite', overallPercent: expect.any(Number) } });
    const badCancel = await app.inject({ method: 'POST', url: `/api/results/run/url-rewrite/jobs/${jobId}/cancel`, payload: { candidateUrl: 'https://attacker.example' } });
    expect(badCancel.statusCode).toBe(400);
  });
});
