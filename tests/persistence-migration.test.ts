import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JobStore } from '../src/server/services/job-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('JobStore journal migration', () => {
  it('migrates schema version 1 journal data to the current schema without changing job IDs', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-migrate-jobs-'));
    roots.push(root);
    const stateDir = path.join(root, '.lstk-state');
    await mkdir(stateDir, { recursive: true });
    await writeFile(path.join(stateDir, 'jobs.json'), JSON.stringify({
      schemaVersion: 1,
      jobs: [{
        id: 'legacy-job', status: 'completed', createdAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:01:00.000Z', updatedAt: '2026-01-01T00:01:00.000Z', revision: 2,
        logs: [], phase: '完成', stage: 'completed', completedPhases: [], resultDir: 'output', displayResultDir: 'output', inputPath: 'uploads/input.json',
        totalProgress: 100, phaseProgress: 100, completedSources: 1, totalSources: 1, stageCompleted: 1, stageTotal: 1, completedSourceIds: ['source-1'],
        connDone: 0, connTotal: 0, searchDone: 0, searchTotal: 0, batchDone: 0, batchTotal: 0,
        snapshotAvailable: true, reportAvailable: true, exportAvailable: true, outputCommitted: true, completionRequiresArtifacts: true,
      }],
    }), 'utf8');

    const store = new JobStore(root);
    const migrated = JSON.parse(await readFile(path.join(stateDir, 'jobs.json'), 'utf8'));

    expect(store.get('legacy-job')).toMatchObject({ id: 'legacy-job', status: 'completed' });
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.jobs[0].id).toBe('legacy-job');
  });
});
