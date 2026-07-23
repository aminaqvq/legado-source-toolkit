import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const releaseDir = path.join(root, 'release');
await mkdir(releaseDir, { recursive: true });
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const files = [];

async function collect(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await collect(full);
    else if (/\.(exe|zip|blockmap)$/i.test(entry.name)) {
      const data = await readFile(full);
      const info = await stat(full);
      files.push({ name: path.relative(releaseDir, full).replaceAll('\\', '/'), bytes: info.size, sha256: createHash('sha256').update(data).digest('hex') });
    }
  }
}

await collect(releaseDir);
const command = (args) => { try { return execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
const report = {
  schemaVersion: 1,
  commit: command(['git', 'rev-parse', 'HEAD']),
  dirty: command(['git', 'status', '--porcelain']) !== '',
  node: process.version,
  pnpm: command(['pnpm', '--version']),
  electron: packageJson.devDependencies?.electron ?? 'unknown',
  electronBuilder: packageJson.devDependencies?.['electron-builder'] ?? 'unknown',
  appVersion: packageJson.version,
  builtAt: new Date().toISOString(),
  command: process.argv.slice(2).join(' ') || 'electron-builder',
  signed: Boolean(process.env.CSC_LINK),
  artifacts: files,
  tests: { unit: 'run separately', e2e: 'run separately', desktop: 'run separately' },
  knownLimitations: ['Unsigned pre-release build unless CSC_LINK is supplied.', 'No automatic update channel is configured.'],
};
const sums = files.map((file) => `${file.sha256}  ${file.name}`).join('\n') + (files.length ? '\n' : '');
await writeFile(path.join(releaseDir, 'SHA256SUMS.txt'), sums, 'utf8');
await writeFile(path.join(releaseDir, 'build-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(`Generated metadata for ${files.length} artifact(s).`);
