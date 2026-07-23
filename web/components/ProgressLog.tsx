import { useEffect, useRef } from 'react';

const PHASES = [
  { id: 'read', label: '读取输入' },
  { id: 'names', label: '名称清洗' },
  { id: 'urls', label: 'URL 规范化' },
  { id: 'classify', label: '分类' },
  { id: 'structure', label: '结构校验' },
  { id: 'online', label: '在线验证' },
  { id: 'score', label: '评分' },
  { id: 'dedupe', label: '去重' },
  { id: 'snapshot', label: '保存校验快照' },
  { id: 'export', label: '首次离线导出' },
  { id: 'report', label: '生成报告' },
  { id: 'commit', label: '提交输出结果' },
  { id: 'output', label: '输出写入' },
  { id: 'consistency', label: '一致性验收' },
];

/**
 * Maps backend Chinese phase names to frontend phase IDs.
 * Backend sends names like '读取输入文件' but frontend uses 'read'.
 */
const PHASE_NAME_MAP: Record<string, string> = {
  '读取输入文件': 'read',
  '名称清洗': 'names',
  'URL 规范化': 'urls',
  '分类': 'classify',
  '结构校验': 'structure',
  '在线验证': 'online',
  '评分': 'score',
  '去重': 'dedupe',
  '保存校验快照': 'snapshot',
  '首次离线导出': 'export',
  '生成报告': 'report',
  '提交输出结果': 'commit',
  '输出写入': 'output',
  '一致性验收': 'consistency',
};

/** Normalize a backend phase name to a frontend phase ID. */
function toPhaseId(name: string | undefined): string | undefined {
  if (!name) return undefined;
  return PHASE_NAME_MAP[name] ?? name;
}

interface ProgressBlock {
  done: number;
  total: number;
  percent: number;
}

interface Props {
  logs: string[];
  status: string;
  currentPhase?: string;
  completedPhases?: string[];
  totalProgress?: number;
  completedSources?: number;
  totalSources?: number | null;
  connProgress?: ProgressBlock | null;
  searchProgress?: ProgressBlock | null;
}

export default function ProgressLog({ logs, status, currentPhase, completedPhases, totalProgress, completedSources, totalSources, connProgress, searchProgress }: Props) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [logs]);

  // Normalize backend phase names to frontend IDs
  const normCurrent = toPhaseId(currentPhase);
  const normCompleted = (completedPhases ?? [])
    .map(id => toPhaseId(id) ?? id)
    .filter(Boolean);

  return (
    <div className="progress-log">
      {/* ── Overall status bar ── */}
      <div className="log-status" role="status" aria-live="polite">
        <span className={`log-dot ${status}`}></span>
        {status === 'running' ? '处理中...' : status === 'completed' ? '✅ 处理完成' : status === 'failed' ? '❌ 处理失败' : status === 'cancelled' ? '⚪ 任务已取消' : status}
        {typeof totalSources === 'number' && <span style={{ marginLeft: 12, fontSize: '0.85rem' }}>已处理 {completedSources ?? 0} / {totalSources}</span>}
        {typeof totalProgress === 'number' && <span style={{ marginLeft: 12, fontSize: '0.85rem' }}>总体 {totalProgress}%</span>}
      </div>

      {/* ── Segmented progress bar ── */}
      {typeof totalProgress === 'number' && totalProgress > 0 && (
        <div className="segmented-bar" style={{ marginTop: 8 }} role="progressbar" aria-label="总体处理进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={totalProgress} aria-valuetext={`总体进度 ${totalProgress}%`}>
          {PHASES.map((p) => {
            const segWidth = 100 / PHASES.length;
            let segClass = 'seg-pending';
            if (normCompleted.includes(p.id)) segClass = 'seg-done';
            else if (p.id === normCurrent) segClass = 'seg-active';
            return (
              <div
                key={p.id}
                className={`segmented-bar-segment ${segClass}`}
                style={{ width: `${segWidth}%` }}
                title={`${p.label}${normCompleted.includes(p.id) ? ' ✅' : p.id === normCurrent ? ' ▶ 进行中' : ''}`}
              />
            );
          })}
        </div>
      )}

      {/* ── Connectivity / Search progress ── */}
      {connProgress && connProgress.total > 0 && (
        <div style={{ marginTop: 8, fontSize: '0.85rem' }}>
          <span>🔗 连通性检查：{connProgress.done} / {connProgress.total}，{connProgress.percent}%</span>
          <progress value={connProgress.percent} max={100} style={{ display: 'block', width: '100%', height: 10, marginTop: 2, borderRadius: 4, accentColor: '#3b82f6' }} />
        </div>
      )}
      {searchProgress && searchProgress.total > 0 && (
        <div style={{ marginTop: 6, fontSize: '0.85rem' }}>
          <span>🔍 搜索检查：{searchProgress.done} / {searchProgress.total}，{searchProgress.percent}%</span>
          <progress value={searchProgress.percent} max={100} style={{ display: 'block', width: '100%', height: 10, marginTop: 2, borderRadius: 4, accentColor: '#8b5cf6' }} />
        </div>
      )}

      {/* ── Phase timeline ── */}
      <div className="timeline" style={{ marginTop: 12 }}>
        {PHASES.map(p => {
          let s: string = 'pending';
          if (normCompleted.includes(p.id)) s = 'success';
          else if (p.id === normCurrent) { s = 'running'; }
          if (status === 'completed') s = 'success';
          if (status === 'failed' && p.id === normCurrent && !normCompleted.includes(p.id)) s = 'failed';
          return (
            <div key={p.id} className={`tl-step ${s}`}>
              <div className="tl-dot"></div>
              <div className="tl-label">{p.label}</div>
            </div>
          );
        })}
      </div>

      {/* ── Log panel ── */}
      {logs.length > 0 && (
        <pre ref={ref} className="log-panel">{logs.join('\n')}</pre>
      )}
    </div>
  );
}
