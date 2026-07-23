import { randomUUID } from 'node:crypto';
import fs from 'fs-extra';
import path from 'node:path';
import {
  computeOverallProgress,
  createProgressSnapshot,
  isTerminalJobStatus,
  type JobArtifacts,
  type JobFailure,
  type JobProgressSnapshot,
  type JobStage,
  type JobStatus,
} from '../../contracts/job-progress.js';

export interface Job {
  id: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  updatedAt: string;
  revision: number;
  progress?: string;
  logs: string[];
  phase: string;
  stage: JobStage;
  completedPhases: string[];
  resultDir: string;
  displayResultDir: string;
  inputPath: string;
  totalProgress: number;
  phaseProgress: number;
  completedSources: number;
  totalSources: number | null;
  stageCompleted: number | null;
  stageTotal: number | null;
  completedSourceIds: Set<string>;
  connDone: number;
  connTotal: number;
  searchDone: number;
  searchTotal: number;
  batchDone: number;
  batchTotal: number;
  result?: unknown;
  error?: string;
  errorCode?: string;
  errorDetails?: Record<string, unknown>;
  snapshotAvailable: boolean;
  reportAvailable: boolean;
  exportAvailable: boolean;
  outputCommitted: boolean;
  failureStage?: 'validation' | 'export';
  failure?: JobFailure;
  completionRequiresArtifacts: boolean;
  interruptedAt?: string;
  interruptionReason?: 'SERVER_RESTART';
  retryable?: boolean;
}

const JOB_JOURNAL_SCHEMA_VERSION = 2;

const phaseStages: Record<string, JobStage> = {
  '启动中': 'queued',
  '读取输入文件': 'reading-input',
  '名称清洗': 'transforming',
  'URL 规范化': 'transforming',
  '分类': 'analyzing',
  '结构校验': 'validating',
  '在线验证': 'validating',
  '评分': 'analyzing',
  '评估与身份分析': 'analyzing',
  '去重': 'deduplicating',
  '批量深度校验': 'validating',
  '最终决议': 'analyzing',
  '输出写入': 'saving-snapshot',
  '保存校验快照': 'saving-snapshot',
  '首次离线导出': 'exporting',
  '生成报告': 'writing-report',
  '提交输出结果': 'committing-output',
  'Legado 兼容性检查': 'writing-report',
  '完成': 'completed',
};

const phaseBase: Record<string, number> = {
  '启动中': 0,
  '读取输入文件': 3,
  '名称清洗': 10,
  'URL 规范化': 17,
  '分类': 24,
  '结构校验': 31,
  '在线验证': 38,
  '评分': 76,
  '去重': 82,
  '批量深度校验': 86,
  'Legado 兼容性检查': 93,
  '输出写入': 96,
  '保存校验快照': 96,
  '首次离线导出': 97,
  '生成报告': 98,
  '提交输出结果': 99,
};

export class JobStore {
  private jobs = new Map<string, Job>();
  private readonly journalPath?: string;
  private maxConcurrent = 1;
  private maxTotal = 20;
  private ttlMs = 60 * 60 * 1000;

  constructor(workspaceRoot?: string) {
    if (!workspaceRoot) return;
    this.journalPath = path.join(path.resolve(workspaceRoot), '.lstk-state', 'jobs.json');
    this.restore();
  }

  create(id: string): Job | null {
    if (this.jobs.size >= this.maxTotal) this.evictOldest();
    const active = [...this.jobs.values()].filter(job => job.status === 'running').length;
    if (active >= this.maxConcurrent) return null;
    const now = new Date().toISOString();
    const job: Job = {
      id, status: 'pending', createdAt: now, updatedAt: now, revision: 1,
      logs: [], phase: '', stage: 'queued', completedPhases: [], resultDir: '', displayResultDir: '', inputPath: '',
      totalProgress: 0, phaseProgress: 0, completedSources: 0, totalSources: null, stageCompleted: null, stageTotal: null, completedSourceIds: new Set(),
      connDone: 0, connTotal: 0, searchDone: 0, searchTotal: 0, batchDone: 0, batchTotal: 0,
      snapshotAvailable: false, reportAvailable: false, exportAvailable: false, outputCommitted: false, completionRequiresArtifacts: true,
    };
    this.jobs.set(id, job);
    this.expireOld();
    this.persist();
    return job;
  }

