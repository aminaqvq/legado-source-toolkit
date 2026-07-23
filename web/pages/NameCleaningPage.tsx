import { useEffect, useMemo, useState } from 'react';
import { getNameDecisions, saveNameDecisions } from '../lib/api-client';
import { useAppStore } from '../store/AppContext';
import { normalizeDisplayDir } from '../utils/dirs';
import type { SourceAnalysisItem } from '../lib/api-types';

type Filter = 'all' | 'changed' | 'review' | 'collision' | 'url' | 'special' | 'unchanged';
type Decision = { sourceIndex: number; selectedName: string; selectedMode: 'original' | 'cautious' | 'standard' | 'pure' | 'manual'; reason: string; sourceFingerprint: string };

function ruleLabel(ruleId: string): string {
  return ruleId === 'name.remove-trailing-hash-number' ? '移除名称末尾编号' : ruleId;
}

export default function NameCleaningPage() {
  const activeDir = normalizeDisplayDir(useAppStore().activeResultDir);
  const [dir, setDir] = useState(activeDir || '');
  const [sources, setSources] = useState<SourceAnalysisItem[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [filter, setFilter] = useState<Filter>('changed');
  const [selected, setSelected] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  const load = async () => {
    if (!dir) return;
    setLoading(true); setMessage('');
    try {
      const result = await fetch(`/api/results/${encodeURIComponent(dir)}`).then((response) => response.json());
      if (!result.success) throw new Error(result.error?.message || '无法读取结果');
      setSources(result.data?.files?.['sources.json'] || []);
      setDecisions(await getNameDecisions(dir));
    } catch (error) { setMessage(error instanceof Error ? error.message : '加载失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (activeDir && !dir) setDir(activeDir); }, [activeDir, dir]);
  useEffect(() => { load(); }, [dir]);

  const rows = useMemo(() => sources.filter((source) => {
    const changed = source.originalName !== source.cleanedName;
    const warnings = source.nameCleaning?.warnings || [];
    if (filter === 'changed') return changed;
    if (filter === 'review') return Boolean(source.nameCleaning?.needsReview);
    if (filter === 'collision') return warnings.includes('NORMALIZED_NAME_COLLISION');
    if (filter === 'url') return warnings.includes('URL_ONLY_NAME');
    if (filter === 'special') return (source.nameCleaning?.events?.length || 0) > 0;
    if (filter === 'unchanged') return !changed;
    return true;
  }), [filter, sources]);
  const current = selected === null ? undefined : sources.find((source) => source.index === selected);
  const update = (decision: Omit<Decision, 'sourceFingerprint'>) => {
    const fingerprint = sources.find((item) => item.index === decision.sourceIndex)?.sourceFingerprint;
    if (!fingerprint) { setMessage('当前结果缺少书源指纹，请重新处理后再保存决策。'); return; }
    setDecisions((old) => [...old.filter((item) => item.sourceIndex !== decision.sourceIndex), { ...decision, sourceFingerprint: fingerprint }]);
  };
  const save = async () => { if (!dir) return; try { await saveNameDecisions(dir, decisions); setMessage('已保存人工名称决策；下次处理时将其提交给处理接口应用。'); } catch (error) { setMessage(error instanceof Error ? error.message : '保存失败'); } };

  const changedCount = sources.filter((source) => source.originalName !== source.cleanedName).length;
  return <div className="page">
    <h2>🏷️ 名称清洗工作台</h2>
    <p className="empty-hint">预览自动清洗、保留原名或保存人工决定。原始名称始终保留；同名冲突只提示，不会自动去重。</p>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      <input value={dir} onChange={(event) => setDir(event.target.value)} placeholder={activeDir || '结果目录'} />
      <button onClick={load} disabled={!dir || loading}>{loading ? '加载中...' : '加载'}</button>
      <button onClick={save} disabled={!dir}>保存 {decisions.length} 条人工决策</button>
      {activeDir && activeDir !== dir && <button onClick={() => setDir(activeDir)}>使用当前结果</button>}
    </div>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>{(['all','changed','review','collision','url','special','unchanged'] as Filter[]).map((item) => <button key={item} className={filter === item ? 'btn-primary' : ''} onClick={() => setFilter(item)}>{({ all: '全部', changed: '已修改', review: '需要确认', collision: '名称冲突', url: 'URL 名称', special: '特殊字符', unchanged: '无变化' } as Record<Filter, string>)[item]}</button>)}</div>
    <div className="table-info">总数 {sources.length} · 已修改 {changedCount} · 需要确认 {sources.filter((source) => source.nameCleaning?.needsReview).length} · URL-only {sources.filter((source) => source.nameCleaning?.warnings?.includes('URL_ONLY_NAME')).length}</div>
    {message && <div className="error" style={{ marginTop: 8 }}>{message}</div>}
    <table><thead><tr><th>原始名称</th><th>建议名称</th><th>当前选择</th><th>规则/警告</th><th>操作</th></tr></thead><tbody>{rows.slice(0, 300).map((source) => {
      const decision = decisions.find((item) => item.sourceIndex === source.index);
      return <tr key={source.index}><td>{source.originalName}</td><td>{source.cleanedName}</td><td>{decision?.selectedName || source.cleanedName}</td><td>{source.nameCleaning?.events?.map((event) => ruleLabel(event.ruleId)).join(', ') || '无'} {source.nameCleaning?.warnings?.join(', ')}</td><td><button onClick={() => setSelected(source.index)}>详情</button><button onClick={() => update({ sourceIndex: source.index, selectedName: source.cleanedName, selectedMode: source.nameCleaning?.selectedMode === 'pure' ? 'pure' : source.nameCleaning?.selectedMode === 'cautious' ? 'cautious' : 'standard', reason: '接受自动建议' })}>接受</button><button onClick={() => update({ sourceIndex: source.index, selectedName: source.originalName, selectedMode: 'original', reason: '保留原始名称' })}>保留原名</button></td></tr>;
    })}</tbody></table>
    {current && <div className="result-item" style={{ marginTop: 16 }} aria-live="polite"><h3>名称详情：{current.originalName}</h3><div>审慎：{current.nameCleaning?.candidates?.find((item) => item.mode === 'cautious')?.value}</div><div>标准：{current.nameCleaning?.candidates?.find((item) => item.mode === 'standard')?.value}</div><div>纯净：{current.nameCleaning?.candidates?.find((item) => item.mode === 'pure')?.value}</div>{current.nameCleaning?.events?.map((event) => <div key={event.id}><strong>{ruleLabel(event.ruleId)}</strong>：{event.reason}；删除片段“{event.matchedText}”{event.codePoints?.length ? `；码点 ${event.codePoints.map((point) => point.codePoint).join(' ')}` : ''}</div>)}<pre>{JSON.stringify(current.nameCleaning?.events || [], null, 2)}</pre><input defaultValue={decisions.find((item) => item.sourceIndex === current.index)?.selectedName || current.cleanedName} onBlur={(event) => update({ sourceIndex: current.index, selectedName: event.target.value || current.originalName, selectedMode: 'manual', reason: '人工编辑名称' })} /><button onClick={() => setSelected(null)}>关闭</button></div>}
  </div>;
}
