import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';
import type { ProcessSummary } from '../lib/api-types';
import { normalizeDisplayDir } from '../utils/dirs';
import {
  createDefaultSimpleProcessOptions,
  migrateLegacyProcessOptions,
  type SimpleProcessOptions,
} from '../../src/contracts/simple-process-options';

export type SourceKind = 'none' | 'local-upload' | 'local-path' | 'remote-batch';

export interface RemoteBatchSummary {
  inputCount: number;
  succeeded: number;
  failed: number;
  mergedSourceCount: number;
}

export interface UploadState {
  uploadId: string;
  filePath: string;
  fileName: string;
  fileSize: number;
  sourceCount?: number;
  uploaded: boolean;
  remoteUrls: string[];
  sourceKind: SourceKind;
  remoteBatchSummary?: RemoteBatchSummary;
}

export type ProcessOptionsState = SimpleProcessOptions;

export interface ProgressBlock {
  done: number;
  total: number;
  percent: number;
}

export interface ProcessTaskState {
  jobId: string;
  status: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';
  phase: string;
  completedPhases: string[];
  logs: string[];
  summary: ProcessSummary | null;
  resultDir: string;
  inputPath: string;
  totalProgress: number;
  phaseProgress: number;
  completedSources: number;
  totalSources: number | null;
  connProgress: ProgressBlock | null;
  searchProgress: ProgressBlock | null;
}

export interface AppState {
  upload: UploadState;
  processOptions: ProcessOptionsState;
  processOptionWarnings: string[];
  processTask: ProcessTaskState;
  activeResultDir: string;
  lastSuccessfulResultDir: string;
}

interface AppContextValue extends AppState {
  setUpload: (u: Partial<UploadState>) => void;
  setProcessOptions: (opts: Partial<ProcessOptionsState>) => void;
  setProcessTask: (task: Partial<ProcessTaskState>) => void;
  appendLog: (msg: string) => void;
  appendLogs: (msgs: string[]) => void;
  finishProcessTask: (summary: ProcessSummary) => void;
  failProcessTask: (error: string) => void;
  cancelProcessTask: (message?: string) => void;
  clearProcessTask: () => void;
  resetSession: () => void;
}

const defaultUpload: UploadState = {
  uploadId: '', filePath: '', fileName: '', fileSize: 0, uploaded: false, remoteUrls: [], sourceKind: 'none',
};
const defaultProcessTask: ProcessTaskState = {
  jobId: '', status: 'idle', phase: '', completedPhases: [], logs: [], summary: null, resultDir: '', inputPath: '',
  totalProgress: 0, phaseProgress: 0, completedSources: 0, totalSources: null, connProgress: null, searchProgress: null,
};

const LS_UPLOAD = 'lstk_upload';
const LS_OPTS = 'lstk_processOptions';
const LS_RESULTDIR = 'lstk_activeResultDir';
const LS_LASTRESULTDIR = 'lstk_lastResultDir';
const LS_PROCESS_TASK = 'lstk_processTask';

function loadJSON<T>(key: string, fallback: T): T {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}
function saveJSON(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota exceeded */ }
}

function initialState(): AppState {
  const rawUpload = loadJSON<Partial<UploadState>>(LS_UPLOAD, {});
  const upload: UploadState = { ...defaultUpload, ...rawUpload };
  if (typeof upload.filePath === 'string' && upload.filePath.startsWith('[批量获取]')) {
    upload.filePath = '';
    upload.uploaded = false;
  }
  if (upload.uploaded && !upload.uploadId) {
    upload.uploaded = false;
    upload.uploadId = '';
  }

  const rawOptions = loadJSON<unknown>(LS_OPTS, {});
  const migration = migrateLegacyProcessOptions(rawOptions, upload.fileName ? defaultResultName(upload.fileName) : '书源-整理结果');

  const activeResultDir = normalizeDisplayDir(loadJSON<string>(LS_RESULTDIR, '')) || '';
  const lastSuccessfulResultDir = normalizeDisplayDir(loadJSON<string>(LS_LASTRESULTDIR, '')) || '';

  return {
    upload,
    processOptions: migration.options,
    processOptionWarnings: migration.warnings,
    processTask: { ...defaultProcessTask, ...loadJSON<Partial<ProcessTaskState>>(LS_PROCESS_TASK, {}) },
    activeResultDir,
    lastSuccessfulResultDir,
  };
}

export function defaultResultName(fileName: string): string {
  const base = fileName.replace(/\.json$/i, '').trim() || '书源';
  return `${base}-整理结果`;
}

