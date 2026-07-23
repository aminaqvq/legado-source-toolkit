import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JobStore } from '../src/server/services/job-store.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('JobStore restart recovery', () => {
  it('preserves the original jobId and records running work as interrupted after restart', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-job-recovery-'));
    roots.push(root);
    const first = new JobStore(root);
    first.create('original-job-id');
    first.start('original-job-id');
    first.setInputPath('original-job-id', 'uploads/input.json');

    const restarted = new JobStore(root);
    const recovered = restarted.get('original-job-id');

    expect(recovered).toMatchObject({
      id: 'original-job-id',
      status: 'interrupted',
      interruptionReason: 'SERVER_RESTART',
      retryable: true,
      inputPath: 'uploads/input.json',
    });
    expect(recovered?.completedAt).toBeUndefined();
    expect(recovered?.interruptedAt).toEqual(expect.any(String));
  });

  it('preserves a queued job created immediately before a simulated restart', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lst-job-queued-recovery-'));
    roots.push(root);
    const first = new JobStore(root);
    first.create('queued-job-id');

    const restarted = new JobStore(root);

    expect(restarted.get('queued-job-id')).toMatchObject({ id: 'queued-job-id', status: 'interrupted', interruptionReason: 'SERVER_RESTART', retryable: true });
  });
});
