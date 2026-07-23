import { app, BrowserWindow, Menu } from 'electron';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/constants/version.js';
import { resolveDesktopPaths, resolveDesktopWebDistPath } from './paths.js';
import type { DesktopRuntimeServer } from './runtime-server.js';
import { registerDesktopIpc } from './ipc.js';
import { isTrustedAppUrl } from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = process.env.LST_DESKTOP_DEV === '1';
let mainWindow: BrowserWindow | null = null;
let runtime: DesktopRuntimeServer | null = null;

function desktopToken(): string {
  return randomBytes(32).toString('base64url');
}

async function createWindow(): Promise<void> {
  const paths = resolveDesktopPaths(app.getPath('userData'), app.getPath('documents'), process.execPath);
  const token = desktopToken();
  const webDistPath = resolveDesktopWebDistPath(app.getAppPath(), process.resourcesPath, isDev);
  const { startDesktopRuntime } = await import('./runtime-server.js');
  runtime = await startDesktopRuntime(token, webDistPath, paths.workspace, isDev ? 5178 : 0, !isDev);
  const origin = runtime.url;
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  mainWindow = window;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, target) => {
    if (!isTrustedAppUrl(target, origin)) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.webRequest.onHeadersReceived((details, callback) => callback({
    responseHeaders: {
      ...details.responseHeaders,
      'Content-Security-Policy': ["default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'"],
    },
  }));
  registerDesktopIpc(window, paths, { apiToken: token, mode: 'desktop', version: VERSION, workspace: paths.workspace }, isDev ? 'http://127.0.0.1:5173' : origin);
  const loadUrl = isDev ? 'http://127.0.0.1:5173' : origin;
  await window.loadURL(loadUrl);
  if (isDev) window.webContents.openDevTools({ mode: 'detach' });
  window.once('ready-to-show', () => window.show());
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    if (!isDev) Menu.setApplicationMenu(null);
    await createWindow();
  }).catch((error: unknown) => {
    console.error('Desktop startup failed:', error);
    app.quit();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { void runtime?.close(); });
}