const AppContext = createContext<AppContextValue>(null as unknown as AppContextValue);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(initialState);

  const setStateAndPersist = useCallback((key: string, updater: (current: AppState) => Partial<AppState>) => {
    setState(current => {
      const patch = updater(current);
      if (key === LS_UPLOAD && patch.upload) saveJSON(LS_UPLOAD, patch.upload);
      if (key === LS_OPTS && patch.processOptions) saveJSON(LS_OPTS, patch.processOptions);
      if (key === LS_RESULTDIR && patch.activeResultDir !== undefined) saveJSON(LS_RESULTDIR, normalizeDisplayDir(patch.activeResultDir));
      if (key === LS_LASTRESULTDIR && patch.lastSuccessfulResultDir !== undefined) saveJSON(LS_LASTRESULTDIR, normalizeDisplayDir(patch.lastSuccessfulResultDir));
      return { ...current, ...patch };
    });
  }, []);

  const setUpload = useCallback((uploadPatch: Partial<UploadState>) => {
    setStateAndPersist(LS_UPLOAD, current => ({ upload: { ...current.upload, ...uploadPatch } }));
  }, [setStateAndPersist]);

  const setProcessOptions = useCallback((optionsPatch: Partial<ProcessOptionsState>) => {
    setStateAndPersist(LS_OPTS, current => ({ processOptions: { ...current.processOptions, ...optionsPatch } }));
  }, [setStateAndPersist]);

  const setProcessTask = useCallback((task: Partial<ProcessTaskState>) => {
    setState(current => {
      const processTask = { ...current.processTask, ...task };
      saveJSON(LS_PROCESS_TASK, processTask);
      return { ...current, processTask };
    });
  }, []);

  const appendLog = useCallback((message: string) => {
    setState(current => {
      const processTask = { ...current.processTask, logs: [...current.processTask.logs, message] };
      saveJSON(LS_PROCESS_TASK, processTask);
      return { ...current, processTask };
    });
  }, []);

  const appendLogs = useCallback((messages: string[]) => {
    setState(current => {
      const processTask = { ...current.processTask, logs: [...current.processTask.logs, ...messages] };
      saveJSON(LS_PROCESS_TASK, processTask);
      return { ...current, processTask };
    });
  }, []);

  const finishProcessTask = useCallback((summary: ProcessSummary) => {
    setState(current => {
      const resultDir = normalizeDisplayDir(current.processTask.resultDir || '');
      saveJSON(LS_RESULTDIR, resultDir);
      saveJSON(LS_LASTRESULTDIR, resultDir);
      const next = {
        ...current,
        processTask: {
          ...current.processTask,
          // The API progress snapshot already proved that all artifacts committed before this terminal transition.
          status: 'completed' as const, summary, phase: '',
          logs: current.processTask.logs.length > 0 ? current.processTask.logs : ['✅ 处理完成'],
        },
        activeResultDir: resultDir || current.activeResultDir,
        lastSuccessfulResultDir: resultDir || current.lastSuccessfulResultDir,
      };
      saveJSON(LS_PROCESS_TASK, next.processTask);
      return next;
    });
  }, []);

  const failProcessTask = useCallback((error: string) => {
    setState(current => {
      const processTask = { ...current.processTask, status: 'failed' as const, logs: [...current.processTask.logs, `❌ 失败: ${error}`] };
      saveJSON(LS_PROCESS_TASK, processTask);
      return { ...current, processTask };
    });
  }, []);

  const cancelProcessTask = useCallback((message = '任务已取消') => {
    setState(current => {
      const processTask = { ...current.processTask, status: 'cancelled' as const, logs: [...current.processTask.logs, `⚪ ${message}`] };
      saveJSON(LS_PROCESS_TASK, processTask);
      return { ...current, processTask };
    });
  }, []);

  const clearProcessTask = useCallback(() => {
    localStorage.removeItem(LS_PROCESS_TASK);
    setState(current => ({ ...current, processTask: { ...defaultProcessTask } }));
  }, []);

  const resetSession = useCallback(() => {
    localStorage.removeItem(LS_UPLOAD);
    localStorage.removeItem(LS_OPTS);
    localStorage.removeItem(LS_RESULTDIR);
    localStorage.removeItem(LS_LASTRESULTDIR);
    localStorage.removeItem(LS_PROCESS_TASK);
    setState({
      upload: defaultUpload,
      processOptions: createDefaultSimpleProcessOptions('书源-整理结果'),
      processOptionWarnings: [],
      processTask: defaultProcessTask,
      activeResultDir: '',
      lastSuccessfulResultDir: '',
    });
  }, []);

  return (
    <AppContext.Provider value={{
      ...state,
      setUpload, setProcessOptions, setProcessTask,
      appendLog, appendLogs, finishProcessTask, failProcessTask, cancelProcessTask,
      clearProcessTask, resetSession,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useAppStore() {
  return useContext(AppContext);
}
