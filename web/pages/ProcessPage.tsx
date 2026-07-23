import { useEffect, useRef, useState } from 'react';
import FilePicker from '../components/FilePicker';
import ProgressLog from '../components/ProgressLog';
import { cancelJob, getConsistency, getJob, startSimpleProcess } from '../lib/api-client';
import type { JobProgressSnapshot } from '../lib/api-types';
import { useAppStore } from '../store/AppContext';
import { normalizeDisplayDir } from '../utils/dirs';
import { navigate, type Page } from '../router';
import StatCard from '../components/StatCard';
import { createProcessSummary, toInternalProcessOptions, toSafeResultName } from '../../src/contracts/simple-process-options';

const OUTPUT_OPTIONS = [
  ['verified-only', '仅确认可用', '只保留已经取得充分验证证据的书源。数量最少，可靠性最高。'],
  ['recommended', '推荐保留', '保留确认可用以及可能需要 Cookie、WebView 或复杂规则的书源。'],
  ['maximum', '最大保留', '只排除具有明确不可用证据的书源，最大程度避免误删。'],
] as const;
const DEDUPE_OPTIONS = [
  ['keep-all', '保留全部', '不自动移除重复书源，只记录可能的重复关系。', false],
  ['same-url-best', '相同地址保留最佳', '只有书源地址规范化后完全相同时，才保留评分较好的一个。', false],
  ['comprehensive-best', '全面去重保留最佳', '综合地址、域名和规则相似度识别重复书源。', false],
] as const;
const NAME_OPTIONS = [
  ['cautious', '审慎', '只清理确定属于噪声的内容，尽量保留原名称。'],
  ['standard', '标准', '清理常见前缀、网址、装饰和备注。适合大多数用户。'],
  ['pure', '纯净', '尽量只保留中文、英文字母和数字。'],
] as const;
const GROUP_OPTIONS = [
  ['preserve', '保留原分组', '尽量保留书源原来的分组信息。'],
  ['auto', '自动整理分组', '按照现有分类规则重新整理书源分组。'],
] as const;

