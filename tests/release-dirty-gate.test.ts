import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBuildIdentity } from '../src/release/build-identity.js';
import { runReleasePipeline } from '../src/release/release-pipeline.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function makeGitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lst-release-dirty-gate-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'entry.ts'), 'export const fixture = true;\n');
  writeFileSync(join(root, 'package.json'), '{"name":"release-fixture","version":"1.0.0"}\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n');
  for (const args of [['init'], ['config', 'user.name', 'P1 Test'], ['config', 'user.email', 'p1@example.invalid'], ['add', '.'], ['commit', '-m', 'initial']]) {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  }
  return root;
}

describe('release dirty worktree gate', () => {
  it('identifies a clean isolated repository without depending on the caller workspace', async () => {
    const root = makeGitFixture();
    const identity = await buildBuildIdentity({ projectRoot: root });

    expect(identity.git.dirty).toBe(false);
    expect(identity.git.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('rejects a tracked dirty isolated repository before executing build commands', async () => {
    const root = makeGitFixture();
    writeFileSync(join(root, 'src', 'entry.ts'), 'export const fixture = false;\n');
    const result = await runReleasePipeline({ projectRoot: root, auditDir: 'audit' });

    expect(result.success).toBe(false);
    expect(result.buildIdentity.git.dirty).toBe(true);
    expect(result.buildIdentity.nonRelease).toBe(true);
    expect(result.errors).toContain('Working tree is dirty. Use --allow-dirty for development builds.');
    expect(result.commandRunner.results).toHaveLength(0);
  });

  it('rejects an untracked dirty isolated repository before executing build commands', async () => {
    const root = makeGitFixture();
    writeFileSync(join(root, 'untracked-source.txt'), 'dirty\n');
    const result = await runReleasePipeline({ projectRoot: root, auditDir: 'audit' });

    expect(result.success).toBe(false);
    expect(result.buildIdentity.git.dirty).toBe(true);
    expect(result.buildIdentity.files.untrackedFiles).toContainEqual(expect.objectContaining({ path: 'untracked-source.txt' }));
    expect(result.commandRunner.results).toHaveLength(0);
  });
});
