import { useState, useEffect } from 'react';
import { cancelUrlRewriteJob, getResultsList, buildDownloadUrl, createReexport, getDedupeGroups, getDedupeSummary, getReexportHistory, getUrlRewriteJob, getUrlRewriteSummary, previewReexport, previewUrlRewrites, saveDedupeGroupDecision, validateUrlRewrites, type DedupeGroup, type DedupeSummary, type ReexportHistory, type ReexportProfileInput, type UrlRewriteJob, type UrlRewriteSummary } from '../lib/api-client';
import StatCard from '../components/StatCard';
import { useAppStore } from '../store/AppContext';
import { normalizeDisplayDir } from '../utils/dirs';
import type { ResultsListEntry, ProcessSummary } from '../lib/api-types';

export default function ResultsPage() {
  const store = useAppStore();
  const activeDir = normalizeDisplayDir(store.activeResultDir);

  const [outputs, setOutputs] = useState<ResultsListEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    try { setOutputs((await getResultsList()).outputs || []); }
    catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const activeOutput = activeDir ? outputs.find(o => o.name === activeDir) : undefined;

  return (
    <div className="page">
      <h2>📊 结果查看</h2>
      <button onClick={load} disabled={loading}>{loading ? '加载中...' : '刷新'}</button>
      {error && <div className="error">{error}</div>}

      {activeDir && (
        <div style={{ marginTop: 8, fontSize: '0.85rem', color: '#2e7d32' }}>
          📂 当前结果目录: <code>{activeDir}</code>
        </div>
      )}

      {activeOutput && (
        <div key={activeOutput.name} className="result-item" style={{ marginTop: 16, padding: 16, background: 'var(--card-bg)', border: '2px solid #3b82f6', borderRadius: 8 }}>
          <h3>⭐ {activeOutput.name} (当前)</h3>
          <ResultSummary summary={activeOutput.summary as ProcessSummary | undefined} />
          <ReexportPanel resultDir={activeOutput.name} onCreated={load} />
          <DownloadButtons name={activeOutput.name} />
        </div>
      )}

      {outputs.filter(o => o.name !== activeDir).map(o => {
        const s = o.summary as ProcessSummary | undefined;
        return (
          <div key={o.name} className="result-item" style={{ marginTop: 16, padding: 16, background: 'var(--card-bg)', border: '1px solid var(--border)', borderRadius: 8 }}>
            <h3>{o.name}</h3>
            <ResultSummary summary={s} />
            <ReexportPanel resultDir={o.name} onCreated={load} />
            <DownloadButtons name={o.name} />
          </div>
        );
      })}
      {!loading && outputs.length === 0 && (
        <div className="empty-hint" style={{ marginTop: 20, color: '#888' }}>
          📭 暂无处理结果。请先在"处理运行"页执行一次处理。
        </div>
      )}
    </div>
  );
}

