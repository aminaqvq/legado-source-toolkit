import { describe, expect, it } from 'vitest';
import { computeOverallProgress, createProgressSnapshot, shouldAcceptProgressSnapshot } from '../src/contracts/job-progress.js';

describe('Phase 7 progress contract (RED)', () => {
  it('caps 3998 / 4000 while running at 99%', () => {
    expect(computeOverallProgress({ status: 'running', completedSources: 3998, totalSources: 4000, artifacts: {} })).toBe(99);
  });

  it('caps 3999 / 4000 and 4000 / 4000 while not completed at 99%', () => {
    expect(computeOverallProgress({ status: 'running', completedSources: 3999, totalSources: 4000, artifacts: {} })).toBe(99);
    expect(computeOverallProgress({ status: 'running', completedSources: 4000, totalSources: 4000, artifacts: {} })).toBe(99);
  });

  it('keeps the overall percent at 99 while report writing or committing output', () => {
    expect(computeOverallProgress({ status: 'running', completedSources: 4000, totalSources: 4000, artifacts: {}, stage: 'writing-report' })).toBe(99);
    expect(computeOverallProgress({ status: 'running', completedSources: 4000, totalSources: 4000, artifacts: {}, stage: 'committing-output' })).toBe(99);
  });

  it('only returns 100 for a completed job with every mandatory artifact', () => {
    expect(computeOverallProgress({ status: 'completed', completedSources: 4000, totalSources: 4000, artifacts: { snapshotAvailable: true, reportAvailable: true, exportAvailable: true, outputCommitted: true } })).toBe(100);
    expect(() => createProgressSnapshot({ jobId: 'job', jobType: 'process', revision: 1, status: 'completed', stage: 'completed', completedSources: 1, totalSources: 1, artifacts: { snapshotAvailable: true, reportAvailable: true, exportAvailable: false, outputCommitted: false } })).toThrow(/artifact/i);
  });

  it('never reports 100 for failed, cancelled, or indeterminate empty work', () => {
    expect(computeOverallProgress({ status: 'failed', completedSources: 4000, totalSources: 4000, artifacts: {} })).toBe(99);
    expect(computeOverallProgress({ status: 'cancelled', completedSources: 127, totalSources: 4000, artifacts: {} })).toBeLessThanOrEqual(99);
    expect(computeOverallProgress({ status: 'running', completedSources: 0, totalSources: 0, artifacts: {} })).toBe(0);
  });

  it('separates a completed stage from a completed job', () => {
    const snapshot = createProgressSnapshot({ jobId: 'job', jobType: 'process', revision: 1, status: 'running', stage: 'validating', completedSources: 4000, totalSources: 4000, stageCompleted: 4000, stageTotal: 4000, artifacts: {} });
    expect(snapshot.stagePercent).toBe(100);
    expect(snapshot.overallPercent).toBe(99);
  });

  it('rejects invalid counts and stale polling responses', () => {
    expect(() => createProgressSnapshot({ jobId: 'job', jobType: 'process', revision: 1, status: 'running', stage: 'validating', completedSources: 2, totalSources: 1, artifacts: {} })).toThrow(/completedSources/i);
    expect(() => createProgressSnapshot({ jobId: 'job', jobType: 'process', revision: 1, status: 'running', stage: 'validating', completedSources: -1, totalSources: 1, artifacts: {} })).toThrow(/completedSources/i);
    expect(shouldAcceptProgressSnapshot(13, 12)).toBe(false);
    expect(shouldAcceptProgressSnapshot(12, 13)).toBe(true);
  });
});
