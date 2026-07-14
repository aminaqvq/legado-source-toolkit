import { useState } from 'react';
import FilePicker from '../components/FilePicker';
import { inspect, previewUpload, fetchUrls } from '../lib/api-client';
import { useAppStore } from '../store/AppContext';
import type { InspectData, UploadPreview, FetchUrlsResponse } from '../lib/api-types';

export default function UploadPage() {
  const store = useAppStore();
  const { upload, setUpload } = store;
  const inputPath = upload.filePath || '';
  const setInputPath = (path: string) => setUpload({ filePath: path, uploaded: true, sourceKind: 'local-path' });

  const [data, setData] = useState<InspectData | null>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<UploadPreview | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState('');

  // ── New state for batch fetch results ──
  const [fetchResult, setFetchResult] = useState<FetchUrlsResponse | null>(null);
  const [fetching, setFetching] = useState(false);

  const handleInspect = async (path: string) => {
    if (!path) return;
    setError(''); setFetchResult(null); setInspecting(true);
    try {
      const d = await inspect(path);
      setData(d);
      setUpload({ filePath: path, uploaded: true, sourceKind: 'local-path' });
    } catch (e: any) { setError(e.message); }
    finally { setInspecting(false); }
  };

  const handleRemoteInspect = async () => {
    // Split only by newline — NOT by comma
    const urls = remoteUrl.split('\n').map(s => s.trim()).filter(s => s.length > 0);
    if (urls.length === 0) { setError('请至少输入一个有效的 HTTP/HTTPS 链接'); return; }
    setError(''); setFetchResult(null); setFetching(true);
    // Store ALL URLs for later display in the processing pipeline
    setUpload({ remoteUrls: urls });
    try {
      const result = await fetchUrls({ urls });
      setFetchResult(result);
      setData(null);

      if (result.inputArtifact) {
        // Remote batch succeeded — persist the artifact reference
        setUpload({
          sourceKind: 'remote-batch',
          uploadId: result.inputArtifact.uploadId,
          filePath: result.inputArtifact.path,
          fileName: result.inputArtifact.name,
          fileSize: result.inputArtifact.size,
          uploaded: true,
          remoteUrls: result.items
            .filter(item => item.success)
            .map(item => item.requestedUrl),
          remoteBatchSummary: {
            inputCount: result.summary.inputCount,
            succeeded: result.summary.succeeded,
            failed: result.summary.failed,
            mergedSourceCount: result.summary.mergedSourceCount,
          },
        });
      } else if (result.summary.succeeded > 0) {
        // Should not happen — inputArtifact should exist when succeeded > 0
        // Fallback: keep remoteUrls for display, but DON'T set a fake filePath
        setUpload({ sourceKind: 'remote-batch', uploaded: false });
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setFetching(false);
    }
  };

  const loadPreview = async () => {
    if (!upload.uploadId) {
      setError('上传记录缺少 uploadId，请重新上传');
      return;
    }
    setError(''); setPreviewing(true);
    try {
      const p = await previewUpload(upload.uploadId, 5);
      setPreview(p);
    } catch (e: any) { setError(e.message); }
    finally { setPreviewing(false); }
  };

  // ── Derived values ──
  const showSummaryCards = data || (fetchResult && fetchResult.summary.mergedSourceCount > 0);
  const summaryData: InspectData | null = data || (fetchResult ? {
    total: fetchResult.summary.mergedSourceCount,
    typeCounts: {},
    topGroups: {},
    duplicateHostCount: 0,
    nonHttpCount: 0,
    complexJsCount: 0,
    emojiCount: 0,
  } : null);

  // Display the remote batch info inline (separate from filePath)
  const hasBatchArtifact = upload.sourceKind === 'remote-batch' && upload.filePath && upload.filePath.startsWith('uploads/');

  return (
    <div className="page">
      <h2>📤 上传书源</h2>
      <FilePicker value={inputPath} onChange={setInputPath} onInspect={setData}
        onUpload={(res) => setUpload({
          uploadId: res.uploadId, filePath: res.path, fileName: res.name,
          fileSize: res.size, uploaded: true, sourceKind: 'local-upload',
          remoteUrls: [], remoteBatchSummary: undefined,
        })} />

      {upload.uploaded && upload.fileName && (
        <div style={{ marginTop: 8, fontSize: '0.9rem', color: '#2e7d32' }}>
          📄 当前文件: {upload.fileName} ({formatSize(upload.fileSize)})
          {!upload.uploadId && (
            <span style={{ color: '#c5221f', marginLeft: 8, fontSize: '0.8rem' }}>
              ⚠️ 缺少 uploadId，请重新上传
            </span>
          )}
          {hasBatchArtifact && (
            <span style={{ marginLeft: 8, fontSize: '0.8rem', color: '#666' }}>
              — {upload.filePath}
            </span>
          )}
        </div>
      )}
      {upload.remoteBatchSummary && (
        <div style={{ marginTop: 4, fontSize: '0.8rem', color: '#555', padding: '4px 8px', background: '#e8f5e9', borderRadius: 4, display: 'inline-block' }}>
          📦 批量获取: {upload.remoteBatchSummary.succeeded} 个成功 / {upload.remoteBatchSummary.failed} 个失败
          &nbsp;(融合后 {upload.remoteBatchSummary.mergedSourceCount} 个书源)
        </div>
      )}
      {upload.filePath && !upload.uploaded && upload.sourceKind !== 'remote-batch' && (
        <div style={{ marginTop: 8, fontSize: '0.85rem', color: '#666' }}>
          📁 路径: {upload.filePath}
        </div>
      )}
      {!inputPath && !fetchResult && !hasBatchArtifact && (
        <div className="empty-hint" style={{ marginTop: 12, color: '#888', fontSize: '0.85rem' }}>
          ℹ️ 尚未选择文件。请拖拽 JSON 文件到上方区域，点击"选择文件"上传，或在下方输入远程链接。
        </div>
      )}

      <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
        <button onClick={() => handleInspect(inputPath)} disabled={!inputPath || inspecting || fetching}>
          {inspecting ? '检查中...' : '审查文件'}
        </button>
        <button onClick={loadPreview} disabled={!upload.uploadId || previewing}>
          {previewing ? '加载中...' : '预览前 5 条'}
        </button>
      </div>

      {/* ── Remote URL input ── */}
      <div style={{ marginTop: 16, padding: 12, background: '#f0f4ff', borderRadius: 6 }}>
        <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: 6 }}>🔗 远程链接（支持多个 URL 融合）</div>
        <textarea
          value={remoteUrl}
          onChange={e => setRemoteUrl(e.target.value)}
          placeholder={`粘贴远程 JSON 链接，每行一个:\nhttps://gcore.jsdelivr.net/gh/user/repo/sources.json`}
          rows={3}
          style={{ width: '100%', padding: 8, borderRadius: 4, border: '1px solid #ccc', fontSize: '0.82rem', fontFamily: 'monospace', resize: 'vertical' }}
          disabled={fetching}
        />
        <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center' }}>
          <button onClick={handleRemoteInspect} disabled={!remoteUrl.trim() || fetching} style={{ fontSize: '0.8rem' }}>
            {fetching ? '获取中...' : '获取远程链接'}
          </button>
          <span style={{ fontSize: '0.75rem', color: '#888' }}>
            支持多个链接，每行一个；成功获取的书源将自动融合。
          </span>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      {/* ── Batch fetch results: URL-level table ── */}
      {fetchResult && fetchResult.items.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h3>📋 URL 获取结果</h3>

          {fetchResult.partialSuccess && (
            <div style={{ padding: '6px 10px', background: '#fff3cd', borderRadius: 4, marginBottom: 8, fontSize: '0.85rem', fontWeight: 600 }}>
              ⚠️ 部分成功 — {fetchResult.summary.succeeded} 个 URL 成功，{fetchResult.summary.failed} 个 URL 失败
            </div>
          )}

          {fetchResult.summary.succeeded === 0 && fetchResult.summary.attempted > 0 && (
            <div style={{ padding: '6px 10px', background: '#f8d7da', borderRadius: 4, marginBottom: 8, fontSize: '0.85rem', fontWeight: 600 }}>
              ❌ 全部失败 — {fetchResult.summary.failed} 个 URL 均未能获取书源
            </div>
          )}

          {/* ── Summary stats ── */}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 10, fontSize: '0.82rem' }}>
            <span>📥 输入: <strong>{fetchResult.summary.inputCount}</strong></span>
            <span>🔁 去重后: <strong>{fetchResult.summary.uniqueCount}</strong></span>
            <span>📤 已尝试: <strong>{fetchResult.summary.attempted}</strong></span>
            <span style={{ color: '#2e7d32' }}>✅ 成功: <strong>{fetchResult.summary.succeeded}</strong></span>
            <span style={{ color: '#c5221f' }}>❌ 失败: <strong>{fetchResult.summary.failed}</strong></span>
            <span>📦 融合书源: <strong>{fetchResult.summary.mergedSourceCount}</strong></span>
          </div>

          {/* ── URL result table ── */}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ fontSize: '0.78rem', width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: '#f5f5f5' }}>
                  <th style={{ padding: '4px 6px', textAlign: 'left', whiteSpace: 'nowrap' }}>原始 URL</th>
                  <th style={{ padding: '4px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>状态</th>
                  <th style={{ padding: '4px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>重定向</th>
                  <th style={{ padding: '4px 6px', textAlign: 'left', whiteSpace: 'nowrap' }}>最终 URL</th>
                  <th style={{ padding: '4px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>书源数</th>
                  <th style={{ padding: '4px 6px', textAlign: 'left', whiteSpace: 'nowrap' }}>错误</th>
                </tr>
              </thead>
              <tbody>
                {fetchResult.items.map((item, i) => (
                  <tr key={i} style={{ borderBottom: '1px solid #eee' }}>
                    <td style={{ padding: '4px 6px', maxWidth: 250, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.requestedUrl}>
                      {item.requestedUrl}
                    </td>
                    <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                      {item.success ? <span style={{ color: '#2e7d32' }}>✅ 成功</span> : <span style={{ color: '#c5221f' }}>❌ 失败</span>}
                    </td>
                    <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                      {item.redirected ? `是(${item.redirectCount})` : '否'}
                    </td>
                    <td style={{ padding: '4px 6px', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.resolvedUrl}>
                      {item.resolvedUrl || '-'}
                    </td>
                    <td style={{ padding: '4px 6px', textAlign: 'center' }}>
                      {item.success ? item.sourceCount : '-'}
                    </td>
                    <td style={{ padding: '4px 6px', maxWidth: 250, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: item.error ? '#c5221f' : '#888' }} title={item.error}>
                      {item.error || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ── Conflicts ── */}
          {fetchResult.conflicts.length > 0 && (
            <details style={{ marginTop: 8, fontSize: '0.8rem' }}>
              <summary style={{ cursor: 'pointer', color: '#856404' }}>
                ⚠️ {fetchResult.conflicts.length} 个去重冲突
              </summary>
              <div style={{ marginTop: 4, maxHeight: 200, overflowY: 'auto' }}>
                {fetchResult.conflicts.slice(0, 20).map((c, i) => (
                  <div key={i} style={{ padding: '3px 0', borderBottom: '1px solid #f0f0f0' }}>
                    <code>{c.dedupKey}</code>: 保留 <strong>{c.keptName}</strong>，移除 <strong>{c.removedName}</strong>
                    {c.fieldDiffs.length > 0 && <span style={{ color: '#888' }}> (差异: {c.fieldDiffs.join(', ')})</span>}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* ── File overview cards (local file inspect OR batch fetch success) ── */}
      {showSummaryCards && (
        <div className="inspect-results" style={{ marginTop: 16 }}>
          <h3>文件概况</h3>
          <div className="summary-cards">
            <div className="card"><strong>{summaryData!.total}</strong><span>总书源数</span></div>
            {data && (
              <>
                <div className="card"><strong>{data.duplicateHostCount}</strong><span>重复 Host</span></div>
                <div className="card"><strong>{data.nonHttpCount}</strong><span>非 HTTP</span></div>
                <div className="card"><strong>{data.complexJsCount}</strong><span>复杂 JS</span></div>
                <div className="card"><strong>{data.emojiCount}</strong><span>含 Emoji</span></div>
              </>
            )}
            {fetchResult && !data && fetchResult.summary.mergedSourceCount > 0 && (
              <div className="card" style={{ background: '#e6f4ea' }}>
                <strong>✅ {fetchResult.summary.mergedSourceCount}</strong>
                <span>融合后书源</span>
              </div>
            )}
          </div>
        </div>
      )}

      {preview && (
        <div style={{ marginTop: 16 }}>
          <h3>前 {preview.preview.length} 条预览（共 {preview.count} 条）</h3>
          <table><thead><tr><th>#</th><th>名称</th><th>URL</th><th>Type</th><th>Group</th></tr></thead><tbody>
            {preview.preview.map((s: any, i: number) => (
              <tr key={i}><td>{i + 1}</td><td>{s.bookSourceName}</td><td style={{maxWidth:200,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{s.bookSourceUrl}</td><td>{s.bookSourceType}</td><td>{s.bookSourceGroup}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
    </div>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024*1024) return `${(bytes/1024).toFixed(1)}KB`;
  return `${(bytes/(1024*1024)).toFixed(1)}MB`;
}