function ResultSummary({ summary }: { summary: ProcessSummary | undefined }) {
  if (!summary) return null;
  return (
    <div>
      <div className="summary-cards" style={{ margin: '12px 0' }}>
        <StatCard label="输入总数" value={summary.input?.total ?? '-'} color="gray" />
        <StatCard label="输出总数" value={summary.output?.total ?? '-'} color="green" />
        <StatCard label="去重移除" value={summary.removed?.duplicateCount ?? 0} color="yellow" />
        <StatCard label="不可用排除" value={summary.removed?.unavailableCount ?? 0} color="orange" />
        <StatCard label="结构无效" value={summary.validation?.invalidCount ?? 0} color="red" />
      </div>
      {summary.batchValidation && (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px' }}>🔬 批量深度校验</h4>
          <div className="summary-cards" style={{ margin: '0 0 12px' }}>
            <StatCard label="校验总数" value={summary.batchValidation.total} color="gray" />
            <StatCard label="PASS" value={summary.batchValidation.pass} color="green" />
            <StatCard label="Partial Pass" value={summary.batchValidation.partialPass} color="blue" />
            <StatCard label="Fail" value={summary.batchValidation.fail} color="red" />
            <StatCard label="Blocked" value={summary.batchValidation.blocked} color="orange" />
            <StatCard label="Unsupported" value={summary.batchValidation.unsupported} color="purple" />
            <StatCard label="Needs Login" value={summary.batchValidation.needsLogin} color="yellow" />
          </div>
          {Object.keys(summary.batchValidation.byFailureReason).length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', color: '#4a90d9', fontSize: '0.85rem' }}>
                ⚠ 失败原因分布
              </summary>
              <div style={{ marginTop: 4, padding: 8, background: '#f8f9fa', borderRadius: 4, fontSize: '0.78rem', maxHeight: 200, overflowY: 'auto' }}>
                {Object.entries(summary.batchValidation.byFailureReason)
                  .sort(([,a],[,b]) => b - a)
                  .map(([reason, count]) => (
                    <div key={reason} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', borderBottom: '1px solid #eee' }}>
                      <span><code>{reason}</code></span>
                      <span style={{ fontWeight: 600 }}>{count}</span>
                    </div>
                  ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function ReexportPanel({ resultDir, onCreated }: { resultDir: string; onCreated: () => Promise<void> }) {
  const [history, setHistory] = useState<ReexportHistory | null>(null);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ counts: { selectedByScope: number; estimatedRemovedByDedupe: number; estimatedFinal: number }; warnings: string[] } | null>(null);
  const [dedupeSummary, setDedupeSummary] = useState<DedupeSummary | null>(null);
  const [groups, setGroups] = useState<DedupeGroup[]>([]);
  const [selectedMemberIds, setSelectedMemberIds] = useState<Record<string, string[]>>({});
  const [profile, setProfile] = useState<ReexportProfileInput>({ profileName: '重新整理方案', resultName: `${resultDir}-新版本`, outputScope: 'recommended', dedupeMode: 'keep-all', nameMode: 'standard', groupingMode: 'preserve', appendQualityStars: false, safeUrlRewrite: false });
  const [urlSummary, setUrlSummary] = useState<UrlRewriteSummary | null>(null);
  const [urlJob, setUrlJob] = useState<UrlRewriteJob | null>(null);
  const update = <K extends keyof ReexportProfileInput>(key: K, value: ReexportProfileInput[K]) => setProfile(current => ({ ...current, [key]: value }));
  const load = async () => { try { const next = await getReexportHistory(resultDir); setHistory(next); void getUrlRewriteSummary(resultDir).then(setUrlSummary).catch(() => setUrlSummary(null)); if (next.profiles[0]) setProfile(({ profileName, outputScope, dedupeMode, nameMode, groupingMode, appendQualityStars, safeUrlRewrite }) => ({ profileName, resultName: `${resultDir}-新版本`, outputScope, dedupeMode, nameMode, groupingMode, appendQualityStars, safeUrlRewrite })); } catch (cause) { setError(cause instanceof Error ? cause.message : '无法读取校验结果'); } };
  const refreshPreview = async () => { try { const [nextPreview, nextSummary, nextGroups] = await Promise.all([previewReexport(resultDir, profile), getDedupeSummary(resultDir, profile.outputScope, profile.dedupeMode), getDedupeGroups(resultDir, profile.outputScope, profile.dedupeMode)]); setPreview(nextPreview); setDedupeSummary(nextSummary); setGroups(nextGroups); } catch (cause) { setError(cause instanceof Error ? cause.message : '无法生成预览'); } };
  const decide = async (group: DedupeGroup, decision: DedupeGroup['userDecision']) => { setWorking(true); setError(''); try { await saveDedupeGroupDecision(resultDir, group.groupId, { outputScope: profile.outputScope, dedupeMode: profile.dedupeMode, decision }); await refreshPreview(); } catch (cause) { setError(cause instanceof Error ? cause.message : '无法保存人工决策'); } finally { setWorking(false); } };
  const create = async () => { setWorking(true); setError(''); try { const created = await createReexport(resultDir, profile); await load(); await onCreated(); setPreview(null); if (created.progressSnapshot) setError(''); } catch (cause) { setError(cause instanceof Error ? cause.message : '新结果生成失败，旧结果没有受到影响。'); } finally { setWorking(false); } };
  return <section style={{ margin: '16px 0', padding: 12, background: '#eef6ff', borderRadius: 8 }}>
    <button onClick={() => { setOpen(value => !value); if (!history) void load(); }}>{open ? '收起重新生成方案' : '调整方案并重新生成'}</button>
    {open && <div style={{ marginTop: 10 }}>
      {history && <p>当前使用的校验结果：{new Date(history.snapshot.createdAt).toLocaleString()}（{history.snapshot.sourceCount.toLocaleString()} 个书源）。本次只重新整理现有校验结果，不会重新访问书源网站。</p>}
      <label>方案名称 <input value={profile.profileName} onChange={event => update('profileName', event.target.value)} disabled={working} /></label>{' '}
      <label>新结果名称 <input value={profile.resultName} onChange={event => update('resultName', event.target.value)} disabled={working} /></label>
      <div><label>保留范围 <select value={profile.outputScope} onChange={event => update('outputScope', event.target.value as ReexportProfileInput['outputScope'])} disabled={working}><option value="verified-only">仅确认可用</option><option value="recommended">推荐保留</option><option value="maximum">最大保留</option></select></label>{' '}
      <label>去重 <select value={profile.dedupeMode} onChange={event => update('dedupeMode', event.target.value as ReexportProfileInput['dedupeMode'])} disabled={working}><option value="keep-all">保留全部</option><option value="same-url-best">相同地址保留最佳</option><option value="comprehensive-best">全面去重保留最佳</option></select></label>{' '}
      <label>名称 <select value={profile.nameMode} onChange={event => update('nameMode', event.target.value as ReexportProfileInput['nameMode'])} disabled={working}><option value="cautious">审慎</option><option value="standard">标准</option><option value="pure">纯净</option></select></label>{' '}
      <label>分组 <select value={profile.groupingMode} onChange={event => update('groupingMode', event.target.value as ReexportProfileInput['groupingMode'])} disabled={working}><option value="preserve">保留原分组</option><option value="auto">自动整理分组</option></select></label></div>
      <label><input type="checkbox" checked={profile.appendQualityStars} onChange={event => update('appendQualityStars', event.target.checked)} disabled={working} />添加质量星级</label>{' '}
      <label><input type="checkbox" checked={profile.safeUrlRewrite} onChange={event => update('safeUrlRewrite', event.target.checked)} disabled={working} />安全优化书源地址</label>
      <p>只应用经过完整验证且不会降低可用性的候选地址。无法确认时继续使用原地址。</p>
      {profile.safeUrlRewrite && !urlSummary?.verifiedSafe && <p>这些地址尚未完成安全验证。当前导出仍将使用原地址。 <button disabled={working || Boolean(urlJob && ['pending', 'running'].includes(urlJob.status))} onClick={() => { setWorking(true); setError(''); void previewUrlRewrites(resultDir).then(() => validateUrlRewrites(resultDir)).then(async result => { const poll = async (): Promise<void> => { const job = await getUrlRewriteJob(resultDir, result.jobId); setUrlJob(job); const status = job.progressSnapshot?.status ?? job.status; if (status === 'completed') { setUrlSummary(job.summary ?? null); return; } if (status === 'failed') throw new Error(job.error ?? '候选验证未完成，原地址没有被修改。'); if (status === 'cancelled') return; await new Promise(resolve => setTimeout(resolve, 300)); return poll(); }; await poll(); }).catch(cause => setError(cause instanceof Error ? cause.message : '候选验证失败，原地址没有被修改。')).finally(() => setWorking(false)); }}>验证候选地址</button></p>}
      {urlJob && ['pending', 'running'].includes(urlJob.status) && <p aria-live="polite">正在验证候选地址：{urlJob.progressSnapshot?.completedSources ?? urlJob.completed}/{urlJob.progressSnapshot?.totalSources ?? urlJob.totalCandidates}。 <button onClick={() => { void cancelUrlRewriteJob(resultDir, urlJob.id); }}>取消验证</button></p>}
      {urlSummary && <p aria-live="polite">可生成候选：{urlSummary.candidates}；已验证安全：{urlSummary.verifiedSafe}；无需修改：{urlSummary.unchanged}；验证失败：{urlSummary.rejectedRegression + urlSummary.rejectedSecurity}；暂时无法确认：{urlSummary.unknown}；评估已过期：{urlSummary.stale}。</p>}
      <div style={{ marginTop: 8 }}><button onClick={() => void refreshPreview()} disabled={working}>查看预计数量</button>{' '}<button onClick={() => void create()} disabled={working}>{working ? '生成中…' : '生成新结果'}</button></div>
      <div aria-live="polite">{preview && <p>预计保留：{preview.counts.selectedByScope}；预计重复项暂不导出：{preview.counts.estimatedRemovedByDedupe}；预计最终结果：{preview.counts.estimatedFinal}。</p>}{dedupeSummary && <p>重复候选组：{dedupeSummary.candidateGroupCount}；高置信度：{dedupeSummary.highConfidenceGroupCount}；需要确认：{dedupeSummary.reviewGroupCount}；低置信度提示：{dedupeSummary.lowConfidenceGroupCount}；人工修改：{dedupeSummary.manualDecisionCount}。</p>}{error && <p className="error">{error}</p>}</div>
      {groups.length > 0 && <details><summary>查看重复书源（{groups.length} 组）</summary>{groups.map(group => { const selected = selectedMemberIds[group.groupId] ?? group.members.filter(member => member.finalKeep).map(member => member.sourceId); return <section key={group.groupId} className="result-item"><strong>{group.confidence === 'high' ? '高置信度重复' : group.confidence === 'medium' ? '需要确认' : '低置信度提示'}</strong><p>依据：{group.evidence.map(item => item.description).join('；')}</p><p>推荐：{group.suggestedWinnerId ?? '无'}；当前决策：{group.userDecision.type === 'automatic' ? '使用推荐' : '人工修改'}；当前保留 {group.members.filter(member => member.finalKeep).length}/{group.members.length}。</p>{group.members.map(member => <label key={member.sourceId} style={{ display: 'block' }}><input type="checkbox" checked={selected.includes(member.sourceId)} onChange={event => setSelectedMemberIds(current => ({ ...current, [group.groupId]: event.target.checked ? [...selected, member.sourceId] : selected.filter(id => id !== member.sourceId) }))} disabled={working} /> {member.originalName || member.sourceId} · {member.validationStatus === 'unknown' ? '暂时无法判断' : member.validationStatus} · 分数 {member.score ?? 0} · 排名 {member.suggestedRank} · {member.finalKeep ? '本次保留' : '重复项暂不导出'}</label>)}<button disabled={working} onClick={() => void decide(group, { type: 'automatic' })}>使用推荐</button>{' '}<button disabled={working || selected.length === 0} onClick={() => void decide(group, { type: 'keep-selected', sourceIds: selected })}>只保留选中项</button>{' '}<button disabled={working} onClick={() => void decide(group, { type: 'keep-all' })}>全部保留</button>{' '}<button disabled={working} onClick={() => void decide(group, { type: 'not-duplicate' })}>标记不是重复</button></section>; })}</details>}
      {history && history.exports.length > 0 && <details><summary>导出历史（{history.exports.length}）</summary>{history.exports.map(item => <p key={item.exportId}>{new Date(item.createdAt).toLocaleString()}：{item.profile.resultName}，{item.summary.finalOutputCount} 个书源 <button onClick={() => window.open(buildDownloadUrl(`${resultDir}/exports/${item.exportId}/sources.json`))}>下载结果</button></p>)}</details>}
    </div>}
  </section>;
}

function DownloadButtons({ name }: { name: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {['cleaned-sources.json','all-sources-reviewed.json'].map(f => (
        <button key={f} onClick={() => window.open(buildDownloadUrl(`${name}/${f}`))}>{f}</button>
      ))}
      {['groups/novel.json','groups/comic.json','groups/audio.json','groups/video.json','groups/download.json','groups/other.json'].map(f => (
        <button key={f} onClick={() => window.open(buildDownloadUrl(`${name}/${f}`))} style={{ fontSize: '0.8rem' }}>{f}</button>
      ))}
      {['reports/summary.json','reports/sources.json','reports/duplicates.json','reports/output-consistency.json'].map(f => (
        <button key={f} onClick={() => window.open(buildDownloadUrl(`${name}/${f}`))} style={{ fontSize: '0.8rem' }}>{f.split('/').pop()}</button>
      ))}
    </div>
  );
}
