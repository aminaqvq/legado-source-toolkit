/**
 * pages.spec.ts — Playwright E2E tests for page rendering and states
 *
 * Tests that pages render correctly even when the backend is unavailable.
 */

import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test.describe('Page Rendering', () => {

  test('all sidebar pages render without crashing', async ({ page }) => {
    const pages = [
      { hash: '#dashboard', heading: 'Legado Source Toolkit', selector: '.dashboard-page h1' },
      { hash: '#upload', heading: '上传书源', selector: '.page h2' },
      { hash: '#inspect', heading: '概览审查', selector: '.page h2' },
      { hash: '#process', heading: '处理书源', selector: '.page h2' },
      { hash: '#results', heading: '结果查看', selector: '.page h2' },
      { hash: '#sources', heading: '书源列表', selector: '.page h2' },
      { hash: '#duplicates', heading: '重复书源决策中心', selector: '.page h2' },
      { hash: '#namecleaning', heading: '名称清洗', selector: '.page h2' },
      { hash: '#urlnormalization', heading: 'URL 规范化', selector: '.page h2' },
      { hash: '#consistency', heading: '验收中心', selector: '.page h2' },
      { hash: '#audit', heading: '审计中心', selector: 'h2' },
      { hash: '#debug', heading: '单源调试', selector: '.page h2' },
    ];

    for (const { hash, heading, selector } of pages) {
      await page.goto(hash);
      await expect(page.locator(selector)).toContainText(heading);
    }
  });

  test('ResultsPage exposes the offline reexport entry', async ({ page }) => {
    await page.route('**/api/results', async route => await route.fulfill({ json: { success: true, data: { outputs: [{ name: '离线结果', path: '离线结果', summary: { input: { total: 2 }, output: { total: 1 }, removed: {}, validation: {} } }] } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/reexports', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { success: true, data: { snapshot: { snapshotId: 'snapshot', createdAt: new Date().toISOString(), sourceCount: 2, summary: {} }, profiles: [], exports: [] } } });
      return route.fulfill({ json: { success: true, data: { exportId: 'export', summary: { finalOutputCount: 2 } } } });
    });
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/url-rewrite/summary', async route => route.fulfill({ json: { success: true, data: { enabled: false, candidates: 1, verifiedSafe: 0, applied: 0, unchanged: 0, rejectedRegression: 0, rejectedSecurity: 0, unknown: 1, stale: 0 } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/url-rewrite/preview', async route => route.fulfill({ json: { success: true, data: { summary: { enabled: false, candidates: 1, verifiedSafe: 0, applied: 0, unchanged: 0, rejectedRegression: 0, rejectedSecurity: 0, unknown: 1, stale: 0 }, assessments: [] } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/url-rewrite/validate', async route => route.fulfill({ json: { success: true, data: { jobId: 'url-job', status: 'pending', totalCandidates: 1, completed: 0 } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/url-rewrite/jobs/url-job', async route => route.fulfill({ json: { success: true, data: { id: 'url-job', status: 'completed', totalCandidates: 1, completed: 1, summary: { enabled: false, candidates: 1, verifiedSafe: 1, applied: 0, unchanged: 0, rejectedRegression: 0, rejectedSecurity: 0, unknown: 0, stale: 0 } } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/reexport-preview', async route => route.fulfill({ json: { success: true, data: { counts: { selectedByScope: 2, estimatedRemovedByDedupe: 0, estimatedFinal: 2 }, warnings: [] } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/dedupe-summary**', async route => route.fulfill({ json: { success: true, data: { candidateGroupCount: 1, highConfidenceGroupCount: 1, reviewGroupCount: 0, lowConfidenceGroupCount: 0, candidateMemberCount: 2, estimatedRemovedCount: 0, estimatedFinalCount: 2, manualDecisionCount: 0, staleDecisionCount: 0 } } }));
    await page.route('**/api/results/%E7%A6%BB%E7%BA%BF%E7%BB%93%E6%9E%9C/dedupe-groups**', async route => route.fulfill({ json: { success: true, data: [{ groupId: 'aaaaaaaaaaaaaaaaaaaa', confidence: 'high', evidence: [{ description: '书源地址规范化后完全相同。' }], autoAction: 'keep-best', suggestedWinnerId: 'a', userDecision: { type: 'automatic' }, staleDecision: false, members: [{ sourceId: 'a', originalIndex: 0, validationStatus: 'verified', originalName: 'A', baseCleanName: 'A', score: 80, ruleCompleteness: 1, riskCount: 0, suggestedRank: 1, finalKeep: true, manuallyOverridden: false }, { sourceId: 'b', originalIndex: 1, validationStatus: 'unknown', originalName: 'B', baseCleanName: 'B', score: 99, ruleCompleteness: 1, riskCount: 0, suggestedRank: 2, finalKeep: false, manuallyOverridden: false }] }] } }));
    await page.goto('/#results');
    await page.getByRole('button', { name: '调整方案并重新生成' }).click();
    await expect(page.getByText('不会重新访问书源网站。')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '安全优化书源地址' })).not.toBeChecked();
    await expect(page.getByText('只应用经过完整验证且不会降低可用性的候选地址。无法确认时继续使用原地址。')).toBeVisible();
    await page.getByRole('checkbox', { name: '安全优化书源地址' }).check();
    await expect(page.getByRole('button', { name: '验证候选地址' })).toBeVisible();
    await page.getByRole('button', { name: '验证候选地址' }).click();
    await expect(page.getByText('已验证安全：1')).toBeVisible();
    await page.getByRole('checkbox', { name: '安全优化书源地址' }).uncheck();
    await expect(page.getByRole('button', { name: '查看预计数量' })).toBeVisible();
    await page.getByRole('button', { name: '查看预计数量' }).click();
    await expect(page.getByText('重复候选组：1')).toBeVisible();
    await expect(page.getByText('查看重复书源（1 组）')).toBeVisible();
  });

  test('sidebar has correct number of navigation items', async ({ page }) => {
    await page.goto('/');
    const sidebarButtons = page.locator('.sidebar button');
    const count = await sidebarButtons.count();
    // 12 pages + 1 reset button
    expect(count).toBeGreaterThanOrEqual(12);
  });

  test('ProcessPage shows the simplified Chinese controls without internal terms', async ({ page }) => {
    await page.goto('/#process');
    await expect(page.getByRole('heading', { name: '处理书源' })).toBeVisible();
    for (const label of ['仅确认可用', '推荐保留', '最大保留', '保留全部', '相同地址保留最佳', '全面去重保留最佳', '审慎', '标准', '纯净', '保留原分组', '自动整理分组']) {
      await expect(page.getByRole('radio', { name: new RegExp(label) })).toBeVisible();
    }
    await expect(page.getByText('高级设置', { exact: true })).toBeVisible();
    await expect(page.locator('.process-page')).not.toContainText('normalizedUrl');
    await expect(page.locator('.process-page')).not.toContainText('category-first');
    await expect(page.locator('.process-page')).not.toContainText('report-only');
    await expect(page.locator('.process-page')).not.toContainText('exact');
    await expect(page.locator('.advanced-settings')).not.toHaveAttribute('open', '');
  });

  test('ProcessPage updates its summary through native radio controls', async ({ page }) => {
    await page.goto('/#process');
    await page.getByRole('radio', { name: /最大保留/ }).check();
    await page.getByRole('radio', { name: /纯净/ }).check();
    await page.getByRole('radio', { name: /自动整理分组/ }).check();
    await expect(page.locator('.process-summary')).toContainText('最大程度保留');
    await expect(page.locator('.process-summary')).toContainText('纯净名称');
    await expect(page.locator('.process-summary')).toContainText('自动整理分组');
  });

  test('ProcessPage uploads a local sample and sends the simple payload without a live network run', async ({ page }) => {
    let payload: Record<string, unknown> | undefined;
    await page.route('**/api/process', async route => {
      payload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ json: { success: true, data: { jobId: 'simple-e2e' } } });
    });
    await page.route('**/api/jobs/simple-e2e', async route => {
      await route.fulfill({ json: { success: true, data: { status: 'success', result: { generatedAt: new Date().toISOString(), input: { total: 1, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0 }, output: { total: 1, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0, measuredAverageRespondTime: null }, removed: { duplicateCount: 0, unavailableCount: 0, riskyCount: 0 }, validation: { okCount: 0, warnCount: 0, invalidCount: 0 } } } } });
    });
    await page.goto('/#process');
    await page.locator('input[type="file"]').setInputFiles(join(fileURLToPath(new URL('../tests/fixtures/e2e-sample.json', import.meta.url))));
    await expect(page.getByText('已选择：')).toContainText('sample.json');
    await page.getByRole('radio', { name: /最大保留/ }).check();
    await page.getByRole('radio', { name: /纯净/ }).check();
    await page.getByRole('radio', { name: /自动整理分组/ }).check();
    await page.getByText('高级设置', { exact: true }).click();
    await page.getByLabel('处理速度').selectOption('fast');
    await page.getByRole('button', { name: '开始处理' }).click();
    await expect.poll(() => payload).toBeDefined();
    expect(payload).toMatchObject({
      simpleOptions: { outputScope: 'maximum', dedupeMode: 'keep-all', nameMode: 'pure', groupingMode: 'auto', advanced: { validationMode: 'revalidate', concurrency: 'fast', appendQualityStars: false } },
    });
  });

  test('ProcessPage restores a running job from the server after refresh without creating another job', async ({ page }) => {
    let starts = 0;
    let polls = 0;
    await page.route('**/api/process', async route => {
      starts++;
      await route.fulfill({ json: { success: true, data: { jobId: 'resume-e2e' } } });
    });
    await page.route('**/api/jobs/resume-e2e', async route => {
      polls++;
      const completed = polls > 1;
      await route.fulfill({ json: { success: true, data: {
        status: completed ? 'success' : 'running', logs: [], result: completed ? { generatedAt: new Date().toISOString(), input: { total: 4, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0 }, output: { total: 4, categoryCounts: {}, availabilityCounts: {}, typeCounts: {}, averageRespondTime: 0, measuredAverageRespondTime: null }, removed: { duplicateCount: 0, unavailableCount: 0, riskyCount: 0 }, validation: { okCount: 0, warnCount: 0, invalidCount: 0 } } : undefined,
        progressSnapshot: { jobId: 'resume-e2e', jobType: 'process', revision: polls, status: completed ? 'completed' : 'running', stage: completed ? 'completed' : 'validating', overallPercent: completed ? 100 : 74, stagePercent: completed ? 100 : 74, completedSources: completed ? 4 : 3, totalSources: 4, stageCompleted: completed ? 4 : 3, stageTotal: 4, message: completed ? '处理完成' : '正在校验书源', artifacts: { snapshotAvailable: completed, reportAvailable: completed, exportAvailable: completed, outputCommitted: completed }, updatedAt: new Date().toISOString() },
      } } });
    });
    await page.addInitScript(() => localStorage.setItem('lstk_upload', JSON.stringify({ uploadId: 'resume-upload', filePath: 'input.json', fileName: 'input.json', fileSize: 1, uploaded: true, remoteUrls: [], sourceKind: 'local-upload' })));
    await page.goto('/#process');
    await page.getByRole('button', { name: '开始处理' }).click();
    await expect(page.getByText('已处理 3 / 4')).toBeVisible();
    await page.reload();
    await expect(page.getByText('处理完成，可前往结果查看。')).toBeVisible();
    expect(starts).toBe(1);
  });

  test('ProcessPage remains usable on a narrow viewport without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/#process');
    expect(await page.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.locator('.choice-grid').first()).toBeVisible();
  });

  test('dashboard shows info box', async ({ page }) => {
    await page.goto('/');
    // Info box with security reminders should be visible
    await expect(page.locator('.info-box')).toContainText('安全提醒');
    await expect(page.locator('.info-box')).toContainText('不执行书源中的任何 JavaScript');
  });

  test('sidebar reset button exists', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.sidebar button', { hasText: '重置状态' })).toBeVisible();
  });

  test('backend status indicator is visible', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.backend-status')).toBeVisible();
  });
});