export default function ProcessPage({ onNavigate: _onNavigate }: { onNavigate?: (page: Page) => void }) {
  const store = useAppStore();
  const { upload, processOptions, processOptionWarnings, processTask, setUpload, setProcessOptions, setProcessTask, appendLog, appendLogs, finishProcessTask, failProcessTask, cancelProcessTask } = store;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [consistency, setConsistency] = useState<{ pass: boolean } | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeJobRef = useRef('');
  const revisionRef = useRef(-1);
  const inputPath = upload.filePath || '';
  const mapping = toInternalProcessOptions(processOptions, { snapshotAvailable: false });
  const unsupported = mapping.unsupportedSelections.length > 0;
  const inputPathBlocked = inputPath.startsWith('[批量获取]') || (!inputPath && upload.sourceKind === 'remote-batch');
  const canStart = Boolean(inputPath) && !inputPathBlocked && !unsupported && !running;
  const summary = createProcessSummary(processOptions);

  useEffect(() => () => { if (intervalRef.current) clearInterval(intervalRef.current); activeJobRef.current = ''; }, []);
  useEffect(() => {
    if (upload.fileName && processOptions.resultName === '书源-整理结果') {
      update('resultName', toSafeResultName(`${upload.fileName.replace(/\.json$/i, '') || '书源'}-整理结果`));
    }
  }, [upload.fileName, processOptions.resultName]);
  useEffect(() => {
    if (processTask.status === 'running' && processTask.jobId && activeJobRef.current !== processTask.jobId) {
      const jobId = processTask.jobId;
      activeJobRef.current = jobId;
      revisionRef.current = -1;
      setRunning(true);
      let seenLogCount = processTask.logs.length;
      const poll = async () => {
        if (activeJobRef.current !== jobId) return;
        try {
          const job = await getJob(jobId);
          if (activeJobRef.current !== jobId) return;
          if (job.logs && job.logs.length > seenLogCount) { appendLogs(job.logs.slice(seenLogCount)); seenLogCount = job.logs.length; }
          if (job.progressSnapshot) applySnapshot(job.progressSnapshot, job);
          const status = job.progressSnapshot?.status ?? ((job.status as string) === 'success' ? 'completed' : job.status);
          if (status === 'completed') { finishProcessTask((job.result || emptySummary()) as never); setRunning(false); return; }
          if (status === 'failed') { const message = job.error || '处理失败'; failProcessTask(message); setError(message); setRunning(false); return; }
          if (status === 'cancelled') { cancelProcessTask(); setRunning(false); return; }
        } catch { /* Server remains authoritative while it recovers. */ }
        if (activeJobRef.current === jobId) intervalRef.current = setTimeout(poll, 1000);
      };
      void poll();
    }
  }, [processTask.jobId, processTask.status]);
  useEffect(() => {
    if (processTask.status === 'completed' && processTask.resultDir) {
      getConsistency(normalizeDisplayDir(processTask.resultDir) || processTask.resultDir).then(setConsistency).catch(() => {});
    }
  }, [processTask.status, processTask.resultDir]);

  const selectFilePath = (path: string) => setUpload({ filePath: path, uploaded: true, sourceKind: 'local-path' });
  const update = <K extends keyof typeof processOptions>(key: K, value: typeof processOptions[K]) => setProcessOptions({ [key]: value });
  const applySnapshot = (snapshot: JobProgressSnapshot, job: Awaited<ReturnType<typeof getJob>>) => {
    if (snapshot.revision <= revisionRef.current) return;
    revisionRef.current = snapshot.revision;
    const displayDir = job.displayResultDir || job.resultDir || '';
    setProcessTask({
      status: snapshot.status === 'pending' ? 'running' : snapshot.status, phase: snapshot.message, completedPhases: job.completedPhases || [],
      totalProgress: snapshot.overallPercent, phaseProgress: snapshot.stagePercent ?? 0,
      completedSources: snapshot.completedSources, totalSources: snapshot.totalSources,
      connProgress: job.connProgress ?? null, searchProgress: job.searchProgress ?? null,
      resultDir: displayDir || processOptions.resultName,
    });
  };

  const start = async () => {
    if (!canStart) return;
    setRunning(true); setError(''); setConsistency(null); revisionRef.current = -1;
    setProcessTask({ jobId: '', status: 'running', phase: '启动中', logs: [], resultDir: processOptions.resultName, inputPath, totalProgress: 0, phaseProgress: 0, completedSources: 0, totalSources: null, connProgress: null, searchProgress: null });
    try {
      appendLog('▶ 启动处理任务');
      const { jobId } = await startSimpleProcess({ inputPath, simpleOptions: processOptions });
      activeJobRef.current = jobId;
      setProcessTask({ jobId });
      let seenLogCount = 0;
      const poll = async () => {
        if (activeJobRef.current !== jobId) return;
        try {
          const job = await getJob(jobId);
          if (activeJobRef.current !== jobId) return;
          if (job.logs && job.logs.length > seenLogCount) { appendLogs(job.logs.slice(seenLogCount)); seenLogCount = job.logs.length; }
          if (job.progressSnapshot) applySnapshot(job.progressSnapshot, job);
          const status = job.progressSnapshot?.status ?? ((job.status as string) === 'success' ? 'completed' : job.status);
          if (status === 'completed') { finishProcessTask((job.result || emptySummary()) as never); setRunning(false); return; }
          if (status === 'failed') { const message = job.error || '处理失败'; failProcessTask(message); setError(message); setRunning(false); return; }
          if (status === 'cancelled') { cancelProcessTask(); setRunning(false); return; }
        } catch { /* The server remains authoritative; retry on the next single-flight poll. */ }
        if (activeJobRef.current === jobId) intervalRef.current = setTimeout(poll, 1000);
      };
      void poll();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '处理失败';
      failProcessTask(message); setError(message); setRunning(false);
    }
  };

  return <div className="page process-page">
    <h2>处理书源</h2>
    <section className="process-section">
      <FilePicker value={inputPath} onChange={selectFilePath} disabled={running} showPathInput={false} onInspect={data => setUpload({ sourceCount: data.total })} onUpload={result => setUpload({ uploadId: result.uploadId, filePath: result.path, fileName: result.name, fileSize: result.size, uploaded: true, sourceKind: 'local-upload' })} />
      {upload.fileName && <div className="selected-file">已选择：<strong>{upload.fileName}</strong>{upload.sourceCount !== undefined && <> 共 {upload.sourceCount.toLocaleString()} 个书源</>}<button type="button" onClick={() => setUpload({ filePath: '', fileName: '', uploaded: false })} disabled={running}>重新选择文件</button></div>}
      {inputPathBlocked && <div className="error">远程融合结果缺少有效输入文件，请重新选择文件。</div>}
      {upload.remoteBatchSummary && <details className="more-sources"><summary>添加更多来源</summary><p>已融合 {upload.remoteBatchSummary.succeeded} 个来源；处理页面不会显示内部文件位置。</p></details>}
    </section>

    <section className="process-section input-group"><label htmlFor="result-name">结果名称</label><input id="result-name" type="text" value={processOptions.resultName} onChange={event => update('resultName', toSafeResultName(event.target.value))} disabled={running} /></section>
    <ChoiceGroup title="想保留哪些书源？" name="scope" value={processOptions.outputScope} options={OUTPUT_OPTIONS} disabled={running} onChange={value => update('outputScope', value as typeof processOptions.outputScope)} recommended="recommended" />
    <ChoiceGroup title="重复书源怎么处理？" name="dedupe" value={processOptions.dedupeMode} options={DEDUPE_OPTIONS} disabled={running} onChange={value => update('dedupeMode', value as typeof processOptions.dedupeMode)} hint="低置信度重复项仍应保留或等待确认。" />
    <ChoiceGroup title="名称怎么整理？" name="name" value={processOptions.nameMode} options={NAME_OPTIONS} disabled={running} onChange={value => update('nameMode', value as typeof processOptions.nameMode)} recommended="standard" />
    <ChoiceGroup title="书源分组怎么处理？" name="group" value={processOptions.groupingMode} options={GROUP_OPTIONS} disabled={running} onChange={value => update('groupingMode', value as typeof processOptions.groupingMode)} recommended="preserve" />

    <section className="process-summary" aria-live="polite"><h3>本次处理摘要</h3><p>{summary}</p></section>
    {(processOptionWarnings.length > 0 || mapping.warnings.length > 0) && <div className="warning-banner">{[...processOptionWarnings, ...mapping.warnings].map(warning => <p key={warning}>{warning}</p>)}</div>}

    <details className="advanced-settings" open={advancedOpen} onToggle={event => setAdvancedOpen((event.target as HTMLDetailsElement).open)}>
      <summary>高级设置</summary>
      <fieldset disabled={running}>
        <legend>校验方式</legend>
        <label><input type="radio" name="validation" checked={processOptions.advanced.validationMode === 'revalidate'} onChange={() => update('advanced', { ...processOptions.advanced, validationMode: 'revalidate' })} />重新联网校验</label>
        <p>重新请求书源网站，耗时更长，结果可能受当前网络环境影响。</p>
      </fieldset>
      <label>处理速度<select value={processOptions.advanced.concurrency} onChange={event => update('advanced', { ...processOptions.advanced, concurrency: event.target.value as typeof processOptions.advanced.concurrency })} disabled={running}><option value="auto">自动</option><option value="stable">较慢但稳定</option><option value="fast">较快</option></select></label>
      <label><input type="checkbox" checked={processOptions.advanced.appendQualityStars} onChange={event => update('advanced', { ...processOptions.advanced, appendQualityStars: event.target.checked })} disabled={running} />为保留的重复书源添加质量星级</label>
      <p>只影响最终显示名称，不影响评分和校验。</p>
    </details>

    <section className="submit-summary"><strong>本次将：</strong><ul><li>{summary.replace('将', '').replace('。', '')}</li><li>重新联网校验</li></ul></section>
    <button className="btn-primary" onClick={start} disabled={!canStart}>{running ? '处理进行中…' : '开始处理'}</button>{running && processTask.jobId && <button type="button" onClick={() => { void cancelJob(processTask.jobId).then(() => { cancelProcessTask(); activeJobRef.current = ''; if (intervalRef.current) clearTimeout(intervalRef.current); setRunning(false); }).catch(cause => setError(cause instanceof Error ? cause.message : '取消请求失败，任务仍在继续。')); }}>取消处理</button>}
    {!inputPath && !running && <span className="form-error">请先选择书源文件。</span>}
    {unsupported && <span className="form-error">请先选择当前可用的重复书源处理方式。</span>}
    {error && <div className="error">{error}</div>}
    {(running || processTask.status !== 'idle') && <ProgressLog logs={processTask.logs} status={processTask.status} currentPhase={processTask.phase} completedPhases={processTask.completedPhases} totalProgress={processTask.totalProgress} completedSources={processTask.completedSources} totalSources={processTask.totalSources} connProgress={processTask.connProgress} searchProgress={processTask.searchProgress} />}
    {processTask.status === 'completed' && processTask.summary && <section className="process-section"><h3>处理摘要</h3><div className="summary-cards"><StatCard label="输入总数" value={processTask.summary.input.total} color="gray" /><StatCard label="输出总数" value={processTask.summary.output.total} color="green" /><StatCard label="确认可用" value={processTask.summary.validationRetention?.verified ?? 0} color="green" /><StatCard label="复杂待确认" value={processTask.summary.validationRetention?.complexUnverified ?? 0} color="yellow" /></div>{consistency && !consistency.pass && <div className="error">结果完整性检查未通过，本次结果没有正式保存。请查看诊断信息后重试。</div>}<div className="success-msg">处理完成，可前往结果查看。</div><button onClick={() => navigate('results')}>查看结果</button></section>}
  </div>;
}

