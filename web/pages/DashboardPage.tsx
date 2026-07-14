import { useState, useEffect } from 'react';
import { healthCheck, getResultsList } from '../lib/api-client';
import StatCard from '../components/StatCard';
import type { ResultsListEntry } from '../lib/api-types';
import type { Page } from '../router';

interface Props { onNavigate: (page: Page) => void; }

interface QuickItem { page: Page; label: string; icon: string }

const GROUPS: { label: string; items: QuickItem[] }[] = [
  { label: '处理流水线', items: [
    { page: 'upload',   label: '上传书源', icon: '📤' },
    { page: 'inspect',  label: '概览审查', icon: '🔍' },
    { page: 'process',  label: '处理运行', icon: '⚡' },
    { page: 'results',  label: '结果查看', icon: '📊' },
  ]},
  { label: '清洗与校验', items: [
    { page: 'namecleaning',    label: '名称清洗',    icon: '🏷️' },
    { page: 'urlnormalization', label: 'URL 规范化', icon: '🔗' },
    { page: 'duplicates',      label: '去重风险',    icon: '🔄' },
    { page: 'consistency',     label: '验收中心',    icon: '✅' },
  ]},
  { label: '审计与浏览', items: [
    { page: 'sources', label: '书源列表', icon: '📋' },
    { page: 'audit',   label: '审计中心', icon: '📋' },
  ]},
  { label: '工具', items: [
    { page: 'debug', label: '单源调试', icon: '🐛' },
  ]},
];
export default function DashboardPage({ onNavigate }: Props) {
  const [apiStatus, setApiStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [recent, setRecent] = useState<ResultsListEntry[]>([]);

  useEffect(() => {
    healthCheck().then(() => setApiStatus('online')).catch(() => setApiStatus('offline'));
    getResultsList().then(r => setRecent(r.outputs || [])).catch(() => {});
  }, []);

  const latest = recent[0];

  return (
    <div className="dashboard-page">
      <div className="hero">
        <h1>📖 Legado Source Toolkit</h1>
        <p className="subtitle">开源阅读书源 JSON 的本地清洗、校验、分类、去重、评分工具集</p>
        <div className="api-badge">
          <span className={`dot ${apiStatus}`}></span>
          API: {apiStatus === 'checking' ? '检查中...' : apiStatus === 'online' ? '在线' : '离线'}
        </div>
      </div>

      <div className="quick-action-sections">
        {GROUPS.map(g => (
          <div key={g.label} className="quick-action-group">
            <h4 className="quick-action-group-label">{g.label}</h4>
            <div className="quick-actions">
              {g.items.map(item => (
                <button key={item.page} className="action-card" onClick={() => onNavigate(item.page)}>
                  {item.icon} {item.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {latest?.summary && (
        <div className="recent-section">
          <h3>最近处理结果 — {latest.name}</h3>
          <div className="summary-cards">
            <StatCard label="输入总数" value={(latest.summary as any).input?.total ?? '-'} color="gray" />
            <StatCard label="输出总数" value={(latest.summary as any).output?.total ?? '-'} color="green" />
            <StatCard label="去重移除" value={(latest.summary as any).removed?.duplicateCount ?? 0} color="yellow" />
            <StatCard label="不可用排除" value={(latest.summary as any).removed?.unavailableCount ?? 0} color="orange" />
            <StatCard label="结构无效" value={(latest.summary as any).validation?.invalidCount ?? 0} color="red" />
          </div>
        </div>
      )}

      <div className="info-box">
        <strong>⚠️ 安全提醒</strong>
        <ul>
          <li>本工具不执行书源中的任何 JavaScript 代码</li>
          <li>所有操作均在本地完成，不上传数据</li>
          <li>在线校验仅发送简单 HTTP 请求</li>
          <li>GUI 仅监听 127.0.0.1，不暴露公网</li>
        </ul>
      </div>
    </div>
  );
}
