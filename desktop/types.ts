export { DESKTOP_TOKEN_HEADER } from '../src/shared/desktop-protocol.js';

export interface DesktopRuntimeConfig {
  apiToken: string;
  mode: 'desktop';
  version: string;
  workspace: string;
}

export interface DesktopStatus {
  version: string;
  workspace: string;
  dataRoot: string;
  mode: 'desktop';
}

export interface DesktopBridge {
  getRuntimeConfig(): Promise<DesktopRuntimeConfig>;
  selectSourceFile(): Promise<{ path: string; name: string; size: number } | null>;
  selectWorkspace(): Promise<string | null>;
  openResultsDirectory(): Promise<boolean>;
  getStatus(): Promise<DesktopStatus>;
}
