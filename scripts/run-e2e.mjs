import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { mkdtemp, cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) throw new Error('test:e2e 必须通过 pnpm 运行，未找到 npm_execpath。');
const sandbox = await mkdtemp(path.join(tmpdir(), 'lst-e2e-'));
await mkdir(path.join(sandbox, 'samples'), { recursive: true });
await cp(path.join(repoRoot, 'tests', 'fixtures', 'e2e-sample.json'), path.join(sandbox, 'samples', 'sample.json'), { recursive: false });
const children = [];
async function reserveLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

const apiPort = await reserveLoopbackPort();
const webPort = await reserveLoopbackPort();
const env = { ...process.env, PORT: String(apiPort), API_PORT: String(apiPort), LST_E2E_API_URL: `http://127.0.0.1:${apiPort}`, LST_E2E_WEB_PORT: String(webPort), LST_E2E_WEB_URL: `http://127.0.0.1:${webPort}`, HOST: '127.0.0.1', LST_E2E: '1' };

function start(command, args, cwd) {
  const child = spawn(command, args, { stdio: 'inherit', env, cwd });
  children.push(child);
  return child;
}

async function waitFor(url, label) {
  let lastError = 'unknown error';
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`${label} 未在 15 秒内就绪：${lastError}`);
}

async function stopChild(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/pid', String(child.pid), '/t', '/f']).catch(() => undefined);
  } else child.kill('SIGTERM');
}

async function finish(exitCode) {
  await Promise.all(children.map(stopChild));
  await rm(sandbox, { recursive: true, force: true });
  process.exit(exitCode);
}

try {
  // Fastify inherits an isolated cwd, so uploads and reports cannot pollute the repository.
  start(process.execPath, [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(repoRoot, 'scripts', 'e2e-server.ts')], sandbox);
  await waitFor(`http://127.0.0.1:${apiPort}/api/health`, 'Fastify API');
  start(process.execPath, [pnpmCli, 'exec', 'vite', '--host', '127.0.0.1', '--port', String(webPort)], path.join(repoRoot, 'web'));
  await waitFor(`http://127.0.0.1:${webPort}/`, 'Vite Web');
  const test = spawn(process.execPath, [pnpmCli, 'exec', 'playwright', 'test'], { stdio: 'inherit', env, cwd: repoRoot });
  const exitCode = await new Promise((resolve) => test.on('exit', (code) => resolve(code ?? 1)));
  await finish(exitCode);
} catch (error) {
  console.error(error);
  await finish(1);
}

process.on('SIGINT', () => { void finish(130); });
process.on('SIGTERM', () => { void finish(143); });
