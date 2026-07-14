import type {
  HealthData, InspectData, JobStatus, ProcessFormOptions,
  ProcessSummary, ConsistencyReport, IssuesData, SourceAnalysisItem,
  UploadResult, UploadPreview, ResultsListEntry, FetchUrlsResponse,
} from './api-types';

const API_BASE = '/api';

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
  const res = await fetch(`${API_BASE}${url}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    ...(options?.body instanceof FormData ? { headers: undefined as unknown as Record<string,string> } : {}),
  });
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
export async function startProcess(inputPath: string, opts: Partial<ProcessFormOptions> = {}): Promise<{ jobId: string }> {
  return post('/process', { inputPath, ...opts });
}
export async function getJob(id: string): Promise<JobStatus> { return get(`/jobs/${id}`); }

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
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${API_BASE}/upload`, { method: 'POST', body: form });
  const payload = await parseApiResponse<UploadResult>(res);
  if (!payload.success) throw new Error(payload.error?.message);
  return payload.data as UploadResult;
}

// ── Results ──
export async function getResultsList(): Promise<{ outputs: ResultsListEntry[] }> { return get('/results'); }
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
