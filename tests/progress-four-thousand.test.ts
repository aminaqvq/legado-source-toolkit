import { describe, expect, it } from 'vitest';
import { JobStore } from '../src/server/services/job-store.js';

describe('Phase 7 4,000-source offline progress regression', () => {
  it('never publishes 100 before the final output commit and counts each source once', () => {
    const store = new JobStore();
    store.create('four-thousand');
    store.start('four-thousand');
    store.setSourceTotal('four-thousand', 4000);
    const observed: number[] = [];
    for (let index = 0; index < 4000; index++) {
      store.completeSource('four-thousand', `source-${index}`);
      if (index === 3997 || index === 3998 || index === 3999) observed.push(store.getProgressSnapshot('four-thousand')!.overallPercent);
    }
    store.transitionStage('four-thousand', 'saving-snapshot');
    observed.push(store.getProgressSnapshot('four-thousand')!.overallPercent);
    store.setArtifacts('four-thousand', { snapshotAvailable: true });
    store.transitionStage('four-thousand', 'writing-report');
    observed.push(store.getProgressSnapshot('four-thousand')!.overallPercent);
    store.setArtifacts('four-thousand', { reportAvailable: true, exportAvailable: true });
    store.transitionStage('four-thousand', 'committing-output');
    observed.push(store.getProgressSnapshot('four-thousand')!.overallPercent);
    store.setArtifacts('four-thousand', { outputCommitted: true });
    store.complete('four-thousand', {});

    expect(observed).toEqual([99, 99, 99, 99, 99, 99]);
    expect(store.getProgressSnapshot('four-thousand')).toMatchObject({ overallPercent: 100, completedSources: 4000, totalSources: 4000, revision: expect.any(Number) });
  });
});