  get(id: string): Job | undefined { return this.jobs.get(id); }
  isCancelled(id: string): boolean { return this.jobs.get(id)?.status === 'cancelled'; }

  getProgressSnapshot(id: string): JobProgressSnapshot | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    return createProgressSnapshot({
      jobId: job.id, jobType: job.completionRequiresArtifacts ? 'process' : 'process-preview', revision: job.revision, status: job.status, stage: job.stage,
      completedSources: job.completedSources, totalSources: job.totalSources,
      stageCompleted: job.stageCompleted, stageTotal: job.stageTotal,
      message: job.progress ?? job.phase, artifacts: this.artifacts(job), startedAt: job.startedAt,
      updatedAt: job.updatedAt, finishedAt: job.completedAt, failure: job.failure,
    });
  }

  start(id: string): void {
    const job = this.mutable(id);
    if (!job || job.status !== 'pending') return;
    job.status = 'running'; job.startedAt = new Date().toISOString(); job.phase = '启动中'; job.stage = 'queued'; job.logs.push('启动处理任务');
    this.touch(job);
  }

  addLog(id: string, message: string): void {
    const job = this.mutable(id);
    if (!job) return;
    job.logs.push(message);
    if (job.logs.length > 200) job.logs = job.logs.slice(-200);
    job.progress = message;
    this.touch(job);
  }

  setPhase(id: string, phase: string): void {
    const job = this.mutable(id);
    if (!job) return;
    if (job.phase && job.phase !== phase && !job.completedPhases.includes(job.phase)) job.completedPhases.push(job.phase);
    job.phase = phase;
    job.stage = phaseStages[phase] ?? 'analyzing';
    job.progress = phase;
    job.logs.push(`▶ ${phase}`);
    const base = phaseBase[phase];
    if (base !== undefined) job.totalProgress = Math.max(job.totalProgress, base);
    this.touch(job);
  }

  transitionStage(id: string, stage: JobStage, message = stage): void {
    const job = this.mutable(id);
    if (!job) return;
    job.stage = stage;
    job.phase = message;
    job.progress = message;
    job.logs.push(`▶ ${message}`);
    this.touch(job);
  }

  setCompletionRequiresArtifacts(id: string, required: boolean): void {
    const job = this.mutable(id);
    if (!job) return;
    job.completionRequiresArtifacts = required;
    this.touch(job);
  }

  setSourceTotal(id: string, total: number): void {
    const job = this.mutable(id);
    if (!job || !Number.isInteger(total) || total < 0) return;
    job.totalSources = total;
    this.touch(job);
  }

  completeSource(id: string, sourceId: string): void {
    const job = this.mutable(id);
    if (!job || !sourceId || job.completedSourceIds.has(sourceId)) return;
    if (job.totalSources !== null && job.completedSources >= job.totalSources) return;
    job.completedSourceIds.add(sourceId);
    job.completedSources += 1;
    this.touch(job);
  }

  updateProgress(id: string, label: 'connectivity' | 'search' | 'batch', done: number, total: number): void {
    const job = this.mutable(id);
    if (!job) return;
    const safeTotal = Number.isInteger(total) && total >= 0 ? total : 0;
    const safeDone = Number.isInteger(done) && done >= 0 ? Math.min(done, safeTotal) : 0;
    const percent = safeTotal > 0 ? Math.floor((safeDone / safeTotal) * 100) : 0;
    if (label === 'connectivity') { job.connDone = safeDone; job.connTotal = safeTotal; }
    else if (label === 'search') { job.searchDone = safeDone; job.searchTotal = safeTotal; }
    else { job.batchDone = safeDone; job.batchTotal = safeTotal; }
    job.stageCompleted = safeDone; job.stageTotal = safeTotal; job.phaseProgress = percent;
    const ranges: Record<string, [number, number]> = { connectivity: [38, 55], search: [55, 74], batch: [86, 92] };
    const [lo, hi] = ranges[label];
    job.totalProgress = Math.max(job.totalProgress, lo + Math.floor((percent / 100) * (hi - lo)));
    this.touch(job);
  }

  setArtifacts(id: string, artifacts: Partial<JobArtifacts>): void {
    const job = this.mutable(id);
    if (!job) return;
    Object.assign(job, artifacts);
    this.touch(job);
  }

  setResultDir(id: string, absDir: string): void { const job = this.mutable(id); if (job) { job.resultDir = absDir; this.touch(job); } }
  setDisplayResultDir(id: string, relDir: string): void { const job = this.mutable(id); if (job) { job.displayResultDir = relDir; this.touch(job); } }
  setInputPath(id: string, inputPath: string): void { const job = this.mutable(id); if (job) { job.inputPath = inputPath; this.touch(job); } }
  setStructuredError(id: string, code: string, details?: Record<string, unknown>): void { const job = this.mutable(id); if (job) { job.errorCode = code; job.errorDetails = details; this.touch(job); } }
  progress(id: string, message: string): void { this.addLog(id, message); }

  complete(id: string, result: unknown): void {
    const job = this.mutable(id);
    if (!job) return;
    if (job.totalSources !== null && job.completedSources !== job.totalSources) {
      this.fail(id, { code: 'INCOMPLETE_SOURCES', message: '书源尚未全部完成处理', stage: job.stage, retryable: true });
      return;
    }
    if (job.completionRequiresArtifacts && (!job.snapshotAvailable || !job.reportAvailable || !job.exportAvailable || !job.outputCommitted)) {
      this.fail(id, { code: 'INCOMPLETE_ARTIFACTS', message: '处理产物尚未全部提交', stage: job.stage, retryable: true });
      return;
    }
    if (job.phase && !job.completedPhases.includes(job.phase)) job.completedPhases.push(job.phase);
    job.status = 'completed'; job.completedAt = new Date().toISOString(); job.result = result;
    job.totalProgress = 100; job.phaseProgress = 100; job.stage = 'completed'; job.phase = '完成'; job.stageCompleted = job.totalSources; job.stageTotal = job.totalSources;
    job.logs.push('✅ 处理完成');
    this.touch(job);
  }

  fail(id: string, failure: JobFailure | string): void {
    const job = this.mutable(id);
    if (!job) return;
    const normalized = typeof failure === 'string'
      ? { code: 'PROCESS_FAILED', message: failure, stage: job.stage, retryable: false }
      : failure;
    job.status = 'failed'; job.completedAt = new Date().toISOString(); job.stage = normalized.stage; job.phase = normalized.stage; job.error = normalized.message; job.errorCode = normalized.code; job.failure = normalized;
    job.logs.push(`❌ 失败: ${normalized.message}`);
    this.touch(job);
  }

  markValidatedExportFailed(id: string, error: string): void {
    this.setArtifacts(id, { snapshotAvailable: true });
    this.fail(id, { code: 'EXPORT_FAILED', message: error, stage: 'exporting', retryable: true });
    const job = this.jobs.get(id);
    if (job) { job.failureStage = 'export'; job.logs.push('⚠️ 校验已完成，但首次导出失败；可使用已有校验结果重新生成。'); this.touch(job); }
  }

  cancel(id: string, code = 'CANCELLED_BY_USER'): boolean {
    const job = this.mutable(id);
    if (!job) return false;
    job.status = 'cancelled'; job.completedAt = new Date().toISOString(); job.stage = 'cancelled'; job.phase = '已取消'; job.error = '任务已取消'; job.errorCode = code;
    job.failure = { code, message: '任务已取消', stage: 'cancelled', retryable: true };
    job.logs.push('⚪ 任务已取消');
    this.touch(job);
    return true;
  }

  private artifacts(job: Job): JobArtifacts {
    return { snapshotAvailable: job.snapshotAvailable, reportAvailable: job.reportAvailable, exportAvailable: job.exportAvailable, outputCommitted: job.outputCommitted };
  }

  private mutable(id: string): Job | undefined {
    const job = this.jobs.get(id);
    return job && !isTerminalJobStatus(job.status) ? job : undefined;
  }

  private touch(job: Job): void {
    job.revision += 1;
    job.updatedAt = new Date().toISOString();
    // Legacy `totalProgress` remains phase-weighted for old clients; the canonical
    // `progressSnapshot.overallPercent` is calculated from terminal source counts.
    if (isTerminalJobStatus(job.status)) job.totalProgress = computeOverallProgress({ status: job.status, completedSources: job.completedSources, totalSources: job.totalSources, artifacts: this.artifacts(job), stage: job.stage, completionRequiresArtifacts: job.completionRequiresArtifacts });
    this.persist();
  }

  private restore(): void {
    if (!this.journalPath) return;
    try {
      const raw = fs.readJsonSync(this.journalPath) as { schemaVersion?: number; jobs?: Array<Omit<Job, 'completedSourceIds'> & { completedSourceIds?: string[] }> };
      if ((raw.schemaVersion !== 1 && raw.schemaVersion !== JOB_JOURNAL_SCHEMA_VERSION) || !Array.isArray(raw.jobs)) return;
      for (const saved of raw.jobs) {
        if (!saved?.id || !saved.status) continue;
        const job: Job = { ...saved, completedSourceIds: new Set(saved.completedSourceIds ?? []) };
        if (job.status === 'pending' || job.status === 'running') {
          const now = new Date().toISOString();
          job.status = 'interrupted';
          job.stage = 'failed';
          job.phase = '服务重启中断';
          job.interruptedAt = now;
          job.interruptionReason = 'SERVER_RESTART';
          job.retryable = true;
          job.failure = { code: 'SERVER_RESTART', message: '服务重启导致任务中断，可重新执行。', stage: 'failed', retryable: true };
          job.logs = [...job.logs.slice(-199), '⚠️ 服务重启：运行中的任务已标记为中断'];
          job.updatedAt = now;
          job.revision += 1;
        }
        this.jobs.set(job.id, job);
      }
      this.persist();
    } catch {
      // Corrupt journals do not create guessed jobs; the backup remains available for diagnosis.
    }
  }

  private persist(): void {
    if (!this.journalPath) return;
    const journalDir = path.dirname(this.journalPath);
    const tempPath = `${this.journalPath}.${process.pid}.${randomUUID()}.tmp`;
    const backupPath = `${this.journalPath}.bak`;
    try {
      fs.ensureDirSync(journalDir);
      const jobs = [...this.jobs.values()].map(job => sanitizePersistedValue({ ...job, completedSourceIds: [...job.completedSourceIds] }));
      fs.writeFileSync(tempPath, JSON.stringify({ schemaVersion: JOB_JOURNAL_SCHEMA_VERSION, jobs }), 'utf8');
      const handle = fs.openSync(tempPath, 'r+');
      try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
      if (fs.existsSync(this.journalPath)) fs.copyFileSync(this.journalPath, backupPath);
      fs.renameSync(tempPath, this.journalPath);
    } finally {
      if (fs.existsSync(tempPath)) fs.removeSync(tempPath);
    }
  }

  private expireOld(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs) if (isTerminalJobStatus(job.status) && job.completedAt && now - new Date(job.completedAt).getTime() > this.ttlMs) this.jobs.delete(id);
  }

  private evictOldest(): void {
    const candidates = [...this.jobs.values()].filter(job => isTerminalJobStatus(job.status));
    const oldest = candidates.sort((a, b) => new Date(a.completedAt ?? a.createdAt).getTime() - new Date(b.completedAt ?? b.createdAt).getTime())[0];
    if (oldest) this.jobs.delete(oldest.id);
  }
}

function sanitizePersistedValue(value: unknown): unknown {
  if (typeof value === 'string') return value
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:cookie|authorization|x-api-key|token|password)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED]');
  if (Array.isArray(value)) return value.map(sanitizePersistedValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [
    key,
    /cookie|authorization|token|password/i.test(key) ? '[REDACTED]' : sanitizePersistedValue(child),
  ]));
}

export const jobStore = new JobStore();
