import type { DesktopBridge } from '../desktop/types.js';

declare global {
  interface Window {
    lstDesktop?: DesktopBridge;
    __lstDesktopToken?: string;
  }
}

export {};
