import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../src/server/app.js';
import { buildValidationSnapshot, writeValidationSnapshot } from '../src/core/validation-retention.js';
import type { UrlValidationEvidence } from '../src/core/url-rewrite.js';

const runDir = path.join(process.cwd(), 'phase5-e2e');
const reportsDir = path.join(runDir, 'reports');
fs.mkdirSync(reportsDir, { recursive: true });

const snapshot = buildValidationSnapshot([{
  originalIndex: 0,
  sourceId: 'phase5-source',
  status: 'verified',
  originalSource: { bookSourceName: '受控地址书源', bookSourceUrl: 'HTTP://EXAMPLE.COM:80/#fragment' },
  assessment: {
    sourceId: 'phase5-source', status: 'verified', primaryReason: 'VERIFIED_FULL_CHAIN', reasons: ['VERIFIED_FULL_CHAIN'], evidence: [],
    capabilities: { structurePassed: true, connectivityPassed: true, searchPassed: true, detailPassed: true, tocPassed: true, contentPassed: true },
    checkedAt: '2026-07-20T00:00:00.000Z',
  },
}]);
writeValidationSnapshot(path.join(reportsDir, 'validation-snapshot.json'), snapshot);
fs.writeFileSync(path.join(reportsDir, 'summary.json'), JSON.stringify({ input: { total: 1 }, output: { total: 1 }, removed: {}, validation: {} }), 'utf8');

const fullChain = (checkedUrl: string): UrlValidationEvidence => ({
  checkedUrl,
  connectivity: { status: 'passed' },
  search: { status: 'passed', summary: { resultCount: 1, extractedFields: ['items'] } },
  detail: { status: 'passed', summary: { extractedFields: ['name', 'tocUrl'] } },
  toc: { status: 'passed', summary: { tocCount: 1 } },
  content: { status: 'passed', summary: { contentLength: 100 } },
  redirects: [],
});

void startServer({ workspaceRoot: process.cwd(), urlRewriteValidator: async (_source, checkedUrl) => fullChain(checkedUrl) });
