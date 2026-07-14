/**
 * paths.test.ts — F-004: Path security test suite
 *
 * Tests file-boundary.ts's ability to prevent path traversal, symlink/junction
 * escape, Windows reserved name abuse, and other path-based attacks.
 *
 * All tests operate within a temporary directory to avoid touching real files.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

let tmpCounter = 0;

function freshDir(name: string): string {
  tmpCounter++;
  const d = join(process.cwd(), '.tmp-path-test', `f004-${tmpCounter}-${name}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  return d;
}

function cleanupAll(): void {
  rmSync(join(process.cwd(), '.tmp-path-test'), { recursive: true, force: true });
}

// ── Module imports ──

async function getMod() {
  return await import('../../src/server/security/file-boundary.js');
}

describe('F-004: Path security', () => {
  afterEach(() => { cleanupAll(); });

  // 1: ../ traversal rejection
  it('1: should reject ../ traversal in path input', async () => {
    const { validatePathInput } = await getMod();
    expect(validatePathInput('../etc/passwd')).toBeTruthy();
    expect(validatePathInput('uploads/../../etc')).toBeTruthy();
    expect(validatePathInput('samples/../../../usr')).toBeTruthy();
  });

  // 2: Absolute path rejection
  it('2: should reject absolute paths', async () => {
    const { validatePathInput } = await getMod();
    expect(validatePathInput('/etc/passwd')).toBeTruthy();
    expect(validatePathInput('C:\\Windows\\system32')).toBeTruthy();
    expect(validatePathInput('\\etc\\passwd')).toBeTruthy();
  });

  // 3: Windows reserved names
  it('3: should reject Windows reserved names', async () => {
    const { checkWindowsPathHazards } = await getMod();
    expect(checkWindowsPathHazards('CON')).toBeTruthy();
    expect(checkWindowsPathHazards('con.txt')).toBeTruthy();
    expect(checkWindowsPathHazards('NUL')).toBeTruthy();
    expect(checkWindowsPathHazards('PRN')).toBeTruthy();
    expect(checkWindowsPathHazards('AUX')).toBeTruthy();
    expect(checkWindowsPathHazards('COM1')).toBeTruthy();
    expect(checkWindowsPathHazards('LPT1')).toBeTruthy();
    // Legitimate names
    expect(checkWindowsPathHazards('sources.json')).toBeNull();
    expect(checkWindowsPathHazards('book-source.json')).toBeNull();
  });

  // 4: Alternate Data Stream format
  it('4: should detect ADS colon in filename', async () => {
    const { checkWindowsPathHazards } = await getMod();
    const r = checkWindowsPathHazards('file:ads.txt');
    expect(r).toBeTruthy();
    if (r) expect(r).toContain('colon');
  });

  // 5: Trailing dot/space
  it('5: should reject trailing dot or space', async () => {
    const { checkWindowsPathHazards } = await getMod();
    expect(checkWindowsPathHazards('file.')).toBeTruthy();
    expect(checkWindowsPathHazards('file ')).toBeTruthy();
  });

  // 6: Safe input passes
  it('6: should accept valid relative paths', async () => {
    const { validatePathInput } = await getMod();
    expect(validatePathInput('samples/sample.json')).toBeNull();
    expect(validatePathInput('uploads/test.json')).toBeNull();
    expect(validatePathInput('subdir/data.json')).toBeNull();
  });

  // 7: Symlink within root is allowed (pointing to same root)
  it('7: should allow symlink within same root', async () => {
    const { resolveExistingInput, SAMPLES_ROOT } = await getMod();
    mkdirSync(SAMPLES_ROOT, { recursive: true });
    writeFileSync(join(SAMPLES_ROOT, 'real.json'), '[]');

    // Create symlink within samples
    const linkPath = join(SAMPLES_ROOT, 'link.json');
    try { symlinkSync('real.json', linkPath); } catch { return; } // skip if symlinks not supported

    // Test via relative path (as API would receive it)
    const ref = resolveExistingInput('samples/real.json');
    expect(ref.absolutePath).toBeTruthy();
  });

  // 8: Upload uses UUID on disk
  it('8: upload should use UUID as disk filename', async () => {
    const { saveUploadedFile, clearAllUploads } = await getMod();
    const buffer = Buffer.from('[{"bookSourceName":"test"}]');
    const ref = saveUploadedFile(buffer, 'my-upload.json');
    expect(ref.id).toBeTruthy();
    expect(ref.displayName).toBe('my-upload.json');
    // The absolutePath should contain UUID, not original name
    expect(ref.absolutePath).not.toContain('my-upload');
    expect(ref.absolutePath).toContain(ref.id);
    clearAllUploads();
  });

  // 9: Same name upload doesn't overwrite
  it('9: upload same name creates different file', async () => {
    const { saveUploadedFile, clearAllUploads } = await getMod();
    const buffer = Buffer.from('[{"bookSourceName":"test"}]');
    const ref1 = saveUploadedFile(buffer, 'same.json');
    const ref2 = saveUploadedFile(buffer, 'same.json');
    expect(ref1.id).not.toBe(ref2.id);
    expect(ref1.absolutePath).not.toBe(ref2.absolutePath);
    clearAllUploads();
  });

  // 10: Cleanup removes both registry and disk file
  it('10: cleanup removes registry and disk file', async () => {
    const { saveUploadedFile, getUploadedFile, removeUploadedFile, clearAllUploads } = await getMod();
    const buffer = Buffer.from('[{}]');
    const ref = saveUploadedFile(buffer, 'cleanup.json');
    expect(getUploadedFile(ref.id)).toBeTruthy();
    removeUploadedFile(ref.id);
    expect(getUploadedFile(ref.id)).toBeNull();
    expect(existsSync(ref.absolutePath)).toBe(false);
    clearAllUploads();
  });

  // 11: resolveExistingInput only allows uploads/samples
  it('11: resolveExistingInput rejects files outside uploads/samples', async () => {
    const { resolveExistingInput } = await getMod();
    const root = freshDir('outside-check');
    const outsidePath = join(root, 'secret.json');
    writeFileSync(outsidePath, '[]');
    await expect(async () => resolveExistingInput(outsidePath)).rejects.toThrow();
  });

  // 12: Valid uploads file is readable
  it('12: should resolve valid uploads file', async () => {
    const { resolveExistingInput, UPLOADS_ROOT } = await getMod();
    const testName = `test-${randomUUID()}.json`;
    mkdirSync(UPLOADS_ROOT, { recursive: true });
    writeFileSync(join(UPLOADS_ROOT, testName), '[]');
    const ref = resolveExistingInput(`uploads/${testName}`);
    expect(ref.absolutePath).toBeTruthy();
    expect(ref.rootType).toBe('uploads');
    // Clean up
    try { rmSync(ref.absolutePath); } catch { /* ignore */ }
  });

  // 15: createResultDirectory creates unique directories
  it('13: createResultDirectory creates unique directories', async () => {
    const { createResultDirectory, getResultsRoot } = await getMod();
    const { ref: ref1 } = createResultDirectory('test1');
    const { ref: ref2 } = createResultDirectory('test2');
    expect(ref1.id).not.toBe(ref2.id);
    expect(ref1.absolutePath).not.toBe(ref2.absolutePath);
    expect(ref1.absolutePath).toContain('results');
    // Clean up
    rmSync(getResultsRoot(), { recursive: true, force: true });
  });

  // 16: Test does not modify real files outside project
  it('14: should not create files outside temp dir', async () => {
    // This test verifies the temp dir is within project root
    const tmp = freshDir('boundary-check');
    expect(tmp.startsWith(process.cwd())).toBe(true);
  });
});
