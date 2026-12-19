import { test, expect } from '@playwright/test';

test('red center mode survives bot fill, play and refresh', async ({ page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: '创建房间' }).click();
  await page.getByLabel('你的昵称').fill('红中房主');
  await page.getByRole('button', { name: '红中麻将' }).click();
  await expect(page.getByRole('button', { name: '红中麻将' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.screenshot({ path: info.outputPath('create.png') });
  await page.locator('form').getByRole('button', { name: '创建房间' }).click();
  await expect(page.locator('.room-bar')).toContainText('红中麻将');
  await page.getByRole('button', { name: '一键补齐人机' }).click();
  await expect(page.locator('.seat-card').getByText('红中雨雀1.0.0', { exact: true })).toHaveCount(
    3,
  );
  await page.getByRole('button', { name: '准备好了', exact: true }).click();
  await expect(page.locator('.jinling-title h2')).toHaveText('红中麻将');
  await expect(page.locator('.remaining-flowers')).toHaveCount(0);
  await expect(
    page.locator('.player-badge').getByText('红中雨雀1.0.0', { exact: true }),
  ).toHaveCount(3);
  await page.screenshot({ path: info.outputPath('table.png') });
  for (const name of await page.locator('.seat-name:has(.bot-mark) strong').all()) {
    expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  const pass = page.locator('.action-bar button[data-kind="pass"]');
  const tile = page.locator('.hand .tile:not([disabled])').first();
  const result = page.locator('.hand-result');
  await expect(pass.or(tile).or(result).first()).toBeVisible({ timeout: 15000 });
  if (await pass.isVisible()) await pass.click();
  else if (await tile.isVisible()) await tile.dblclick();
  await page.reload();
  await expect(page.locator('.jinling-title h2')).toHaveText('红中麻将');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