function ChoiceGroup({ title, name, value, options, disabled, onChange, recommended, hint }: { title: string; name: string; value: string; options: readonly (readonly [string, string, string, boolean?])[]; disabled: boolean; onChange: (value: string) => void; recommended?: string; hint?: string }) {
  return <fieldset className="process-section choice-group" disabled={disabled}><legend>{title}</legend><div className="choice-grid">{options.map(([optionValue, label, description, unsupported]) => <label className={`choice-card ${value === optionValue ? 'selected' : ''} ${unsupported ? 'unsupported' : ''}`} key={optionValue}><input type="radio" name={name} value={optionValue} checked={value === optionValue} onChange={() => onChange(optionValue)} disabled={unsupported} /><span><strong>{label}{recommended === optionValue && <em>推荐</em>}</strong><small>{unsupported ? '将在后续去重阶段开放' : description}</small></span></label>)}</div>{hint && <p className="choice-hint">{hint}</p>}</fieldset>;
}

function emptySummary() { return { generatedAt: new Date().toISOString(), input: { total: 0, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0 }, output: { total: 0, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0, measuredAverageRespondTime: null }, removed: { duplicateCount: 0, unavailableCount: 0, riskyCount: 0 }, validation: { okCount: 0, warnCount: 0, invalidCount: 0 } }; }
