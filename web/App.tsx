import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { healthCheck } from './lib/api-client';
import { AppProvider, useAppStore } from './store/AppContext';
import { parsePageHash, navigate, type Page } from './router';
import DashboardPage from './pages/DashboardPage';
import UploadPage from './pages/UploadPage';
import InspectPage from './pages/InspectPage';
import ProcessPage from './pages/ProcessPage';
import ResultsPage from './pages/ResultsPage';
import SourcesPage from './pages/SourcesPage';
import DuplicatesPage from './pages/DuplicatesPage';
import NameCleaningPage from './pages/NameCleaningPage';
import UrlNormalizationPage from './pages/UrlNormalizationPage';
import ConsistencyPage from './pages/ConsistencyPage';
import AuditCenter from './AuditCenter';
import DebugPage from './pages/DebugPage';

interface NavItem { page: Page; label: string; icon: string }
interface NavGroup { label: string; items: NavItem[] }

const NAV_GROUPS: NavGroup[] = [
  { label: '首页', items: [
    { page: 'dashboard', label: '首页', icon: '🏠' },
  ]},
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

function ErrorBoundary({ children }: { children: ReactNode }) {
  const [error, setError] = useState<Error | null>(null);

  // React 18: catch unhandled errors in this subtree via error event
  useEffect(() => {
    const handle = (e: ErrorEvent) => {
      setError(e.error ?? new Error(e.message));
      console.error('Legado Source Toolkit — page error:', e.error);
    };
    window.addEventListener('error', handle);
    return () => window.removeEventListener('error', handle);
  }, []);

  if (error) {
    return (
      <div style={{ padding: '2.5rem', fontFamily: 'system-ui, sans-serif', maxWidth: 600, margin: '2rem auto' }}>
        <h1 style={{ marginBottom: '0.75rem' }}>⚠️ 页面加载异常</h1>
        <p style={{ color: '#b91c1c', marginBottom: '1rem' }}>{error.message}</p>
        <button onClick={() => { setError(null); window.location.reload(); }} style={{ padding: '0.5rem 1.2rem', cursor: 'pointer' }}>重新加载</button>
      </div>
    );
  }
  return <>{children}</>;
}

function App() {
  const [currentPage, setCurrentPage] = useState<Page>(() => parsePageHash(window.location.hash));
  const [backendStatus, setBackendStatus] = useState<'checking'|'online'|'offline'>('checking');

  useEffect(() => {
    healthCheck().then(() => setBackendStatus('online')).catch(() => setBackendStatus('offline'));
  }, []);

  // Sync page state from hash changes (back/forward, direct URL entry)
  useEffect(() => {
    const onHashChange = () => {
      setCurrentPage(parsePageHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Unified navigate: update hash + state
  const nav = useCallback((page: Page) => {
    navigate(page);
    setCurrentPage(page);
  }, []);

  const store = useAppStore();

  return (
    <div className="app">
      <nav className="sidebar">
        <h1>📖 LS-Toolkit</h1>
        <div className="backend-status">
          <span className={`dot ${backendStatus}`}></span>
          {backendStatus === 'checking' ? '检查中...' : backendStatus === 'online' ? 'API 在线' : 'API 离线'}
        </div>
        {NAV_GROUPS.map(group => (
          <div key={group.label} className="nav-group">
            <div className="nav-group-label">{group.label}</div>
            {group.items.map(item => (
              <button
                key={item.page}
                className={currentPage === item.page ? 'active' : ''}
                onClick={() => nav(item.page)}
                aria-current={currentPage === item.page ? 'page' : undefined}
              >
                {item.icon} {item.label}
              </button>
            ))}
          </div>
        ))}
        <div style={{ marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--border, #333)' }}>
          <button style={{ fontSize: '0.75rem', opacity: 0.6, background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', padding: '4px 8px' }}
            onClick={store.resetSession}>🗑 重置状态</button>
        </div>
      </nav>
      <main className="content">
        {currentPage === 'dashboard' && <DashboardPage onNavigate={nav} />}
        {currentPage === 'upload' && <UploadPage />}
        {currentPage === 'inspect' && <InspectPage />}
        {currentPage === 'process' && <ProcessPage onNavigate={nav} />}
        {currentPage === 'results' && <ResultsPage />}
        {currentPage === 'sources' && <SourcesPage />}
        {currentPage === 'duplicates' && <DuplicatesPage />}
        {currentPage === 'namecleaning' && <NameCleaningPage />}
        {currentPage === 'urlnormalization' && <UrlNormalizationPage />}
        {currentPage === 'consistency' && <ConsistencyPage />}
        {currentPage === 'audit' && <AuditCenter />}
        {currentPage === 'debug' && <DebugPage />}
      </main>
    </div>
  );
}

export default function AppWithBoundary() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <App />
      </AppProvider>
    </ErrorBoundary>
  );
}
