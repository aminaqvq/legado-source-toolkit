import type {
  HealthData, InspectData, JobStatus, ProcessFormOptions, SimpleProcessRequest,
  ProcessSummary, ConsistencyReport, IssuesData, SourceAnalysisItem,
  UploadResult, UploadPreview, ResultsListEntry, FetchUrlsResponse,
} from './api-types';

const API_BASE = '/api';
const desktopBridge = window.lstDesktop;
let desktopToken: string | undefined;
// The token is held only in module memory after preload returns it; it is never persisted.
const desktopReady = desktopBridge
  ? desktopBridge.getRuntimeConfig().then((config) => { desktopToken = config.apiToken; })
  : Promise.resolve();

// ── Safe API response parser ──

export class ApiResponseError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiResponseError';
  }
}

async function parseApiResponse<T>(response: Response): Promise<{ success: boolean; data?: T; error?: { code?: string; message?: string } }> {
  const contentType = response.headers.get('content-type') ?? '';
  const raw = await response.text();
  const byteLength = new TextEncoder().encode(raw).byteLength;

  if (!raw.trim()) {
    throw new ApiResponseError(
      `API 返回空响应：HTTP ${response.status}`,
      'EMPTY_API_RESPONSE',
      response.status,
      { url: response.url, contentType, byteLength },
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch (cause) {
    throw new ApiResponseError(
      `API 返回的 JSON 无效或被截断：HTTP ${response.status}`,
      'INVALID_API_JSON',
      response.status,
      {
        url: response.url,
        contentType,
        byteLength,
        preview: raw.slice(0, 300),
        cause: cause instanceof Error ? cause.message : String(cause),
      },
    );
  }

  if (!response.ok) {
    const apiError =
      typeof payload === 'object' && payload !== null && 'error' in payload
        ? (payload as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new ApiResponseError(
      apiError?.message ?? `API 请求失败：HTTP ${response.status}`,
      apiError?.code ?? 'API_HTTP_ERROR',
      response.status,
      { url: response.url, contentType },
    );
  }

  return payload as { success: boolean; data?: T; error?: { code?: string; message?: string } };
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  await desktopReady;
  const headers = new Headers(options?.headers);
  if (!(options?.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  // Desktop development uses Vite's 5173 proxy; production sends the in-memory header.
  if (desktopToken && window.location.port !== '5173') headers.set('x-lst-desktop-token', desktopToken);
  const res = await fetch(`${API_BASE}${url}`, { ...options, headers });
  const payload = await parseApiResponse<T>(res);
  if (!payload.success) throw new Error(payload.error?.message || '请求失败');
  return payload.data as T;
}

async function get<T>(url: string): Promise<T> {
  return request<T>(url);
}

async function post<T>(url: string, body?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    body: body ? JSON.stringify(body) : undefined,
  });
}
// ── Health ──
export async function healthCheck(): Promise<HealthData> { return get('/health'); }

// ── Inspect / Validate ──
export async function inspect(inputPath: string): Promise<InspectData> {
  return post('/inspect', { inputPath });
}
export async function validate(
  inputPath: string, online = false, concurrency = 16, timeout = 8000,
): Promise<{ total: number; ok: number; warn: number; invalid: number }> {
  return post('/validate', { inputPath, online, concurrency, timeout });
}

// ── Process ──
export async function startSimpleProcess(requestBody: SimpleProcessRequest): Promise<{ jobId: string }> {
  return post('/process', requestBody);
}

/** Legacy API entry point retained for advanced CLI-compatible clients. */
export async function startProcess(inputPath: string, opts: Partial<ProcessFormOptions> = {}): Promise<{ jobId: string }> {
  return post('/process', { inputPath, ...opts });
}
export async function getJob(id: string): Promise<JobStatus> { return get(`/jobs/${id}`); }
export async function cancelJob(id: string): Promise<JobStatus['progressSnapshot']> { return post(`/jobs/${encodeURIComponent(id)}/cancel`); }

// ── Fetch URLs ──
export async function fetchUrls(body: {
  urls: string[];
  concurrency?: number;
  timeout?: number;
}): Promise<FetchUrlsResponse> {
  return post('/fetch-urls', body);
}

// ── Upload ──
export async function uploadFile(file: File): Promise<UploadResult> {
  await desktopReady;
  const form = new FormData();
  form.append('file', file);
  const headers = new Headers();
  if (desktopToken && window.location.port !== '5173') headers.set('x-lst-desktop-token', desktopToken);
  const res = await fetch(`${API_BASE}/upload`, { method: 'POST', body: form, headers });
  const payload = await parseApiResponse<UploadResult>(res);
  if (!payload.success) throw new Error(payload.error?.message);
  return payload.data as UploadResult;
}

// ── Results ──
export async function getResultsList(): Promise<{ outputs: ResultsListEntry[] }> { return get('/results'); }
export async function getValidationSnapshot(jobId: string): Promise<{ sourceCount: number; createdAt: string; summary: { verified: number; complexUnverified: number; unknown: number; hardInvalid: number } }> {
  return get(`/jobs/${encodeURIComponent(jobId)}/validation-snapshot`);
}
export async function previewExportScope(jobId: string, outputScope: 'verified-only' | 'recommended' | 'maximum'): Promise<{ outputScope: string; exportCount: number; scopeExcludedCount: number; hardInvalidCount: number }> {
  return post(`/jobs/${encodeURIComponent(jobId)}/export-preview`, { outputScope });
}
export async function exportSnapshotScope(jobId: string, outputScope: 'verified-only' | 'recommended' | 'maximum'): Promise<{ outputScope: string; exportCount: number; file: string }> {
  return post(`/jobs/${encodeURIComponent(jobId)}/export`, { outputScope });
}
export interface ReexportProfileInput {
  profileName: string;
  resultName: string;
  outputScope: 'verified-only' | 'recommended' | 'maximum';
  dedupeMode: 'keep-all' | 'same-url-best' | 'comprehensive-best';
  nameMode: 'cautious' | 'standard' | 'pure';
  groupingMode: 'preserve' | 'auto';
  appendQualityStars: boolean;
  safeUrlRewrite: boolean;
}
export interface ReexportHistory {
  snapshot: { snapshotId: string; createdAt: string; sourceCount: number; summary: { verified: number; complexUnverified: number; unknown: number; hardInvalid: number } };
  profiles: Array<ReexportProfileInput & { profileId: string }>;
  exports: Array<{ exportId: string; createdAt: string; profile: ReexportProfileInput; summary: { finalOutputCount: number } }>;
}
export interface UrlRewriteSummary { enabled: boolean; candidates: number; verifiedSafe: number; applied: number; unchanged: number; rejectedRegression: number; rejectedSecurity: number; unknown: number; stale: number; }
export interface UrlRewriteAssessment { sourceId: string; originalUrl: string; candidateUrl?: string; status: string; verificationLevel: string; reason: string; reasonCode: string; checkedAt?: string; }
export async function getUrlRewriteSummary(dir: string): Promise<UrlRewriteSummary> { return get(`/results/${encodeURIComponent(dir)}/url-rewrite/summary`); }
export async function getUrlRewriteAssessment(dir: string, sourceId: string): Promise<UrlRewriteAssessment> { return get(`/results/${encodeURIComponent(dir)}/url-rewrite/assessments/${encodeURIComponent(sourceId)}`); }
export async function previewUrlRewrites(dir: string): Promise<{ summary: UrlRewriteSummary; assessments: UrlRewriteAssessment[] }> { return post(`/results/${encodeURIComponent(dir)}/url-rewrite/preview`, {}); }
export interface UrlRewriteJob { id: string; status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'; totalCandidates: number; completed: number; summary?: UrlRewriteSummary; error?: string; progressSnapshot?: import('./api-types').JobProgressSnapshot; }
export async function validateUrlRewrites(dir: string): Promise<{ jobId: string; status: UrlRewriteJob['status']; totalCandidates: number; completed: number }> { return post(`/results/${encodeURIComponent(dir)}/url-rewrite/validate`, {}); }
export async function getUrlRewriteJob(dir: string, jobId: string): Promise<UrlRewriteJob> { return get(`/results/${encodeURIComponent(dir)}/url-rewrite/jobs/${encodeURIComponent(jobId)}`); }
export async function cancelUrlRewriteJob(dir: string, jobId: string): Promise<{ jobId: string; status: string }> { return post(`/results/${encodeURIComponent(dir)}/url-rewrite/jobs/${encodeURIComponent(jobId)}/cancel`, {}); }
export async function getReexportHistory(dir: string): Promise<ReexportHistory> { return get(`/results/${encodeURIComponent(dir)}/reexports`); }
export async function previewReexport(dir: string, profile: ReexportProfileInput): Promise<{ counts: { selectedByScope: number; estimatedRemovedByDedupe: number; estimatedFinal: number }; warnings: string[] }> { return post(`/results/${encodeURIComponent(dir)}/reexport-preview`, { profile }); }
export async function createReexport(dir: string, profile: ReexportProfileInput): Promise<{ exportId: string; summary: { finalOutputCount: number }; progressSnapshot?: import('./api-types').JobProgressSnapshot }> { return post(`/results/${encodeURIComponent(dir)}/reexports`, { profile }); }
export type DedupeMode = ReexportProfileInput['dedupeMode'];
export type DedupeDecision = { type: 'automatic' } | { type: 'keep-selected'; sourceIds: string[] } | { type: 'keep-all' } | { type: 'not-duplicate' };
export interface DedupeGroupMember { sourceId: string; originalIndex: number; validationStatus: 'verified' | 'complex_unverified' | 'unknown' | 'hard_invalid'; score?: number; originalName: string; baseCleanName: string; originalUrl?: string; ruleCompleteness: number; riskCount: number; suggestedRank: number; finalKeep: boolean; manuallyOverridden: boolean; }
export interface DedupeGroup { groupId: string; confidence: 'high' | 'medium' | 'low'; evidence: Array<{ description: string }>; members: DedupeGroupMember[]; autoAction: 'keep-all' | 'keep-best' | 'review'; suggestedWinnerId?: string; userDecision: DedupeDecision; staleDecision: boolean; }
export interface DedupeSummary { candidateGroupCount: number; highConfidenceGroupCount: number; reviewGroupCount: number; lowConfidenceGroupCount: number; candidateMemberCount: number; estimatedRemovedCount: number; estimatedFinalCount: number; manualDecisionCount: number; staleDecisionCount: number; }
export async function getDedupeSummary(dir: string, outputScope: ReexportProfileInput['outputScope'], dedupeMode: DedupeMode): Promise<DedupeSummary> { return get(`/results/${encodeURIComponent(dir)}/dedupe-summary?outputScope=${outputScope}&dedupeMode=${dedupeMode}`); }
export async function getDedupeGroups(dir: string, outputScope: ReexportProfileInput['outputScope'], dedupeMode: DedupeMode): Promise<DedupeGroup[]> { return get(`/results/${encodeURIComponent(dir)}/dedupe-groups?outputScope=${outputScope}&dedupeMode=${dedupeMode}`); }
export async function saveDedupeGroupDecision(dir: string, groupId: string, payload: { outputScope: ReexportProfileInput['outputScope']; dedupeMode: DedupeMode; decision: DedupeDecision }) { return request<DedupeDecision>(`/results/${encodeURIComponent(dir)}/dedupe-groups/${encodeURIComponent(groupId)}/decision`, { method: 'PUT', body: JSON.stringify(payload) }); }
export async function clearDedupeGroupDecision(dir: string, groupId: string) { return request<{ groupId: string; decision: DedupeDecision }>(`/results/${encodeURIComponent(dir)}/dedupe-groups/${encodeURIComponent(groupId)}/decision`, { method: 'DELETE' }); }
export async function getResultDir(dir: string): Promise<{ dir: string; files: Record<string,unknown> }> {
  return get(`/results/${dir}`);
}

// ── Audit endpoints ──
export async function getSummary(outDir: string): Promise<ProcessSummary> {
  return get(`/results/summary?dir=${encodeURIComponent(outDir)}`);
}
export async function getConsistency(outDir: string): Promise<ConsistencyReport> {
  return get(`/results/consistency?dir=${encodeURIComponent(outDir)}`);
}
export async function getIssues(outDir: string): Promise<IssuesData> {
  return get(`/results/issues?dir=${encodeURIComponent(outDir)}`);
}
export async function getSourceDetail(index: number, outDir: string): Promise<SourceAnalysisItem> {
  return get(`/results/source/${index}?dir=${encodeURIComponent(outDir)}`);
}
export async function getNameDecisions(dir: string): Promise<Array<{ sourceIndex: number; selectedName: string; selectedMode: 'original' | 'cautious' | 'standard' | 'pure' | 'manual'; reason: string; sourceFingerprint: string }>> {
  return get(`/results/${encodeURIComponent(dir)}/name-decisions`);
}
export async function saveNameDecisions(dir: string, decisions: Array<{ sourceIndex: number; selectedName: string; selectedMode: 'original' | 'cautious' | 'standard' | 'pure' | 'manual'; reason: string; sourceFingerprint: string }>) {
  return post(`/results/${encodeURIComponent(dir)}/name-decisions`, decisions);
}
export async function getDedupeDecisions(dir: string): Promise<Array<{ groupId: number; retainedIndices: number[]; notDuplicate?: boolean; reason: string; groupFingerprint: string }>> {
  return get(`/results/${encodeURIComponent(dir)}/dedupe-decisions`);
}
export async function saveDedupeDecisions(dir: string, decisions: Array<{ groupId: number; retainedIndices: number[]; notDuplicate?: boolean; reason: string; groupFingerprint: string }>) {
  return post(`/results/${encodeURIComponent(dir)}/dedupe-decisions`, decisions);
}

// ── Upload preview ──
export async function previewUpload(uploadId: string, limit = 5): Promise<UploadPreview> {
  return get(`/uploads/preview?uploadId=${encodeURIComponent(uploadId)}&limit=${limit}`);
}

// ── Download ──
export function buildDownloadUrl(filePath: string): string {
  return `/api/download?file=${encodeURIComponent(filePath)}`;
}

// ── Aliases ──
export const apiHealth = healthCheck;
export const apiInspect = inspect;
export const apiValidate = validate;
export const apiProcess = startProcess;
export const apiGetJob = getJob;
export const apiGetResults = getResultsList;

// ── Debug ──
export async function debugSource(
  source: Record<string, unknown>,
  keyword?: string,
  timeout?: number,
): Promise<{
  sourceName: string; sourceUrl: string; allPassed: boolean;
  totalDuration: number; summary: string;
  stages: Array<{
    status: string; stage: string; url?: string;
    responseSize?: number; resultCount?: number;
    resultSample?: string; duration: number; error?: string; logs: string[];
  }>;
}> {
  return post('/debug', { source, keyword, timeout });
}

export async function debugSingleStage(
  source: Record<string, unknown>,
  stage: 'search' | 'bookInfo' | 'toc' | 'content',
  url?: string,
  keyword?: string,
  timeout?: number,
): Promise<{
  status: string; stage: string; url?: string;
  responseSize?: number; resultCount?: number;
  resultSample?: string; duration: number; error?: string; logs: string[];
}> {
  return post('/debug/stage', { source, stage, url, keyword, timeout });
}
