import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('desktop preload build', () => {
  it('emits a CommonJS preload and loads it from the sandboxed window', async () => {
    const [main, preload] = await Promise.all([
      readFile(resolve('dist-desktop/desktop/main.js'), 'utf8'),
      readFile(resolve('dist-desktop/desktop/preload.cjs'), 'utf8'),
    ]);

    expect(main).toContain("preload: path.join(__dirname, 'preload.cjs')");
    expect(preload).toContain('require("electron")');
    expect(preload).toContain("contextBridge.exposeInMainWorld('lstDesktop', bridge)");
  });
});
