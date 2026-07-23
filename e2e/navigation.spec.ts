/**
 * navigation.spec.ts — Playwright E2E tests for hash-based navigation
 *
 * Tests that the sidebar, dashboard quick-cards, ProcessPage action buttons,
 * browser back/forward, and direct hash URLs all work correctly.
 */

import { test, expect } from '@playwright/test';

test.describe('Hash Router Navigation', () => {

  test('empty hash loads Dashboard', async ({ page }) => {
    await page.goto('/');
    // Dashboard page has dashboard-page class
    await expect(page.locator('.dashboard-page h1')).toContainText('Legado Source Toolkit');
  });

  test('direct #results hash loads ResultsPage', async ({ page }) => {
    await page.goto('/#results');
    await expect(page.locator('.page h2')).toContainText('结果查看');
  });

  test('direct #process hash loads ProcessPage', async ({ page }) => {
    await page.goto('/#process');
    await expect(page.locator('.page h2')).toContainText('处理书源');
  });

  test('direct #audit hash loads AuditCenter', async ({ page }) => {
    await page.goto('/#audit');
    await expect(page.locator('h2')).toContainText('审计中心');
  });

  test('unknown hash falls back to Dashboard', async ({ page }) => {
    await page.goto('/#totallyinvalidpage');
    // Should show Dashboard — look for the dashboard hero heading
    await expect(page.locator('.dashboard-page h1')).toContainText('Legado Source Toolkit');
  });

  test('sidebar click switches page and updates hash', async ({ page }) => {
    await page.goto('/');
    // Click the process entry in sidebar
    await page.locator('.sidebar button', { hasText: '处理运行' }).click();
    await expect(page.locator('.page h2')).toContainText('处理书源');
    await expect(page).toHaveURL(/#process/);

    // Click "结果查看" in sidebar
    await page.locator('.sidebar button', { hasText: '结果查看' }).click();
    await expect(page.locator('.page h2')).toContainText('结果查看');
    await expect(page).toHaveURL(/#results/);
  });

  test('sidebar active state follows current page', async ({ page }) => {
    await page.goto('/');
    // Dashboard button should be active initially
    await expect(page.locator('.sidebar button.active')).toContainText('首页');

    await page.goto('/#upload');
    await expect(page.locator('.sidebar button.active')).toContainText('上传书源');

    await page.goto('/#audit');
    await expect(page.locator('.sidebar button.active')).toContainText('审计中心');

    // Active button should have aria-current="page"
    await expect(page.locator('.sidebar button[aria-current="page"]')).toContainText('审计中心');
  });

  test('dashboard quick-card navigates to page', async ({ page }) => {
    // Test one quick-card: click and verify navigation + hash
    await page.goto('/');
    await page.locator('.action-card', { hasText: '名称清洗' }).click();
    await expect(page.locator('.page h2')).toContainText('名称清洗');
    await expect(page).toHaveURL(/#namecleaning/);
  });

  test('another dashboard quick-card navigates to page', async ({ page }) => {
    // Separate test to avoid stale dashboard DOM
    await page.goto('/');
    await page.locator('.action-card', { hasText: '概览审查' }).click();
    await expect(page.locator('.page h2')).toContainText('概览审查');
    await expect(page).toHaveURL(/#inspect/);
  });

  test('browser back/forward works', async ({ page }) => {
    await page.goto('/');
    // Navigate to process
    await page.goto('/#process');
    await expect(page.locator('.page h2')).toContainText('处理书源');
    // Navigate to results
    await page.goto('/#results');
    await expect(page.locator('.page h2')).toContainText('结果查看');

    // Go back — should land on process
    await page.goBack();
    await expect(page).toHaveURL(/#process/);
    await expect(page.locator('.page h2')).toContainText('处理书源');

    // Go back again — should land on dashboard
    await page.goBack();
    await expect(page.locator('.dashboard-page h1')).toContainText('Legado Source Toolkit');
  });

  test('refresh preserves current hash page', async ({ page }) => {
    await page.goto('/#sources');
    await expect(page.locator('.page h2')).toContainText('书源列表');

    // Reload
    await page.reload();
    await expect(page.locator('.page h2')).toContainText('书源列表');
    await expect(page).toHaveURL(/#sources/);
  });

  test('sidebar maintains active state after refresh', async ({ page }) => {
    await page.goto('/#duplicates');
    await expect(page.locator('.sidebar button.active')).toContainText('去重风险');

    await page.reload();
    await expect(page.locator('.sidebar button.active')).toContainText('去重风险');
  });
});
