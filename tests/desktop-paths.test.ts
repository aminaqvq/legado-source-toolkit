import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isJsonFile, resolveDesktopPaths, resolveDesktopWebDistPath } from '../desktop/paths.js';

describe('desktop paths', () => {
  it('creates isolated app state, workspace, and temporary roots', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-desktop-paths-'));
    try {
      const paths = resolveDesktopPaths(join(root, 'userData'), join(root, 'Documents'), join(root, 'app.exe'));
      expect(paths.dataRoot).toContain('lst-app');
      expect(paths.workspace).toContain('Legado Source Toolkit');
      expect(paths.uploadsDir).toContain('uploads');
      expect(paths.resultsDir).toContain('results');
      expect(paths.tempRoot).toContain('legado-source-toolkit');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('uses a writable portable root only when portable mode is requested', () => {
    const root = mkdtempSync(join(tmpdir(), 'lst-desktop-portable-'));
    const before = process.env.LST_PORTABLE;
    process.env.LST_PORTABLE = '1';
    try {
      const paths = resolveDesktopPaths(join(root, 'userData'), join(root, 'Documents'), join(root, 'bin', 'app.exe'));
      expect(paths.portable).toBe(true);
      expect(paths.dataRoot).toContain('LegadoSourceToolkitData');
    } finally {
      if (before === undefined) delete process.env.LST_PORTABLE; else process.env.LST_PORTABLE = before;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('accepts only JSON extension for desktop import selection', () => {
    expect(isJsonFile('source.JSON')).toBe(true);
    expect(isJsonFile('source.json.exe')).toBe(false);
    expect(isJsonFile('source.txt')).toBe(false);
  });

  it('uses unpacked web assets when running from a packaged app', () => {
    expect(resolveDesktopWebDistPath('C:/app/resources/app.asar', 'C:/app/resources', false))
      .toBe(join('C:/app/resources', 'app.asar.unpacked', 'dist-web'));
  });
});
