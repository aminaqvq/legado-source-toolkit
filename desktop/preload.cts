import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from './types.js';

const bridge: DesktopBridge = {
  getRuntimeConfig: () => ipcRenderer.invoke('lst:runtime-config'),
  selectSourceFile: () => ipcRenderer.invoke('lst:select-source-file'),
  selectWorkspace: () => ipcRenderer.invoke('lst:select-workspace'),
  openResultsDirectory: () => ipcRenderer.invoke('lst:open-results-directory'),
  getStatus: () => ipcRenderer.invoke('lst:status'),
};

contextBridge.exposeInMainWorld('lstDesktop', bridge);
