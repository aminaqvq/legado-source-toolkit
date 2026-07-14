import { useState, useEffect, useRef } from 'react';
import FilePicker from '../components/FilePicker';
import ProgressLog from '../components/ProgressLog';
import { startProcess, getJob, getConsistency } from '../lib/api-client';
import { useAppStore } from '../store/AppContext';
import { normalizeDisplayDir } from '../utils/dirs';
import { navigate, type Page } from '../router';
import StatCard from '../components/StatCard';

const DEDUPE_OPTIONS = ['none','exact','url','conservative','host','aggressive'];
const GROUP_MODES = ['category-first','preserve','append','overwrite'];

export default function ProcessPage({ onNavigate: _onNavigate }: { onNavigate?: (page: Page) => void }) {
  const store = useAppStore();
  const {
    upload, processOptions, processTask,
    setProcessOptions, setProcessTask, appendLog, appendLogs,
    finishProcessTask, failProcessTask, setUpload,
  } = store;

  const inputPath = upload.filePath || '';
  // Ponytail: remoteUrls are display-only after fix — do NOT use them as inputPaths
  const setInputPath = (path: string) => setUpload({ filePath: path, uploaded: true, sourceKind: 'local-path' });

  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [outDirEmptyMsg, setOutDirEmptyMsg] = useState('');
  const [consistency, setConsistency] = useState<{ pass: boolean; summary: { dirtyNamesInGroups: number; groupFieldMismatches: number; cleanedGroupsDiffs: number } } | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const outDir = processOptions.outDir;
  const dedupeLevel = processOptions.dedupe;
  const groupMode = processOptions.groupMode;
  const [online, setOnline] = useState(processOptions.online);
  const [concurrency, setConcurrency] = useState(processOptions.concurrency);
  const [timeout, setTimeout_] = useState(processOptions.timeout);
  const [includeUnknown, setIncludeUnknown] = useState(processOptions.includeUnknown);
  const [includeComplex, setIncludeComplex] = useState(processOptions.includeComplex);
  const [includeUnavailable, setIncludeUnavailable] = useState(processOptions.includeUnavailable);
  const [writeNormalizedUrl, setWriteNormalizedUrl] = useState(processOptions.writeNormalizedUrl);
  const [strict, setStrict] = useState(processOptions.strict);
  const [riskyConfirm, setRiskyConfirm] = useState(false);

  // Ponytail: outDir is passed raw to the backend which validates it; no frontend normalization
  const setOutDir = (v: string) => setProcessOptions({ outDir: v });
  const setDedupeLevel = (v: string) => setProcessOptions({ dedupe: v });
  const setGroupMode = (v: string) => setProcessOptions({ groupMode: v });

  const saveOptions = () => setProcessOptions({
    online, concurrency, timeout, includeUnknown, includeComplex,
    includeUnavailable, writeNormalizedUrl, strict,
  });

  // ── Guard: detect corrupted old-state filePath ──
  const inputPathInvalid = inputPath.startsWith('[批量获取]');
  const inputPathBlocked = inputPathInvalid || (!inputPath && upload.sourceKind === 'remote-batch');

  const isRisky = dedupeLevel === 'host' || dedupeLevel === 'aggressive';
  const canStart = (!isRisky || (isRisky && riskyConfirm)) && inputPath.length > 0 && outDir.length > 0 && !inputPathBlocked;
  const hasTask = processTask.jobId && processTask.status !== 'idle';

  useEffect(() => {
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, []);

  // Load consistency on success
  useEffect(() => {
    if (processTask.status === 'success' && processTask.resultDir) {
      const dir = normalizeDisplayDir(processTask.resultDir) || processTask.resultDir;
      getConsistency(dir)
        .then(d => setConsistency(d))
        .catch(() => {});
    }
  }, [processTask.status, processTask.resultDir]);

  const start = async () => {
    if (!canStart) return;
    if (!outDir) { setOutDirEmptyMsg('请填写输出目录'); return; }
    setOutDirEmptyMsg('');
    setRunning(true); setError(''); setConsistency(null);
    // Pass raw outDir — the backend is the sole authority
    setProcessTask({
      jobId: '', status: 'running', phase: '启动中', logs: [], summary: null,
      resultDir: outDir, inputPath, totalProgress: 0, phaseProgress: 0,
      connProgress: null, searchProgress: null,
    });
    saveOptions();

    try {
      appendLog('▶ 启动处理任务');
      // Ponytail: only send inputPath (artifact path) — remoteUrls are display-only
      const { jobId: id } = await startProcess(inputPath, {
        outDir, online, dedupeLevel, groupMode, concurrency, timeout,
        includeUnknown, includeComplex, includeUnavailable, writeNormalizedUrl, strict,
        allowRiskyDedupe: isRisky,
      });
      setProcessTask({ jobId: id });
      appendLog(`Job ID: ${id}`);

      let seenLogCount = 0;
      intervalRef.current = setInterval(async () => {
        try {
          const job = await getJob(id);
          if (!job) return;
          if (job.logs && job.logs.length > seenLogCount) {
            appendLogs(job.logs.slice(seenLogCount));
            seenLogCount = job.logs.length;
          }
          if (job.phase) setProcessTask({ phase: job.phase });
          // Completed phases
          if (job.completedPhases) setProcessTask({ completedPhases: job.completedPhases });
          // Progress
          setProcessTask({
            totalProgress: job.totalProgress ?? 0,
            phaseProgress: job.phaseProgress ?? 0,
            connProgress: job.connProgress ?? null,
            searchProgress: job.searchProgress ?? null,
          });
          // Directory
          const displayDir = job.displayResultDir || job.resultDir || '';
          if (displayDir) setProcessTask({ resultDir: displayDir });

          if (job.status === 'success') {
            if (job.result) finishProcessTask(job.result as any);
            else finishProcessTask(makeEmptySummary());
            clearInterval(intervalRef.current!);
            setRunning(false);
          } else if (job.status === 'failed') {
            let errorMsg = job.error || '处理失败';
            if (job.errorCode === 'REMOTE_SOURCE_TOO_LARGE' && job.errorDetails) {
              const actualMiB = (Number(job.errorDetails.actualBytes) / 1024 / 1024).toFixed(1);
              const maxMiB = (Number(job.errorDetails.maxBytes) / 1024 / 1024).toFixed(0);
              errorMsg = `远程书源文件超过大小限制：\n实际大小：${actualMiB} MiB\n允许大小：${maxMiB} MiB`;
            }
            // Ponytail: displayDir was set before the async task began, so it does NOT
            // indicate partial success. Always keep the job in 'failed' status.
            if (displayDir) {
              appendLog(`⚠️ ${errorMsg}（结果目录: ${displayDir}，可能包含部分数据）`);
            }
            failProcessTask(errorMsg);
            clearInterval(intervalRef.current!);
            setRunning(false);
            setError(errorMsg);
          }
        } catch { /* ignore polling errors */ }
      }, 1000);
    } catch (e: any) {
      setError(e.message); setRunning(false);
      failProcessTask(e.message);
    }
  };

  const taskPhase = processTask.status === 'success' || processTask.status === 'failed' ? processTask.status : (running ? processTask.phase : '');
  const resultDir = normalizeDisplayDir(processTask.resultDir) || processTask.resultDir;

  return (
    <div className="page">
      <h2>⚡ 处理运行</h2>

      <FilePicker value={inputPath} onChange={setInputPath} disabled={running} />

      {/* ── Remote batch info (display only) ── */}
      {upload.sourceKind === 'remote-batch' && upload.remoteBatchSummary && (
        <div style={{ marginTop: 8, padding: '6px 10px', background: '#e8f5e9', borderRadius: 4, fontSize: '0.82rem' }}>
          📦 远程融合输入: {upload.remoteBatchSummary.succeeded} 个成功 / {upload.remoteBatchSummary.failed} 个失败
          {upload.filePath && <span style={{ marginLeft: 8, color: '#666' }}>— 物化文件: {upload.filePath}</span>}
        </div>
      )}

      {/* ── Warning for corrupted state ── */}
      {inputPathInvalid && (
        <div style={{ marginTop: 8, padding: '6px 10px', background: '#f8d7da', borderRadius: 4, fontSize: '0.85rem', color: '#721c24' }}>
          ❌ 远程融合结果缺少有效输入文件，请重新获取远程链接。
        </div>
      )}
      {!inputPath && upload.sourceKind === 'remote-batch' && !inputPathInvalid && (
        <div style={{ marginTop: 8, padding: '6px 10px', background: '#fff3cd', borderRadius: 4, fontSize: '0.85rem' }}>
          ⚠️ 远程融合结果缺少有效输入文件，请返回上一页重新获取远程链接。
        </div>
      )}

      {!inputPath && (
        <div className="empty-hint" style={{ marginTop: 8, color: '#888', fontSize: '0.85rem' }}>
          ℹ️ 请先在上传书源页选择文件，或输入本地 JSON 文件路径后再开始处理。
        </div>
      )}

      <div className="config-grid-3" style={{ marginTop: 16 }}>
        <div className="input-group">
          <label>输出目录名称</label>
          <input type="text" value={outDir} onChange={e => setOutDir(e.target.value)} placeholder="例如: my-output-dir" disabled={running} title="结果将保存到项目根目录下的该目录中，例如 out 将保存为 <项目根目录>/out" />
          {outDirEmptyMsg && <div style={{ color: '#c5221f', fontSize: '0.8rem', marginTop: 2 }}>{outDirEmptyMsg}</div>}
        </div>
        <div className="input-group"><label>去重级别</label><select value={dedupeLevel} onChange={e => setDedupeLevel(e.target.value)} disabled={running} title="none=不去重 | exact=完全匹配去重 | url=按URL去重 | conservative=保守去重(推荐) | host=按主机去重(激进) | aggressive=激进去重(危险)">{DEDUPE_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}</select></div>
        <div className="input-group"><label>分组模式</label><select value={groupMode} onChange={e => setGroupMode(e.target.value)} disabled={running} title="category-first=分类优先(推荐)：自动分析并归类 | preserve=保留原分组不变 | append=将分类追加到原分组后 | overwrite=用分析出的分类完全覆盖原分组">{GROUP_MODES.map(o => <option key={o} value={o}>{o}</option>)}</select></div>
        <div className="input-group"><label>并发数</label><input type="number" value={concurrency} onChange={e => setConcurrency(+e.target.value)} min={1} max={50} disabled={running} title="在线验证的并发请求数，越大验证越快，但可能被目标网站限流或导致本地网络拥堵" /></div>
        <div className="input-group"><label>超时 (ms)</label><input type="number" value={timeout} onChange={e => setTimeout_(+e.target.value)} min={1000} step={1000} disabled={running} title="每个HTTP请求的超时时间（毫秒），超时将被判定为不可用；网络较慢时可适当增大" /></div>
        <div className="input-group checkbox-group">
          <label title="开启后会对每个书源进行连通性检查（HTTP请求）和搜索验证，耗时较长但能准确判断可用性"><input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)} disabled={running} /> 在线验证</label>
          <label title="在输出中包含 availability=unknown 的书源（未验证可用性的源），建议保持关闭"><input type="checkbox" checked={includeUnknown} onChange={e => setIncludeUnknown(e.target.checked)} disabled={running} /> 包含 unknown</label>
          <label title="在输出中包含 complex_unverified 的书源（含复杂JS规则，未能完全验证），建议保持关闭"><input type="checkbox" checked={includeComplex} onChange={e => setIncludeComplex(e.target.checked)} disabled={running} /> 包含 complex_unverified</label>
          <label title="在输出中包含 unavailable（已失效/超时/被屏蔽）的书源，建议保持关闭"><input type="checkbox" checked={includeUnavailable} onChange={e => setIncludeUnavailable(e.target.checked)} disabled={running} /> 包含 unavailable</label>
          <label title="将规范化处理后的标准URL写回书源的 bookSourceUrl 字段，替换原始URL"><input type="checkbox" checked={writeNormalizedUrl} onChange={e => setWriteNormalizedUrl(e.target.checked)} disabled={running} /> 写回 normalizedUrl</label>
          <label title="启用严格模式：若输出一致性检查（输出 vs 分组校验）不通过则抛出错误终止处理，默认开启"><input type="checkbox" checked={strict} onChange={e => setStrict(e.target.checked)} disabled={running} /> strict 一致性检查</label>
        </div>
      </div>

      {isRisky && (
        <div className="warning-banner">
          ⚠️ <strong>危险操作</strong>: {dedupeLevel} 级去重可能误删不同分类/不同类型的源。
          <label style={{ display: 'block', marginTop: 8 }}>
            <input type="checkbox" checked={riskyConfirm} onChange={e => setRiskyConfirm(e.target.checked)} disabled={running} />
            我理解这可能误删不同源，确认使用 {dedupeLevel} 去重
          </label>
        </div>
      )}

      <div style={{ margin: '16px 0' }}>
        <button className="btn-primary" onClick={start} disabled={running || !canStart}>
          {running ? '运行中...' : hasTask ? '▶ 重新处理' : '▶ 开始处理'}
        </button>
        {!outDir && !running && (
          <span style={{ marginLeft: 12, color: '#c5221f', fontSize: '0.85rem' }}>请先填写输出目录</span>
        )}
        {!inputPath && !running && !inputPathBlocked && (
          <span style={{ marginLeft: 12, color: '#c5221f', fontSize: '0.85rem' }}>请先选择输入文件</span>
        )}
        {inputPathBlocked && !running && (
          <span style={{ marginLeft: 12, color: '#c5221f', fontSize: '0.85rem' }}>输入文件无效，请重新上传或获取远程书源</span>
        )}
      </div>

      {error && <div className="error">{error}</div>}

      {(running || hasTask) && (
        <ProgressLog
          logs={processTask.logs}
          status={running ? 'running' : processTask.status}
          currentPhase={taskPhase}
          completedPhases={processTask.completedPhases}
          totalProgress={processTask.totalProgress}
          connProgress={processTask.connProgress}
          searchProgress={processTask.searchProgress}
        />
      )}

      {/* ── Success summary ── */}
      {processTask.status === 'success' && !running && processTask.summary && (
        <div style={{ marginTop: 16 }}>
          <h3>📊 处理摘要</h3>
          <div className="summary-cards">
            <StatCard label="输入总数" value={processTask.summary.input?.total ?? '-'} color="gray" />
            <StatCard label="输出总数" value={processTask.summary.output?.total ?? '-'} color="green" />
            <StatCard label="去重移除" value={processTask.summary.removed?.duplicateCount ?? 0} color="yellow" />
            <StatCard label="不可用排除" value={processTask.summary.removed?.unavailableCount ?? 0} color="orange" />
            <StatCard label="结构无效" value={processTask.summary.validation?.invalidCount ?? 0} color="red" />
            <StatCard label="Risky" value={processTask.summary.removed?.riskyCount ?? 0} color="purple" />
          </div>

          {consistency && (
            <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: consistency.pass ? '#e6f4ea' : '#fce8e6', fontSize: '0.85rem' }}>
              <strong>{consistency.pass ? '✅ 一致性验收通过' : '❌ 一致性验收未通过'}</strong>
              <span style={{ marginLeft: 8 }}>
                dirty: {consistency.summary.dirtyNamesInGroups} | group mismatch: {consistency.summary.groupFieldMismatches} | diffs: {consistency.summary.cleanedGroupsDiffs}
              </span>
            </div>
          )}

          <div className="success-msg" style={{ marginTop: 12 }}>
            ✅ 处理完成！结果已保存到 <code>{resultDir}</code>
          </div>

          {/* ── Actions ── */}
          <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => navigate('results')} style={{ fontSize: '0.8rem' }}>📊 查看结果</button>
            <button onClick={() => navigate('sources')} style={{ fontSize: '0.8rem' }}>📋 书源列表</button>
            <button onClick={() => navigate('audit')} style={{ fontSize: '0.8rem' }}>📋 审计中心</button>
            <button onClick={() => window.open(`/api/download?file=${encodeURIComponent(resultDir + '/cleaned-sources.json')}`)} style={{ fontSize: '0.8rem' }}>⬇ cleaned-sources.json</button>
            <button onClick={() => window.open(`/api/download?file=${encodeURIComponent(resultDir + '/reports/summary.json')}`)} style={{ fontSize: '0.8rem' }}>⬇ summary.json</button>
          </div>
        </div>
      )}
    </div>
  );
}

function makeEmptySummary() {
  return {
    generatedAt: new Date().toISOString(),
    input: { total: 0, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0 },
    output: { total: 0, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0, measuredAverageRespondTime: null },
    removed: { duplicateCount: 0, unavailableCount: 0, riskyCount: 0 },
    validation: { okCount: 0, warnCount: 0, invalidCount: 0 },
  };
}
