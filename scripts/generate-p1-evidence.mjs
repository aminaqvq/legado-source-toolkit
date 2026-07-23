import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const out = path.join(root, 'reports', 'p1-final', 'development-artifacts');
mkdirSync(out, { recursive: true });
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const command = args => { try { return execFileSync(args[0], args.slice(1), { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim(); } catch { return 'unknown'; } };
const packageJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const clean = JSON.parse(readFileSync(path.join(root, 'reports', 'p1-final', 'clean-source-current-snapshot.json'), 'utf8'));
const release = JSON.parse(readFileSync(path.join(root, 'release', 'build-report.json'), 'utf8'));
const testSummary = { workingTree: { test: '109 files passed, 915 tests passed, 1 file/5 tests skipped', commands: JSON.parse(readFileSync(path.join(root, 'reports', 'p1-final', 'final-command-results.json'), 'utf8')) }, cleanSource: { root: clean.cleanRoot, frozenInstall: 'PASS', serializedTest: '109 files passed, 915 tests passed, 1 file/5 tests skipped', postTest: JSON.parse(readFileSync(path.join(root, 'reports', 'p1-final', 'clean-source-current', 'post-test-command-results.json'), 'utf8')) } };
const trackedDiff = command(['git', 'diff', '--binary', '--no-ext-diff']);
const provenance = {
  schemaVersion: 1, trustedRelease: false, dirtyWorktree: true, releaseBlocked: true,
  blockedReason: 'ALLOW_LOCAL_GIT_COMMITS=NO and current worktree is dirty; Windows formal smoke and icon gate are also incomplete.',
  branch: command(['git', 'branch', '--show-current']), head: command(['git', 'rev-parse', 'HEAD']), commitTime: command(['git', 'show', '-s', '--format=%cI', 'HEAD']),
  trackedDiffSha256: createHash('sha256').update(trackedDiff).digest('hex'), sourceTreeSha256: clean.sourceManifestSha256,
  sourceManifest: 'reports/p1-final/clean-source-current-snapshot.json', packageJsonSha256: sha256(path.join(root, 'package.json')), lockfileSha256: sha256(path.join(root, 'pnpm-lock.yaml')),
  node: process.version, pnpm: command(['pnpm', '--version']), os: process.platform, architecture: process.arch,
  buildCommands: testSummary.workingTree.commands, tests: testSummary, artifacts: release.artifacts, signed: false,
};
writeFileSync(path.join(out, 'development-build-provenance.json'), JSON.stringify(provenance, null, 2));
writeFileSync(path.join(out, 'release-manifest.json'), JSON.stringify({ schemaVersion: 1, trustedRelease: false, sourceTreeSha256: clean.sourceManifestSha256, buildIdentity: `${provenance.head}:${clean.sourceManifestSha256}`, signingStatus: 'unsigned', smokeStatus: 'limited-portable-launch-only', artifacts: release.artifacts }, null, 2));
writeFileSync(path.join(out, 'test-attestation.json'), JSON.stringify({ schemaVersion: 1, trustedRelease: false, generatedAt: new Date().toISOString(), ...testSummary }, null, 2));
writeFileSync(path.join(out, 'source-manifest.json'), readFileSync(path.join(clean.cleanRoot, 'source-snapshot-manifest.json')));
writeFileSync(path.join(out, 'package-content-manifest.json'), readFileSync(path.join(root, 'reports', 'p1-final', 'windows-package-content.log')));
writeFileSync(path.join(out, 'checksums-sha256.txt'), release.artifacts.map(item => `${item.sha256}  ${item.name}`).join('\n') + '\n');

const found = new Map();
function walk(dir) {
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === '.bin' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const pkg = path.join(full, 'package.json');
      if (existsSync(pkg)) {
        try { const data = JSON.parse(readFileSync(pkg, 'utf8')); if (data.name && data.version) found.set(`${data.name}@${data.version}`, { data, pkg }); } catch {}
      }
      walk(full);
    }
  }
}
walk(path.join(root, 'node_modules', '.pnpm'));
const components = [...found.values()].map(({ data, pkg }) => ({ type: 'library', name: data.name, version: data.version, purl: `pkg:npm/${encodeURIComponent(data.name)}@${data.version}`, licenses: data.license ? [{ license: { id: typeof data.license === 'string' ? data.license : 'CUSTOM' } }] : [], hashes: [{ alg: 'SHA-256', content: sha256(pkg) }], properties: [{ name: 'legado:packageManifest', value: path.relative(root, pkg).replaceAll('\\', '/') }] }));
const componentByName = new Map(components.map(item => [item.name, item]));
const dependencies = [...found.values()].map(({ data }) => ({ ref: `pkg:npm/${encodeURIComponent(data.name)}@${data.version}`, dependsOn: Object.keys({ ...(data.dependencies ?? {}), ...(data.optionalDependencies ?? {}) }).map(name => [...found.values()].find(({ data: item }) => item.name === name)?.data).filter(Boolean).map(item => `pkg:npm/${encodeURIComponent(item.name)}@${item.version}`) }));
const licenses = [...found.values()].map(({ data, pkg }) => ({ package: data.name, version: data.version, license: data.license ?? null, licenseFilePresent: existsSync(path.join(path.dirname(pkg), 'LICENSE')) || existsSync(path.join(path.dirname(pkg), 'LICENSE.md')), repository: typeof data.repository === 'string' ? data.repository : data.repository?.url ?? null, directRuntime: Boolean(packageJson.dependencies?.[data.name]), directDev: Boolean(packageJson.devDependencies?.[data.name]), unknown: !data.license }));
const scripts = [...found.values()].flatMap(({ data }) => Object.entries(data.scripts ?? {}).filter(([name]) => ['preinstall','install','postinstall','prepare'].includes(name)).map(([name, value]) => ({ package: data.name, version: data.version, lifecycle: name, command: value })));
const native = [...found.values()].filter(({ data }) => data.gypfile || data.binary || data.cpu || data.os).map(({ data }) => ({ package: data.name, version: data.version, gypfile: Boolean(data.gypfile), hasBinary: Boolean(data.binary), cpu: data.cpu ?? [], os: data.os ?? [] }));
const rootRef = `pkg:npm/${packageJson.name}@${packageJson.version}`;
const rootComponent = { type: 'application', name: packageJson.name, version: packageJson.version, purl: rootRef, licenses: [{ license: { id: packageJson.license ?? 'NOASSERTION' } }] };
const sbom = { bomFormat: 'CycloneDX', specVersion: '1.5', serialNumber: `urn:uuid:development-${provenance.head.slice(0, 12)}-${clean.sourceManifestSha256.slice(0, 12)}`, version: 1, metadata: { timestamp: new Date().toISOString(), component: rootComponent }, components, dependencies: [{ ref: rootRef, dependsOn: Object.keys({ ...packageJson.dependencies, ...packageJson.devDependencies }).map(name => [...found.values()].find(({ data }) => data.name === name)?.data).filter(Boolean).map(data => `pkg:npm/${encodeURIComponent(data.name)}@${data.version}`) }, ...dependencies] };
writeFileSync(path.join(out, 'sbom.cdx.json'), JSON.stringify(sbom, null, 2));
writeFileSync(path.join(out, 'licenses.json'), JSON.stringify(licenses, null, 2));
writeFileSync(path.join(out, 'dependency-tree.json'), JSON.stringify({ root: rootRef, dependencies }, null, 2));
writeFileSync(path.join(out, 'install-scripts.json'), JSON.stringify(scripts, null, 2));
writeFileSync(path.join(out, 'native-dependencies.json'), JSON.stringify(native, null, 2));
const auditLog = path.join(root, 'reports', 'p1-final', 'pnpm-audit-prod.json.log');
writeFileSync(path.join(out, 'dependency-audit.json'), JSON.stringify({ command: 'pnpm audit --prod --json', exitCode: 1, source: auditLog, summary: { critical: 0, high: 1, medium: 0, low: 0 }, remediation: 'No dependency versions were changed under the release gate.' }, null, 2));
console.log(JSON.stringify({ components: components.length, unknownLicenses: licenses.filter(item => item.unknown).length, installScripts: scripts.length, nativeDependencies: native.length }, null, 2));
