import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) throw new Error('desktop:dev 必须通过 pnpm 运行。');
const children = [];
const env = { ...process.env, LST_DESKTOP_DEV: '1' };

function start(args) {
  const child = spawn(process.execPath, [pnpmCli, ...args], { stdio: 'inherit', env });
  children.push(child);
  return child;
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch { /* wait */ }
    await delay(250);
  }
  throw new Error(`${url} 未在 15 秒内就绪`);
}

try {
  start(['web:dev']);
  await waitFor('http://127.0.0.1:5173/');
  const electron = spawn(process.execPath, [pnpmCli, 'exec', 'electron', '.'], { stdio: 'inherit', env });
  const code = await new Promise((resolve) => electron.on('exit', (value) => resolve(value ?? 1)));
  for (const child of children) child.kill();
  process.exitCode = code;
} catch (error) {
  console.error(error);
  for (const child of children) child.kill();
  process.exitCode = 1;
}
