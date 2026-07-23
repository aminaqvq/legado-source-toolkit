import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildValidationSnapshot } from '../src/core/validation-retention.js';
import { createExportProfile, reexportFromSnapshot } from '../src/core/snapshot-reexport.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('snapshot nested immutability', () => {
  it('keeps nested source rules unchanged while export compatibility fixes its isolated copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-snapshot-immutable-'));
    roots.push(root);
    const snapshot = buildValidationSnapshot([{
      originalIndex: 0,
      status: 'verified',
      originalSource: {
        bookSourceName: 'Nested',
        bookSourceUrl: 'https://nested.example.test',
        ruleSearch: { page: 123, enabled: true, nested: { value: 456 } },
        ruleBookInfo: { retry: 1 },
        ruleToc: { enabled: true },
        ruleContent: { page: 3 },
        header: { 'X-Source': 'safe' },
        loginUrl: 'https://login.example.test',
      } as never,
    }]);
    const before = structuredClone(snapshot.sources[0].originalSource);
    const profile = createExportProfile(snapshot, {
      profileName: 'immutable', resultName: 'immutable', outputScope: 'verified-only',
      dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false,
    });

    reexportFromSnapshot(snapshot, profile, { runDir: root, networkPolicy: 'forbid' });

    expect(snapshot.sources[0].originalSource).toEqual(before);
    expect(snapshot.sources[0].originalSource.ruleSearch?.page).toBe(123);
    expect(snapshot.sources[0].originalSource.ruleSearch?.nested).toEqual({ value: 456 });
  });
});
