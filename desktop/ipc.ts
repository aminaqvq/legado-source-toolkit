import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { DesktopPaths } from './paths.js';
import { isJsonFile } from './paths.js';
import type { DesktopRuntimeConfig, DesktopStatus } from './types.js';

export function registerDesktopIpc(window: BrowserWindow, paths: DesktopPaths, runtime: DesktopRuntimeConfig, origin: string): void {
  const assertSender = (event: IpcMainInvokeEvent) => {
    const senderUrl = event.senderFrame?.url;
    if (!senderUrl || new URL(senderUrl).origin !== origin) throw new Error('不受信任的 IPC 调用来源');
  };

  ipcMain.handle('lst:runtime-config', (event) => { assertSender(event); return runtime; });
  ipcMain.handle('lst:status', (event): DesktopStatus => {
    assertSender(event);
    return { version: runtime.version, workspace: paths.workspace, dataRoot: paths.dataRoot, mode: 'desktop' };
  });
  ipcMain.handle('lst:select-source-file', async (event) => {
    assertSender(event);
    const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const source = result.filePaths[0];
    if (!isJsonFile(source)) throw new Error('只允许选择 JSON 文件');
    const stat = await fs.promises.stat(source);
    if (!stat.isFile() || stat.size > 50 * 1024 * 1024) throw new Error('文件无效或超过 50MB 限制');
    const storedName = `${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
    const destination = path.join(paths.uploadsDir, storedName);
    await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
    // Renderer receives only a workspace-relative artifact reference, never a system path.
    return { path: `uploads/${storedName}`, name: path.basename(source), size: stat.size };
  });
  ipcMain.handle('lst:select-workspace', async (event) => {
    assertSender(event);
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle('lst:open-results-directory', async (event) => {
    assertSender(event);
    return (await shell.openPath(paths.resultsDir)) === '';
  });
}
