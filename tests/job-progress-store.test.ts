import { describe, expect, it } from 'vitest';
import { JobStore } from '../src/server/services/job-store.js';

describe('Phase 7 job progress store (RED)', () => {
  it('counts each source exactly once and never above total', () => {
    const store = new JobStore();
    store.create('job');
    store.start('job');
    store.setSourceTotal('job', 4);
    store.completeSource('job', 'verified');
    store.completeSource('job', 'unknown');
    store.completeSource('job', 'hard-invalid');
    store.completeSource('job', 'unknown');
    store.completeSource('job', 'cancelled');
    expect(store.get('job')?.completedSources).toBe(4);
  });

  it('stops source counting and terminal updates after cancellation', () => {
    const store = new JobStore();
    store.create('job');
    store.start('job');
    store.setSourceTotal('job', 4000);
    store.completeSource('job', 'a');
    store.cancel('job', 'user_cancelled');
    store.completeSource('job', 'b');
    store.complete('job', {});
    expect(store.get('job')).toMatchObject({ status: 'cancelled', completedSources: 1 });
    expect(store.getProgressSnapshot('job')?.overallPercent).toBeLessThanOrEqual(99);
  });

  it('keeps snapshot availability after export commit failure without declaring completion', () => {
    const store = new JobStore();
    store.create('job');
    store.start('job');
    store.setSourceTotal('job', 1);
    store.completeSource('job', 'a');
    store.transitionStage('job', 'saving-snapshot');
    store.setArtifacts('job', { snapshotAvailable: true });
    store.transitionStage('job', 'writing-report');
    store.setArtifacts('job', { reportAvailable: true });
    store.fail('job', { code: 'OUTPUT_COMMIT_FAILED', message: 'commit failed', stage: 'committing-output', retryable: true });
    expect(store.get('job')).toMatchObject({ status: 'failed', stage: 'committing-output', snapshotAvailable: true, reportAvailable: true, exportAvailable: false, outputCommitted: false });
    expect(store.getProgressSnapshot('job')?.overallPercent).toBeLessThanOrEqual(99);
  });

  it('requires every declared source to enter a terminal count before completion', () => {
    const store = new JobStore();
    store.create('job');
    store.start('job');
    store.setSourceTotal('job', 2);
    store.completeSource('job', 'same-fingerprint:0');
    store.setArtifacts('job', { snapshotAvailable: true, reportAvailable: true, exportAvailable: true, outputCommitted: true });
    store.complete('job', {});
    expect(store.get('job')).toMatchObject({ status: 'failed', completedSources: 1, totalSources: 2, errorCode: 'INCOMPLETE_SOURCES' });
  });

  it('increments revision monotonically for updates', () => {
    const store = new JobStore();
    store.create('job');
    const initial = store.get('job')!.revision;
    store.start('job');
    const started = store.get('job')!.revision;
    store.transitionStage('job', 'reading-input');
    expect(started).toBeGreaterThan(initial);
    expect(store.get('job')!.revision).toBeGreaterThan(started);
  });
});
