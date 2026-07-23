import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import { hashSourceContent, readUrlRewriteAssessments, writeUrlRewriteAssessments, type UrlRewriteAssessment, type UrlValidationEvidence } from '../src/core/url-rewrite.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

function setup() {
  const runDir = mkdtempSync(join(tmpdir(), 'lst-url-assessment-'));
  roots.push(runDir);
  const snapshot = buildValidationSnapshot([{ originalIndex: 0, status: 'verified', originalSource: {
    bookSourceName: '源', bookSourceUrl: 'HTTP://EXAMPLE.COM:80/path#old',
    ruleSearch: { bookList: '.item', name: '.name', bookUrl: 'a@href' }, ruleBookInfo: { name: 'h1' }, ruleToc: { chapterList: 'li', chapterName: 'a' }, ruleContent: { content: '#content' },
  }, assessment: { sourceId: 'source-0', status: 'verified', primaryReason: 'VERIFIED_FULL_CHAIN', reasons: ['VERIFIED_FULL_CHAIN'], evidence: [], capabilities: { structurePassed: true, connectivityPassed: true, searchPassed: true, detailPassed: true, tocPassed: true, contentPassed: true }, checkedAt: '2026-07-20T00:00:00.000Z' } }]);
  return { runDir, snapshot, source: snapshot.sources[0] };
}

function fullChainEvidence(checkedUrl: string): UrlValidationEvidence {
  return { checkedUrl, connectivity: { status: 'passed' }, search: { status: 'passed', summary: { resultCount: 1, extractedFields: ['items'] } }, detail: { status: 'passed', summary: { extractedFields: ['name', 'tocUrl'] } }, toc: { status: 'passed', summary: { tocCount: 1 } }, content: { status: 'passed', summary: { contentLength: 100 } }, redirects: [] };
}

function verified(snapshot: ReturnType<typeof buildValidationSnapshot>, source: ReturnType<typeof setup>['source']): UrlRewriteAssessment {
  const originalUrl = source.originalUrl ?? source.originalSource.bookSourceUrl!;
  const candidateUrl = 'http://example.com/path';
  return { schemaVersion: 1, sourceId: source.sourceId, snapshotId: snapshot.snapshotId, sourceContentHash: hashSourceContent(source.originalSource), originalUrl, candidateUrl, status: 'verified-safe', verificationLevel: 'full-chain', originalEvidence: fullChainEvidence(originalUrl), candidateEvidence: fullChainEvidence(candidateUrl), reasonCode: 'FULL_CHAIN_EQUIVALENT', reason: '完整验证通过', validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1', ssrfPolicyVersion: 'secure-http-client-v1', createdAt: '2026-07-20T00:00:00.000Z', checkedAt: '2026-07-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', transformationEvent: { id: 'event-1', stage: 'url-rewrite', ruleId: 'url.apply-verified-safe-candidate', sourceId: source.sourceId, field: 'bookSourceUrl', before: originalUrl, after: candidateUrl, reason: '完整验证通过', confidence: 1, reversible: true, metadata: { assessmentStatus: 'verified-safe', verificationLevel: 'full-chain', snapshotId: snapshot.snapshotId, validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1' } } };
}

describe('URL rewrite assessment persistence and stale protection', () => {
  it('atomically persists verified evidence, applies only to an export copy, and rolls back when disabled', () => {
    const { runDir, snapshot, source } = setup();
    const before = JSON.stringify(snapshot);
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, [verified(snapshot, source)]);
    expect(readUrlRewriteAssessments(runDir, snapshot)).toHaveLength(1);
    const enabled = createExportProfile(snapshot, { profileName: 'on', resultName: 'on', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true });
    const disabled = createExportProfile(snapshot, { profileName: 'off', resultName: 'off', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: false });
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    const on = reexportFromSnapshot(snapshot, enabled, { runDir, networkPolicy: 'forbid' });
    const off = reexportFromSnapshot(snapshot, disabled, { runDir, networkPolicy: 'forbid' });
    expect(JSON.parse(readFileSync(join(runDir, 'exports', on.exportId, 'sources.json'), 'utf8'))[0].bookSourceUrl).toBe('http://example.com/path');
    expect(JSON.parse(readFileSync(join(runDir, 'exports', off.exportId, 'sources.json'), 'utf8'))[0].bookSourceUrl).toBe(source.originalUrl ?? source.originalSource.bookSourceUrl);
    expect(on.urlRewriteSummary.applied).toBe(1);
    expect(on.urlRewriteEvents).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it('fails closed when a persisted verified-safe assessment omits full-chain proof', () => {
    const { runDir, snapshot, source } = setup();
    const { originalEvidence: _originalEvidence, candidateEvidence: _candidateEvidence, ...tampered } = verified(snapshot, source);
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, [tampered]);
    const profile = createExportProfile(snapshot, { profileName: 'missing-proof', resultName: 'missing-proof', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true });
    const result = reexportFromSnapshot(snapshot, profile, { runDir, networkPolicy: 'forbid' });

    expect(JSON.parse(readFileSync(join(runDir, 'exports', result.exportId, 'sources.json'), 'utf8'))[0].bookSourceUrl).toBe(source.originalUrl ?? source.originalSource.bookSourceUrl);
    expect(result.urlRewriteSummary.applied).toBe(0);
  });

  it('rejects a tampered verified-safe candidate and retains original URL offline', () => {
    const { runDir, snapshot, source } = setup();
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, [{ ...verified(snapshot, source), candidateUrl: 'http://127.0.0.1/' }]);
    const profile = createExportProfile(snapshot, { profileName: 'tampered', resultName: 'tampered', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true });
    const result = reexportFromSnapshot(snapshot, profile, { runDir, networkPolicy: 'forbid' });
    expect(JSON.parse(readFileSync(join(runDir, 'exports', result.exportId, 'sources.json'), 'utf8'))[0].bookSourceUrl).toBe(source.originalUrl ?? source.originalSource.bookSourceUrl);
    expect(result.urlRewriteSummary.applied).toBe(0);
  });

  it('marks changed source content stale and retains original URL offline', () => {
    const { runDir, snapshot, source } = setup();
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, [{ ...verified(snapshot, source), sourceContentHash: 'different' }]);
    expect(readUrlRewriteAssessments(runDir, snapshot)[0]).toMatchObject({ status: 'stale', reasonCode: 'ASSESSMENT_STALE' });
    const profile = createExportProfile(snapshot, { profileName: 'stale', resultName: 'stale', outputScope: 'verified-only', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true });
    const result = reexportFromSnapshot(snapshot, profile, { runDir, networkPolicy: 'forbid' });
    expect(JSON.parse(readFileSync(join(runDir, 'exports', result.exportId, 'sources.json'), 'utf8'))[0].bookSourceUrl).toBe(source.originalUrl ?? source.originalSource.bookSourceUrl);
    expect(result.urlRewriteSummary.stale).toBe(1);
  });
});
