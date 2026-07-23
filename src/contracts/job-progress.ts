export type JobStatus = 'pending' | 'running' | 'interrupted' | 'completed' | 'failed' | 'cancelled';

export type JobStage =
  | 'queued'
  | 'reading-input'
  | 'parsing'
  | 'analyzing'
  | 'validating'
  | 'transforming'
  | 'deduplicating'
  | 'saving-snapshot'
  | 'writing-report'
  | 'exporting'
  | 'committing-output'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface JobArtifacts {
  snapshotAvailable: boolean;
  reportAvailable: boolean;
  exportAvailable: boolean;
  outputCommitted: boolean;
}

export interface JobFailure {
  code: string;
  message: string;
  stage: JobStage;
  retryable: boolean;
}

export interface JobProgressSnapshot {
  jobId: string;
  jobType: 'process' | 'reexport' | 'url-rewrite' | string;
  revision: number;
  status: JobStatus;
  stage: JobStage;
  overallPercent: number;
  stagePercent: number | null;
  completedSources: number;
  totalSources: number | null;
  stageCompleted: number | null;
  stageTotal: number | null;
  message: string;
  artifacts: JobArtifacts;
  startedAt?: string;
  updatedAt: string;
  finishedAt?: string;
  failure?: JobFailure;
}

export interface ProgressInput {
  status: JobStatus;
  completedSources: number;
  totalSources: number | null;
  artifacts: Partial<JobArtifacts>;
  stage?: JobStage;
  /** URL validation completes without producing an export artifact. */
  completionRequiresArtifacts?: boolean;
}

const requiredArtifacts = (artifacts: Partial<JobArtifacts>): boolean =>
  artifacts.snapshotAvailable === true &&
  artifacts.reportAvailable === true &&
  artifacts.exportAvailable === true &&
  artifacts.outputCommitted === true;

export function computeOverallProgress(input: ProgressInput): number {
  if (input.status === 'completed') return input.completionRequiresArtifacts === false || requiredArtifacts(input.artifacts) ? 100 : 99;
  if (input.totalSources === null || input.totalSources === 0) return 0;
  const raw = Math.floor((Math.max(0, input.completedSources) / input.totalSources) * 100);
  return Math.min(99, Math.max(0, raw));
}

function assertCount(name: string, value: number | null | undefined, total?: number | null): void {
  if (value == null) return;
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  if (total !== undefined && total !== null && value > total) throw new Error(`${name} cannot exceed its total`);
}

export function createProgressSnapshot(input: Omit<JobProgressSnapshot, 'overallPercent' | 'stagePercent' | 'message' | 'updatedAt'> & Partial<Pick<JobProgressSnapshot, 'message' | 'updatedAt'>>): JobProgressSnapshot {
  assertCount('completedSources', input.completedSources, input.totalSources);
  assertCount('totalSources', input.totalSources);
  assertCount('stageCompleted', input.stageCompleted, input.stageTotal);
  assertCount('stageTotal', input.stageTotal);
  if ((input.status === 'completed') !== (input.stage === 'completed')) throw new Error('completed status and stage must transition together');
  const completionRequiresArtifacts = input.jobType !== 'url-rewrite' && input.jobType !== 'process-preview';
  if (input.status === 'completed' && completionRequiresArtifacts && !requiredArtifacts(input.artifacts)) throw new Error('completed job requires every mandatory artifact');
  if (input.status !== 'completed' && input.stage === 'completed') throw new Error('only a completed job may use the completed stage');

  const stagePercent = input.stageCompleted === null || input.stageTotal === null
    ? null
    : input.stageTotal === 0 ? 0 : Math.floor((input.stageCompleted / input.stageTotal) * 100);
  const overallPercent = computeOverallProgress({ ...input, completionRequiresArtifacts });
  return {
    ...input,
    artifacts: {
      snapshotAvailable: input.artifacts.snapshotAvailable === true,
      reportAvailable: input.artifacts.reportAvailable === true,
      exportAvailable: input.artifacts.exportAvailable === true,
      outputCommitted: input.artifacts.outputCommitted === true,
    },
    overallPercent,
    stagePercent,
    message: input.message ?? '',
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };
}

/** True only for a response newer than the last server snapshot applied by the UI. */
export function shouldAcceptProgressSnapshot(currentRevision: number, incomingRevision: number): boolean {
  return incomingRevision > currentRevision;
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return status === 'interrupted' || status === 'completed' || status === 'failed' || status === 'cancelled';
}
