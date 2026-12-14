import { test, expect } from '@playwright/test';
import { createNanjingMahjongDeck } from '@nanjing-mahjong/game-core';
import { createRoom, execute } from '../../cloud/commands';
import { advance, apply, view } from '../../apps/server/src/table';
import { threeMouthRoom } from '../../apps/server/test/three-mouth-fixture';
import type { RoomCommand, RoomEvent } from '@nanjing-mahjong/shared-types';

for (const selfDraw of [false, true]) {
  test(`three-mouth ${selfDraw ? 'self-draw' : 'discard'} choices survive refresh and show the responsible payer`, async ({
    browser,
  }, info) => {
    const sessions = ['p0', 'p1', 'p2', 'p3'],
      online = new Set(sessions);
    const room = { ...createRoom('p0', '玩家0'), ...threeMouthRoom(selfDraw) };
    const { players } = room.match!.currentHand;
    players[1] = {
      ...players[1]!,
      flowers: createNanjingMahjongDeck()
        .filter((tile) => tile.category === 'flower')
        .slice(0, 1),
    };
    if (!selfDraw) {
      apply(room, { type: 'DISCARD_TILE', tileId: 'tong-8-1' });
      advance(room);
    }
    const contexts = await Promise.all(
      sessions.map((_, i) =>
        browser.newContext(
          !selfDraw && i === 1
            ? {
                hasTouch: true,
                isMobile: true,
                viewport: { width: 844, height: 390 },
              }
            : {},
        ),
      ),
    );
    try {
      const pages = await Promise.all(
        contexts.map(async (context, i) => {
          await context.route('**/api/**', async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
            if (path === '/api/session') return route.fulfill({ json: { roomId: room.id } });
            if (path === '/api/command') {
              const data = route.request().postDataJSON() as {
                event: RoomEvent;
                command: RoomCommand;
              };
              execute(room, data.event, data.command, sessions[i]!, online);
              return route.fulfill({
                json: {
                  ack: { commandId: data.command.commandId, ok: true },
                  state: view(room, sessions[i]!, online, room.secret),
                },
              });
            }
            return route.fulfill({
              json: { state: view(room, sessions[i]!, online, room.secret) },
            });
          });
          const page = await context.newPage();
          await page.goto('/');
          return page;
        }),
      );
      const actor = pages[1]!;
      await actor.reload();
      await expect(actor.getByRole('button', { name: '胡', exact: true })).toBeVisible();
      await expect(actor.getByRole('button', { name: /^(杠|碰)$/ })).toHaveCount(0);
      if (!selfDraw) {
        await expect(actor.getByRole('button', { name: '过', exact: true })).toBeVisible();
        await expect(actor.locator('.turn-banner')).toHaveText('请选择响应操作');
        await expect(actor.locator('.river .tile.latest')).toBeVisible();
        const discarder = pages[2]!;
        await expect(discarder.locator('.river .tile.latest')).toBeVisible();
        await expect(
          discarder.locator('.turn-banner, .response-source, .player-badge.active'),
        ).toHaveCount(0);
        await actor.screenshot({ path: info.outputPath('phone-response.png') });
      }
      await actor.getByRole('button', { name: '胡', exact: true }).click();
      for (const page of pages) {
        await expect(page.getByText('三嘴包子', { exact: false }).first()).toBeVisible();
        await page.locator('.hand-score-details > summary').click();
        await expect(page.getByText(/由玩家0承包三份付款/).first()).toBeVisible();
        await expect(page.locator('.hand-result .score-total')).toContainText('1 笔付款');
        await expect(page.locator('.hand-result .score-equation code')).toHaveText(
          selfDraw ? '(10+80+2)×2×3=552' : '(10+30+2)×2×3=252',
        );
        const paid = selfDraw ? 555 : 255;
        await expect(page.locator('.hand-result .score-payments li')).toHaveCount(1);
        await expect(page.locator('.hand-result .score-payments li b')).toContainText(String(paid));
        await expect(page.locator('.hand-deltas [data-seat="0"]')).toContainText(`-${paid} 分`);
        await expect(page.locator('.hand-deltas [data-seat="1"]')).toContainText(`+${paid} 分`);
      }
      await actor.screenshot({
        path: info.outputPath('three-mouth-settlement.png'),
        fullPage: true,
      });
      await actor.locator('.hand-result .score-payments').scrollIntoViewIfNeeded();
      await expect(actor.locator('.hand-result .score-equation code')).toBeInViewport();
      await actor.screenshot({ path: info.outputPath('three-mouth-payments.png') });
      expect(room.match!.currentHand.players[1]!.melds).toHaveLength(3);
      expect(room.scores).toHaveLength(1);
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
    }
  });
}
