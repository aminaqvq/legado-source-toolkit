import { expect, test } from '@playwright/test';

test('name cleaning workspace presents trailing-number explanations without extra configuration', async ({ page }) => {
  await page.goto('/#namecleaning');
  await expect(page.getByRole('heading', { name: '🏷️ 名称清洗工作台' })).toBeVisible();
  await expect(page.getByText('预览自动清洗、保留原名或保存人工决定。原始名称始终保留；同名冲突只提示，不会自动去重。')).toBeVisible();
  await expect(page.getByText('是否移除 #123')).toHaveCount(0);
});
