import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import { hashSourceContent, writeUrlRewriteAssessments, type UrlRewriteAssessment, type UrlValidationEvidence } from '../src/core/url-rewrite.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

function fullChainEvidence(checkedUrl: string): UrlValidationEvidence { return { checkedUrl, connectivity: { status: 'passed' }, search: { status: 'passed', summary: { resultCount: 1, extractedFields: ['items'] } }, detail: { status: 'passed', summary: { extractedFields: ['name', 'tocUrl'] } }, toc: { status: 'passed', summary: { tocCount: 1 } }, content: { status: 'passed', summary: { contentLength: 100 } }, redirects: [] }; }
function assessment(snapshotId: string, source: { sourceId: string; originalSource: object; originalUrl?: string }, status: UrlRewriteAssessment['status'], candidateUrl?: string): UrlRewriteAssessment {
  const originalUrl = source.originalUrl ?? (source.originalSource as { bookSourceUrl: string }).bookSourceUrl;
  const common = { schemaVersion: 1, sourceId: source.sourceId, snapshotId, sourceContentHash: hashSourceContent(source.originalSource), originalUrl, candidateUrl, verificationLevel: status === 'verified-safe' ? 'full-chain' as const : 'none' as const, reasonCode: status === 'verified-safe' ? 'FULL_CHAIN_EQUIVALENT' as const : status === 'rejected-regression' ? 'CANDIDATE_CONTENT_FAILED' as const : status === 'rejected-security' ? 'CANDIDATE_PRIVATE_NETWORK' as const : 'NETWORK_TIMEOUT' as const, reason: status === 'verified-safe' ? '完整验证通过' : '不应用候选', validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1', ssrfPolicyVersion: 'secure-http-client-v1', createdAt: '2026-07-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' };
  return status === 'verified-safe' ? { ...common, status, originalEvidence: fullChainEvidence(originalUrl), candidateEvidence: fullChainEvidence(candidateUrl!), checkedAt: '2026-07-20T00:00:00.000Z', transformationEvent: { id: `event-${source.sourceId}`, stage: 'url-rewrite', ruleId: 'url.apply-verified-safe-candidate', sourceId: source.sourceId, field: 'bookSourceUrl', before: originalUrl, after: candidateUrl!, reason: '完整验证通过', confidence: 1, reversible: true, metadata: { assessmentStatus: 'verified-safe', verificationLevel: 'full-chain', snapshotId, validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1' } } } : { ...common, status };
}

describe('phase 5 4,000-source offline rewrite regression', () => {
  it('changes exactly the 300 verified-safe export copies without changing snapshot or dedupe', () => {
    const runDir = mkdtempSync(join(tmpdir(), 'lst-url-rewrite-4000-'));
    roots.push(runDir);
    const snapshot = buildValidationSnapshot(Array.from({ length: 4000 }, (_, index) => ({
      originalIndex: index, sourceId: `source-${index}`, status: 'verified' as const,
      originalSource: { bookSourceName: `源 ${index}`, bookSourceUrl: index < 600 ? `HTTP://Example-${index}.example.com:80/path?x=${index}#fragment` : `https://unique-${index}.example.com/path?x=${index}` },
      assessment: { sourceId: `source-${index}`, status: 'verified' as const, primaryReason: 'VERIFIED_FULL_CHAIN' as const, reasons: ['VERIFIED_FULL_CHAIN' as const], evidence: [], capabilities: { structurePassed: true, connectivityPassed: true, searchPassed: true, detailPassed: true, tocPassed: true, contentPassed: true }, checkedAt: '2026-07-20T00:00:00.000Z' }, score: index,
    })));
    const before = JSON.stringify(snapshot);
    const assessments = snapshot.sources.slice(0, 600).map((source, index) => assessment(snapshot.snapshotId, source, index < 300 ? 'verified-safe' : index < 400 ? 'rejected-regression' : index < 500 ? 'unknown' : 'rejected-security', index < 300 ? `http://example-${index}.example.com/path?x=${index}` : `http://candidate-${index}.example.com/path?x=${index}`));
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, assessments);
    const profile = (safeUrlRewrite: boolean) => createExportProfile(snapshot, { profileName: safeUrlRewrite ? 'on' : 'off', resultName: safeUrlRewrite ? 'on' : 'off', outputScope: 'maximum', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite });
    const beforePlan = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'keep-all' });
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    const off = reexportFromSnapshot(snapshot, profile(false), { runDir, networkPolicy: 'forbid' });
    const on = reexportFromSnapshot(snapshot, profile(true), { runDir, networkPolicy: 'forbid' });
    const afterPlan = buildDedupePlan(snapshot, { outputScope: 'maximum', dedupeMode: 'keep-all' });
    const offSources = JSON.parse(readFileSync(join(runDir, 'exports', off.exportId, 'sources.json'), 'utf8'));
    const onSources = JSON.parse(readFileSync(join(runDir, 'exports', on.exportId, 'sources.json'), 'utf8'));

    expect(snapshot.sourceCount).toBe(4000);
    expect(offSources).toHaveLength(4000);
    expect(onSources).toHaveLength(4000);
    expect(on.urlRewriteSummary).toMatchObject({ candidates: 600, verifiedSafe: 300, applied: 300, rejectedRegression: 100, rejectedSecurity: 100, unknown: 100 });
    expect(on.urlRewriteEvents).toHaveLength(300);
    expect(onSources.filter((source: { bookSourceUrl: string }, index: number) => source.bookSourceUrl !== offSources[index].bookSourceUrl)).toHaveLength(300);
    expect(beforePlan.groups.map(group => group.groupId)).toEqual(afterPlan.groups.map(group => group.groupId));
    expect(beforePlan.members.map(member => member.finalKeep)).toEqual(afterPlan.members.map(member => member.finalKeep));
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(network).not.toHaveBeenCalled();
  }, 30_000);
});
