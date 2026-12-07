import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';

const viewports = [
  { name: 'desktop', width: 1366, height: 768, touch: false },
  { name: 'landscape', width: 844, height: 390, touch: true },
  { name: 'portrait', width: 390, height: 844, touch: true },
] as const;

for (const { name, width, height, touch } of viewports) {
  test(`mixed friend room on ${name}`, async ({ browser }, info) => {
    const owner = await browser.newContext({
      viewport: { width, height },
      isMobile: touch,
      hasTouch: touch,
    });
    const guest = await browser.newContext();
    const host = await owner.newPage();
    const friend = await guest.newPage();
    const activate = (target: Locator) => (touch ? target.tap() : target.click());
    try {
      await host.goto('/');
      await expect(host.getByRole('button')).toHaveText(['创建房间', '加入房间']);
      await expect(host.locator('.connection')).toHaveText('已连接');
      await host.screenshot({ path: info.outputPath(`unified-lobby-${name}.png`) });
      await activate(host.getByRole('button', { name: '创建房间', exact: true }));
      await host.getByLabel('你的昵称').fill('房主');
      await activate(host.locator('form').getByRole('button', { name: '创建房间', exact: true }));
      await expect(host.getByRole('button', { name: '一键补齐人机' })).toBeEnabled();
      await expect(host.getByRole('button', { name: '复制邀请链接' })).toBeVisible();
      await friend.goto(host.url());
      await friend.getByLabel('你的昵称').fill('好友');
      await friend.locator('form').getByRole('button', { name: '加入房间', exact: true }).click();
      await expect(host.locator('.seat-card').getByText('好友', { exact: true })).toBeVisible();
      const west = host.getByRole('button', { name: '添加人机（西位）' });
      const picker = host.getByRole('dialog');
      await activate(west);
      await expect(picker.getByLabel('雨雀版本')).toHaveValue('1.0.1');
      await host.screenshot({ path: info.outputPath(`yuque-version-${name}.png`) });
      await activate(picker.getByRole('button', { name: '取消', exact: true }));
      await expect(west).toBeEnabled();
      await activate(west);
      await picker.getByLabel('雨雀版本').selectOption('1.3.1');
      await activate(picker.getByRole('button', { name: '确认', exact: true }));
      await expect(
        friend.locator('.seat-card').getByText('雨雀V1.3.1', { exact: true }),
      ).toBeVisible();
      await expect(
        friend.getByRole('button', { name: /添加人机|移除人机|一键补齐人机/ }),
      ).toHaveCount(0);
      const remove = host.getByRole('button', { name: '移除人机（西位）' });
      await expect(remove).toBeEnabled();
      const box = (await remove.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(32);
      await expect(host.locator('.app-viewport')).toHaveClass(
        name === 'portrait' ? /app-viewport--rotated/ : /^(?!.*app-viewport--rotated)/,
      );
      await host.screenshot({ path: info.outputPath(`mixed-room-${name}.png`) });
      await activate(remove);
      await expect(west).toBeEnabled();
      await activate(west);
      await picker.getByLabel('雨雀版本').selectOption('1.3.1');
      await activate(picker.getByRole('button', { name: '确认', exact: true }));
      await activate(host.getByRole('button', { name: '一键补齐人机' }));
      await expect(picker.getByLabel('雨雀版本')).toHaveValue('1.0.1');
      await activate(picker.getByRole('button', { name: '确认', exact: true }));
      await expect(host.getByRole('button', { name: '一键补齐人机' })).toBeDisabled();
      await expect(
        friend.locator('.seat-card').getByText('雨雀V1.0.1', { exact: true }),
      ).toHaveCount(1);
      await expect(
        friend.locator('.seat-card').getByText('雨雀V1.3.1', { exact: true }),
      ).toHaveCount(1);
      await activate(host.getByRole('button', { name: '准备好了', exact: true }));
      await friend.getByRole('button', { name: '准备好了', exact: true }).click();
      await expect(host.getByLabel('麻将桌')).toBeVisible();
      await expect(
        host.locator('.player-badge').getByText('雨雀V1.3.1', { exact: true }),
      ).toHaveCount(1);
      await expect(
        host.getByRole('button', { name: /添加人机|移除人机|一键补齐人机/ }),
      ).toHaveCount(0);
      if (name === 'desktop') {
        await host.screenshot({ path: info.outputPath('mixed-room-table.png') });
        await friend.reload();
        await expect(friend.getByLabel('麻将桌')).toBeVisible();
        await expect(
          friend.locator('.player-badge').getByText('雨雀V1.3.1', { exact: true }),
        ).toHaveCount(1);
        await friend.getByRole('button', { name: '房间选项', exact: true }).last().click();
        await friend.getByRole('button', { name: '暂离房间，返回大厅' }).click();
        await friend.getByRole('button', { name: '确认暂离' }).click();
        await expect(host.getByRole('alert')).toContainText('牌局已暂停');
        await friend.getByRole('button', { name: '返回原房间' }).click();
        await expect(host.getByRole('alert')).toHaveCount(0);
        await friend.getByRole('button', { name: '房间选项', exact: true }).last().click();
        await friend.getByRole('button', { name: '提前结束本将', exact: true }).click();
        await friend.getByRole('button', { name: '确认结束', exact: true }).click();
        await expect(host.locator('.ranking')).toContainText('雨雀V1.3.1（西位）');
        await expect(host.locator('.ranking')).toContainText('雨雀V1.0.1（北位）');
        await host.getByRole('button', { name: '再来一将', exact: true }).click();
        await expect(
          host.locator('.seat-card').getByText('雨雀V1.3.1', { exact: true }),
        ).toHaveCount(1);
      }
    } finally {
      await Promise.all([owner.close(), guest.close()]);
    }
  });
}
