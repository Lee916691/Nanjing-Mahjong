import { test, expect, type Page } from '@playwright/test';
import { apply, view } from '../../apps/server/src/table';
import { hongRoom } from '../../apps/server/test/hongzhong-fixture';

async function mountHong(page: Page, fixture: ReturnType<typeof hongRoom>, session: string) {
  const { room, online } = fixture;
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { roomId: room.id } });
    if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: { state: view(room, session, online, 'secret') } });
  });
  await page.goto('/');
  await expect(page.locator('.hand')).toBeVisible();
}

for (const codes of ['25中3', '25中']) {
  test(`stacks, spreads and flips all ${codes.length} horses together`, async ({ page }, info) => {
    const fixture = hongRoom(codes, 1, true);
    await mountHong(page, fixture, codes.length === 4 ? '2' : '3');
    apply(fixture.room, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
    fixture.room.revision++;
    const cards = page.locator('.horse-reveal .horse-card');
    await expect(cards).toHaveCount(codes.length);
    await expect(page.locator('.horse-reveal')).toHaveCSS('opacity', '1');
    const frame = (time: number) =>
      cards.evaluateAll(
        (nodes, ms) =>
          nodes.map((node) => {
            const animation = node.getAnimations()[0]!;
            animation.pause();
            animation.currentTime = ms;
            const rect = node.getBoundingClientRect();
            const matrix = new DOMMatrix(getComputedStyle(node).transform);
            return { x: rect.left, width: rect.width, facing: matrix.m11 };
          }),
        time,
      );
    const stack = await frame(1100);
    expect(
      stack.every((card) => card.facing < 0 && Math.abs(card.x - stack[0]!.x) < card.width / 2),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath('stack.png') });
    const spread = await frame(1950);
    expect(
      spread.every((card, i) => card.facing < 0 && (!i || card.x > spread[i - 1]!.x + card.width)),
    ).toBe(true);
    expect(await frame(2750)).toEqual(spread);
    await page.screenshot({ path: info.outputPath('backs.png') });
    const flip = await frame(3100);
    expect(
      flip.every((card) => Math.abs(card.facing) < 0.9 && card.facing === flip[0]!.facing),
    ).toBe(true);
    const open = await frame(3500);
    expect(open.every((card) => card.facing === 1)).toBe(true);
    await expect(cards.locator('.matching')).toHaveCount(2);
  });
}

for (const final of [false, true]) {
  test(
    final
      ? 'six misses on the final hand show zero hits before net rankings'
      : 'shows discard waits and the same horse reveal to a non-winner',
    async ({ page }, info) => {
      const fixture = hongRoom(final ? '234678' : '25中379', final ? 16 : 1);
      const { room } = fixture;
      const session = final ? '0' : '1';
      if (!final) await page.setViewportSize({ width: 740, height: 360 });
      await mountHong(page, fixture, session);
      const waits = page.locator('.hong-waits');
      if (final) {
        const tile = page.locator('.hand .tile.drawn');
        await expect(tile).toHaveAttribute('data-ready', 'true');
        await tile.click();
        await expect(waits).toContainText('打 2万');
        await page.screenshot({ path: info.outputPath('preview.png') });
        await page.getByRole('button', { name: '取消选择' }).click();
        await expect(waits).toHaveCount(0);
      } else {
        await expect(waits).toContainText('听牌');
        await page.screenshot({ path: info.outputPath('waits.png') });
      }
      apply(room, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
      room.revision++;
      const reveal = page.locator('.horse-reveal');
      await expect(reveal).toBeVisible();
      await expect(waits).toHaveCount(0);
      await expect(reveal.locator('.tile')).toHaveCount(6);
      await expect(reveal.locator('.matching')).toHaveCount(final ? 0 : 3);
      await expect(reveal).toContainText(final ? '中 0 张' : '中 3 张');
      if (final) await expect(reveal).toContainText('按 6 马计分');
      if (!final) {
        await expect(reveal.locator('.tile.matching').first()).toHaveCSS(
          'outline-color',
          'rgb(255, 206, 83)',
        );
        await expect(page.locator('.player-identity > b').first()).toHaveCSS('opacity', '0');
        await expect(reveal.locator('.horse-total')).toHaveCSS('opacity', '0');
      }
      await expect(reveal.locator('.horse-total')).toHaveCSS('opacity', '1', { timeout: 6000 });
      await page.screenshot({ path: info.outputPath('reveal.png') });
      if (final) {
        await expect(page.locator('.ranking b')).toHaveText(['+210', '-70', '-70', '-70']);
      } else {
        await expect(page.locator('.hand-result .horse-summary').first()).toContainText('中 3 张');
        await page.reload();
        await expect(page.locator('.hand-result .horse-summary').first()).toBeVisible();
        await expect(reveal).toHaveCount(0);
        await page.locator('.hand-result .horse-summary').scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('review.png') });
      }
    },
  );
}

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
