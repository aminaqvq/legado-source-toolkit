import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

export interface DesktopPaths {
  dataRoot: string;
  configDir: string;
  profilesDir: string;
  decisionsDir: string;
  logsDir: string;
  stateDir: string;
  workspace: string;
  uploadsDir: string;
  runsDir: string;
  resultsDir: string;
  exportsDir: string;
  backupsDir: string;
  tempRoot: string;
  portable: boolean;
}

function canWrite(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.lst-write-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export function resolveDesktopPaths(userData: string, documents: string, executablePath: string, workspaceOverride?: string): DesktopPaths {
  const portableRoot = path.join(path.dirname(executablePath), 'LegadoSourceToolkitData');
  const portable = process.env.LST_PORTABLE === '1' && canWrite(portableRoot);
  const dataRoot = portable ? portableRoot : path.join(userData, 'lst-app');
  const workspace = workspaceOverride || (portable ? path.join(dataRoot, 'workspace') : path.join(documents, 'Legado Source Toolkit'));
  const result: DesktopPaths = {
    dataRoot,
    configDir: path.join(dataRoot, 'config'),
    profilesDir: path.join(dataRoot, 'profiles'),
    decisionsDir: path.join(dataRoot, 'decisions'),
    logsDir: path.join(dataRoot, 'logs'),
    stateDir: path.join(dataRoot, 'state'),
    workspace,
    uploadsDir: path.join(workspace, 'uploads'),
    runsDir: path.join(workspace, 'runs'),
    resultsDir: path.join(workspace, 'results'),
    exportsDir: path.join(workspace, 'exports'),
    backupsDir: path.join(workspace, 'backups'),
    tempRoot: path.join(tmpdir(), 'legado-source-toolkit'),
    portable,
  };
  for (const value of Object.values(result)) if (typeof value === 'string') fs.mkdirSync(value, { recursive: true });
  return result;
}

export function isJsonFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.json';
}

/** Web assets are unpacked because Fastify static serving requires real filesystem paths. */
export function resolveDesktopWebDistPath(appPath: string, resourcesPath: string, isDev: boolean): string {
  return isDev ? path.join(appPath, 'dist-web') : path.join(resourcesPath, 'app.asar.unpacked', 'dist-web');
}
