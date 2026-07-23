import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { buildDedupePlan } from '../src/core/dedupe-v2.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';
import { hashSourceContent, writeUrlRewriteAssessments, type UrlRewriteAssessment, type UrlValidationEvidence } from '../src/core/url-rewrite.js';

const roots: string[] = [];
const fullChainEvidence = (checkedUrl: string): UrlValidationEvidence => ({ checkedUrl, connectivity: { status: 'passed' }, search: { status: 'passed', summary: { resultCount: 1, extractedFields: ['items'] } }, detail: { status: 'passed', summary: { extractedFields: ['name', 'tocUrl'] } }, toc: { status: 'passed', summary: { tocCount: 1 } }, content: { status: 'passed', summary: { contentLength: 100 } }, redirects: [] });
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('URL rewrite dedupe isolation', () => {
  it('does not fail or count a rewrite for a verified candidate that dedupe removed', () => {
    const runDir = mkdtempSync(join(tmpdir(), 'lst-url-dedupe-'));
    roots.push(runDir);
    const snapshot = buildValidationSnapshot([
      { originalIndex: 0, sourceId: 'winner', status: 'verified', score: 2, originalSource: { bookSourceName: 'winner', bookSourceUrl: 'http://same.example.com/' } },
      { originalIndex: 1, sourceId: 'removed', status: 'verified', score: 1, originalSource: { bookSourceName: 'removed', bookSourceUrl: 'HTTP://SAME.example.com:80/#fragment' } },
    ]);
    const removed = snapshot.sources[1];
    const candidateUrl = 'http://same.example.com/';
    const originalUrl = removed.originalSource.bookSourceUrl!;
    const assessment: UrlRewriteAssessment = { schemaVersion: 1, sourceId: 'removed', snapshotId: snapshot.snapshotId, sourceContentHash: hashSourceContent(removed.originalSource), originalUrl, candidateUrl, status: 'verified-safe', verificationLevel: 'full-chain', originalEvidence: fullChainEvidence(originalUrl), candidateEvidence: fullChainEvidence(candidateUrl), reasonCode: 'FULL_CHAIN_EQUIVALENT', reason: '完整验证通过', validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1', ssrfPolicyVersion: 'secure-http-client-v1', createdAt: '2026-07-20T00:00:00.000Z', checkedAt: '2026-07-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', transformationEvent: { id: 'removed-event', stage: 'url-rewrite', ruleId: 'url.apply-verified-safe-candidate', sourceId: 'removed', field: 'bookSourceUrl', before: originalUrl, after: candidateUrl, reason: '完整验证通过', confidence: 1, reversible: true, metadata: { assessmentStatus: 'verified-safe', verificationLevel: 'full-chain', snapshotId: snapshot.snapshotId, validatorVersion: 'full-chain-secure-v1', candidateGeneratorVersion: 'conservative-v1' } } };
    writeUrlRewriteAssessments(runDir, snapshot.snapshotId, [assessment]);
    const beforePlan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'same-url-best' });
    const manifest = reexportFromSnapshot(snapshot, createExportProfile(snapshot, { profileName: 'safe', resultName: 'safe', outputScope: 'verified-only', dedupeMode: 'same-url-best', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: true }), { runDir, networkPolicy: 'forbid' });
    const output = JSON.parse(readFileSync(join(runDir, 'exports', manifest.exportId, 'sources.json'), 'utf8'));
    const afterPlan = buildDedupePlan(snapshot, { outputScope: 'verified-only', dedupeMode: 'same-url-best' });

    expect(output).toHaveLength(1);
    expect(manifest.urlRewriteSummary).toMatchObject({ verifiedSafe: 1, applied: 0 });
    expect(manifest.urlRewriteEvents).toEqual([]);
    expect(beforePlan.groups.map(group => group.groupId)).toEqual(afterPlan.groups.map(group => group.groupId));
    expect(beforePlan.members.map(member => ({ id: member.sourceId, keep: member.finalKeep, rank: member.suggestedRank }))).toEqual(afterPlan.members.map(member => ({ id: member.sourceId, keep: member.finalKeep, rank: member.suggestedRank })));
  });
});
