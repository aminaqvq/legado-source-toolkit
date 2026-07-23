import { useEffect, useState } from 'react';
import { getDedupeDecisions, getIssues, getResultDir, saveDedupeDecisions } from '../lib/api-client';
import RiskBadge from '../components/RiskBadge';
import { useAppStore } from '../store/AppContext';
import { normalizeDisplayDir } from '../utils/dirs';
import type { DuplicateGroup, FieldDiffSummary, SourceAnalysisItem } from '../lib/api-types';

type Decision = { groupId: number; retainedIndices: number[]; notDuplicate?: boolean; reason: string; groupFingerprint: string };

export default function DuplicatesPage() {
  const activeDir = normalizeDisplayDir(useAppStore().activeResultDir);
  const [dir, setDir] = useState(activeDir || '');
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [sources, setSources] = useState<SourceAnalysisItem[]>([]);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [stars, setStars] = useState(false);

  const load = async () => {
    if (!dir) return;
    setLoading(true); setError('');
    try {
      const [issues, result, savedDecisions] = await Promise.all([getIssues(dir), getResultDir(dir), getDedupeDecisions(dir)]);
      setGroups(issues.duplicates || []);
      setSources((result.files['sources.json'] as SourceAnalysisItem[] | null) || []);
      setDecisions(savedDecisions);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '加载失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (activeDir && !dir) setDir(activeDir); }, [activeDir, dir]);
  useEffect(() => { load(); }, [dir]);
  const setDecision = (value: Omit<Decision, 'groupFingerprint'>) => {
    const fingerprint = groups.find((item) => item.groupId === value.groupId)?.groupFingerprint;
    if (!fingerprint) { setError('当前重复组缺少指纹，请重新处理后再保存决策。'); return; }
    setDecisions((old) => [...old.filter((item) => item.groupId !== value.groupId), { ...value, groupFingerprint: fingerprint }]);
  };
  const save = async () => { try { await saveDedupeDecisions(dir, decisions); setError('已保存去重决策；重新处理时会应用。'); } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); } };

  return <div className="page">
    <h2>🔄 重复书源决策中心</h2>
    <p className="empty-hint">人工决策优先于自动建议，但不能恢复已被前置过滤的书源。分数相同按校验状态、风险和原始索引稳定排序。</p>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}><input value={dir} onChange={(event) => setDir(event.target.value)} placeholder={activeDir || '结果目录'} /><button onClick={load} disabled={!dir || loading}>{loading ? '加载中...' : '加载'}</button><button onClick={save} disabled={!dir}>保存决策</button>{activeDir && activeDir !== dir && <button onClick={() => setDir(activeDir)}>使用当前结果</button>}</div>
    <label><input type="checkbox" checked={stars} onChange={(event) => setStars(event.target.checked)} /> 星级预览（实际导出请在处理页开启“质量星级”）</label>
    {error && <div className="error">{error}</div>}
    {!dir && <div className="empty-hint">请先运行处理并选择结果目录。</div>}
    {groups.map((group) => {
      const members = [group.keptIndex, ...(group.removedIndices || [])];
      const decision = decisions.find((item) => item.groupId === group.groupId);
      const retained = decision?.retainedIndices || [group.keptIndex];
      const rankedRetained = retained
        .map((index) => sources.find((source) => source.index === index))
        .filter((source): source is SourceAnalysisItem => Boolean(source && source.preFilterKept !== false && source.validationStatus !== 'STRUCTURE_INVALID'))
        .sort(compareQualityRank);
      const starsFor = (index: number) => {
        const rank = rankedRetained.findIndex((source) => source.index === index);
        return !stars || rankedRetained.length < 2 || rank < 0 ? '' : '★'.repeat(Math.max(0, Math.min(3, rankedRetained.length - 1) - rank));
      };
      return <div key={group.groupId} className="result-item" style={{ marginTop: 12 }}><div><strong>历史重复组 #{group.groupId}</strong> <RiskBadge level={group.reason.includes('RISK') ? 'high' : 'low'} /></div><div>匹配依据：已保存的历史重复记录 · 成员 {members.length} · 当前保留 {retained.length}</div><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}><button onClick={() => setDecision({ groupId: group.groupId, retainedIndices: [group.keptIndex], reason: '接受系统推荐最佳成员' })}>仅保留最佳</button><button onClick={() => setDecision({ groupId: group.groupId, retainedIndices: members, reason: '人工全部保留' })}>全部保留</button><button onClick={() => setDecision({ groupId: group.groupId, retainedIndices: members, notDuplicate: true, reason: '人工标记为不是重复' })}>标记不是重复</button><button onClick={() => setDecision({ groupId: group.groupId, retainedIndices: [group.keptIndex], reason: '恢复系统建议' })}>恢复系统建议</button></div><table><thead><tr><th>成员</th><th>系统状态</th><th>人工保留</th><th>星级预览</th></tr></thead><tbody>{members.map((index) => <tr key={index}><td>index {index} {index === group.keptIndex ? '（推荐最佳）' : ''}</td><td>{index === group.keptIndex ? '保留' : '自动移除'}</td><td><input type="checkbox" checked={retained.includes(index)} onChange={(event) => setDecision({ groupId: group.groupId, retainedIndices: event.target.checked ? [...retained, index].sort((a, b) => a - b) : retained.filter((item) => item !== index), reason: '人工选择重复组成员' })} /></td><td>{starsFor(index)}</td></tr>)}</tbody></table>{group.fieldDiffSummaries?.map((diff: FieldDiffSummary, index: number) => <div key={index}>类型冲突：{diff.typeConflict ? '是' : '否'}；分类冲突：{diff.categoryConflict ? '是' : '否'}；{diff.whyKept}</div>)}</div>;
    })}
  </div>;
}

function compareQualityRank(a: SourceAnalysisItem, b: SourceAnalysisItem): number {
  return b.score - a.score
    || validationRank(b) - validationRank(a)
    || searchRank(b) - searchRank(a)
    || contentRank(b) - contentRank(a)
    || a.risks.length - b.risks.length
    || ruleCompleteness(b) - ruleCompleteness(a)
    || a.index - b.index;
}

function validationRank(source: SourceAnalysisItem): number { return source.validationStatus === 'STRUCTURE_OK' ? 2 : source.validationStatus === 'STRUCTURE_WARN' ? 1 : 0; }
function searchRank(source: SourceAnalysisItem): number { return source.searchStatus === 'SEARCH_PARSE_OK' || source.searchStatus === 'SEARCH_RULE_LIKELY_OK' ? 1 : 0; }
function contentRank(source: SourceAnalysisItem): number { return (source as SourceAnalysisItem & { ruleVerifyContentStatus?: string }).ruleVerifyContentStatus === 'PASS' ? 1 : 0; }
function ruleCompleteness(source: SourceAnalysisItem): number { return Object.values(source.scoreBreakdown).filter((value) => value > 0).length; }
