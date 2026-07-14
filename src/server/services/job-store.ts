interface Job {
  id: string;
  status: 'pending' | 'running' | 'success' | 'failed';
  createdAt: string;
  completedAt?: string;
  progress?: string;
  logs: string[];
  phase: string;
  completedPhases: string[];
  resultDir: string;
  displayResultDir: string;
  inputPath: string;
  totalProgress: number;
  phaseProgress: number;
  connDone: number;
  connTotal: number;
  searchDone: number;
  searchTotal: number;
  batchDone: number;
  batchTotal: number;
  result?: unknown;
  error?: string;
  /** Structured error code (e.g. 'REMOTE_SOURCE_TOO_LARGE') */
  errorCode?: string;
  /** Structured error metadata */
  errorDetails?: Record<string, unknown>;
}

class JobStore {
  private jobs = new Map<string, Job>();
  private maxConcurrent = 1;
  private maxTotal = 20;
  private ttlMs = 60 * 60 * 1000;

  create(id: string): Job | null {
    if (this.jobs.size >= this.maxTotal) this.evictOldest();
    const running = [...this.jobs.values()].filter(j => j.status === 'running').length;
    if (running >= this.maxConcurrent) return null;

    const job: Job = {
      id, status: 'pending', createdAt: new Date().toISOString(),
      logs: [], phase: '', completedPhases: [], resultDir: '', displayResultDir: '', inputPath: '',
      totalProgress: 0, phaseProgress: 0,
      connDone: 0, connTotal: 0, searchDone: 0, searchTotal: 0, batchDone: 0, batchTotal: 0,
    };
    this.jobs.set(id, job);
    this.expireOld();
    return job;
  }

  get(id: string): Job | undefined { return this.jobs.get(id); }

  start(id: string): void {
    const job = this.jobs.get(id);
    if (job) { job.status = 'running'; job.phase = '启动中'; job.logs.push('启动处理任务'); }
  }

  addLog(id: string, message: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.logs.push(message);
    if (job.logs.length > 200) job.logs = job.logs.slice(-200);
    job.progress = message;
  }

  // Phase → base weight map for smooth total-progress across ALL pipeline stages.
  // Each phase starts at a specific "base" % and online sub-phases refine within their range.
  private static PHASE_BASE: Record<string, number> = {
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
  };

  setPhase(id: string, phase: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    // Mark previous phase as completed
    if (job.phase && job.phase !== phase && !job.completedPhases.includes(job.phase)) {
      job.completedPhases.push(job.phase);
    }
    job.phase = phase; job.progress = phase; job.logs.push(`▶ ${phase}`);
    // Advance totalProgress to this phase's base weight (covers ALL stages)
    const base = JobStore.PHASE_BASE[phase];
    if (base !== undefined) {
      job.totalProgress = Math.max(job.totalProgress, base);
    }
  }

  updateProgress(id: string, label: 'connectivity' | 'search' | 'batch', done: number, total: number): void {
    const job = this.jobs.get(id);
    if (!job) return;
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;
    if (label === 'connectivity') { job.connDone = done; job.connTotal = total; }
    else if (label === 'search') { job.searchDone = done; job.searchTotal = total; }
    else if (label === 'batch') { job.batchDone = done; job.batchTotal = total; }
    job.phaseProgress = percent;

    // Refine totalProgress within the current phase's sub-range
    // '在线验证': connectivity→[38,55]  search→[55,74]
    // '批量深度校验': batch→[86,92]
    const subRanges: Record<string, [number, number]> = {
      connectivity: [38, 55],
      search: [55, 74],
      batch: [86, 92],
    };
    const [lo, hi] = subRanges[label] ?? [0, 99];
    const refined = lo + Math.round((percent / 100) * (hi - lo));
    // Use max() so totalProgress never regresses (e.g. setPhase may have advanced past sub-range)
    job.totalProgress = Math.max(job.totalProgress, refined);
  }

  setResultDir(id: string, absDir: string): void {
    const job = this.jobs.get(id);
    if (job) job.resultDir = absDir;
  }

  setDisplayResultDir(id: string, relDir: string): void {
    const job = this.jobs.get(id);
    if (job) job.displayResultDir = relDir;
  }

  setInputPath(id: string, inputPath: string): void {
    const job = this.jobs.get(id);
    if (job) job.inputPath = inputPath;
  }

  /** Record a structured error (code + optional details) alongside the error message. */
  setStructuredError(id: string, code: string, details?: Record<string, unknown>): void {
    const job = this.jobs.get(id);
    if (job) {
      job.errorCode = code;
      job.errorDetails = details;
    }
  }

  progress(id: string, message: string): void { this.addLog(id, message); }

  complete(id: string, result: unknown): void {
    const job = this.jobs.get(id);
    if (job) {
      // Mark current phase as completed before finishing
      if (job.phase && !job.completedPhases.includes(job.phase)) {
        job.completedPhases.push(job.phase);
      }
      job.status = 'success';
      job.completedAt = new Date().toISOString();
      job.result = result;
      job.totalProgress = 100;
      job.phaseProgress = 100;
      job.phase = '完成';
      job.logs.push('✅ 处理完成');
    }
  }

  fail(id: string, error: string): void {
    const job = this.jobs.get(id);
    if (job) {
      job.status = 'failed'; job.completedAt = new Date().toISOString();
      job.error = error; job.logs.push(`❌ 失败: ${error}`);
    }
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (job && (job.status === 'pending' || job.status === 'running')) {
      job.status = 'failed'; job.completedAt = new Date().toISOString(); job.error = 'Cancelled by user';
      return true;
    }
    return false;
  }

  private expireOld(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if ((job.status === 'success' || job.status === 'failed') && job.completedAt) {
        if (now - new Date(job.completedAt).getTime() > this.ttlMs) this.jobs.delete(id);
      }
    }
  }

  private evictOldest(): void {
    let oldest: { id: string; ts: number } | null = null;
    for (const [id, job] of this.jobs) {
      if (job.status === 'success' || job.status === 'failed') {
        const ts = job.completedAt ? new Date(job.completedAt).getTime() : 0;
        if (!oldest || ts < oldest.ts) oldest = { id, ts };
      }
    }
    if (oldest) this.jobs.delete(oldest.id);
  }
}

export const jobStore = new JobStore();
