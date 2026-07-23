import { test, expect } from '@playwright/test';

test('controlled URL rewrite task validates, applies, and rolls back through the real UI and API', async ({ page }) => {
  await page.goto('/#results');
  await expect(page.getByRole('heading', { name: '结果查看' })).toBeVisible();
  const result = page.locator('.result-item').filter({ hasText: 'phase5-e2e' }).first();
  await expect(result).toBeVisible();

  await result.getByRole('button', { name: '调整方案并重新生成' }).click();
  const safeRewrite = result.getByRole('checkbox', { name: '安全优化书源地址' });
  await expect(safeRewrite).not.toBeChecked();
  await safeRewrite.check();

  const validateResponse = page.waitForResponse(response => response.url().endsWith('/api/results/phase5-e2e/url-rewrite/validate') && response.request().method() === 'POST');
  await result.getByRole('button', { name: '验证候选地址' }).click();
  expect((await validateResponse).status()).toBe(200);
  await expect(result.getByText('已验证安全：1')).toBeVisible();

  const appliedResponse = page.waitForResponse(response => response.url().endsWith('/api/results/phase5-e2e/reexports') && response.request().method() === 'POST');
  await result.getByRole('button', { name: '生成新结果' }).click();
  const applied = await (await appliedResponse).json();
  expect(applied.data.urlRewriteSummary).toMatchObject({ enabled: true, verifiedSafe: 1, applied: 1 });

  await safeRewrite.uncheck();
  const rollbackResponse = page.waitForResponse(response => response.url().endsWith('/api/results/phase5-e2e/reexports') && response.request().method() === 'POST');
  await result.getByRole('button', { name: '生成新结果' }).click();
  const rollback = await (await rollbackResponse).json();
  expect(rollback.data.urlRewriteSummary).toMatchObject({ enabled: false, applied: 0 });
});
