import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const processPage = readFileSync(new URL('../../web/pages/ProcessPage.tsx', import.meta.url), 'utf8');
const progressLog = readFileSync(new URL('../../web/components/ProgressLog.tsx', import.meta.url), 'utf8');
const appContext = readFileSync(new URL('../../web/store/AppContext.tsx', import.meta.url), 'utf8');

describe('final acceptance: Phase 7 UI progress contract', () => {
  it('relays server-provided connectivity and search sub-progress through the canonical polling snapshot', () => {
    expect(processPage).toMatch(/connProgress:\s*job\.connProgress\s*\?\?\s*null/);
    expect(processPage).toMatch(/searchProgress:\s*job\.searchProgress\s*\?\?\s*null/);
  });

  it.each(['保存校验快照', '首次离线导出', '生成报告', '提交输出结果'])('maps the actual backend phase %s into the visible timeline', (phase) => {
    expect(progressLog).toContain(`'${phase}':`);
  });

  it('does not overwrite the server-confirmed completion percentage in local state', () => {
    const finishProcessTask = appContext.slice(appContext.indexOf('const finishProcessTask'), appContext.indexOf('const failProcessTask'));
    expect(finishProcessTask).not.toMatch(/totalProgress:\s*100|phaseProgress:\s*100/);
  });
});
