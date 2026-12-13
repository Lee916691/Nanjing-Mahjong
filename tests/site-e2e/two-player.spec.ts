import { test, expect } from '@playwright/test';
import { createRoom, execute } from '../../cloud/commands';
import { apply, start, view } from '../../apps/server/src/table';
import { prepareTwoPlayerWin } from '../../apps/server/test/two-player-fixture';
import type { RoomCommand, RoomEvent } from '@nanjing-mahjong/shared-types';

test('legal two-player fixtures continue the eighth turn, then finish with two confirmations and the saved bonus', async ({
  browser,
}) => {
  const sessions = ['duo-a', 'duo-b'];
  const online = new Set(sessions);
  const room = createRoom(sessions[0]!, '玩家一', 'nanjing-open-duo');
  room.members[1] = { session: sessions[1]!, name: '玩家二', ready: true, joined: 1 };
  start(room);
  const contexts = await Promise.all(sessions.map(() => browser.newContext()));
  try {
    const pages = await Promise.all(
      contexts.map(async (context, index) => {
        await context.route('**/api/**', async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
          if (path === '/api/session') return route.fulfill({ json: { roomId: room.id } });
          if (path === '/api/command') {
            const data = route.request().postDataJSON() as {
              event: RoomEvent;
              command: RoomCommand;
            };
            execute(room, data.event, data.command, sessions[index]!, online);
            return route.fulfill({
              json: {
                ack: { commandId: data.command.commandId, ok: true },
                state: view(room, sessions[index]!, online, room.secret),
              },
            });
          }
          return route.fulfill({
            json: { state: view(room, sessions[index]!, online, room.secret) },
          });
        });
        const page = await context.newPage();
        await page.goto('/');
        return page;
      }),
    );
    for (let hand = 1; hand <= 9; hand++) {
      const turn = Math.min(hand, 8);
      expect(room.match!.effectiveDealerTurn).toBe(turn);
      const winner = prepareTwoPlayerWin(room, hand === 8);
      apply(room, { type: 'DRAW_TILE' });
      room.epoch++;
      room.revision++;
      await expect(pages[winner]!.locator('.hand .tile')).toHaveCount(14);
      await pages[winner]!.getByRole('button', { name: '胡', exact: true }).click();
      if (hand === 9) break;
      if (hand === 8) {
        expect(room.match!.effectiveDealerTurn).toBe(8);
        expect(room.match!.completedHands.at(-1)?.reason).toBe('final-turn-continuation');
      }
      for (const page of pages) {
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(page.locator('.hand-deltas > div')).toHaveCount(2);
        await expect(page.locator('.result-winner .winning-tile')).toBeVisible();
        await expect(page.locator('.hand-score-details')).not.toHaveAttribute('open');
        await page.locator('.hand-score-details > summary').click();
        await expect(
          page.getByRole('dialog').getByText('自摸加花 2 花', { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: '确认下一手 · 0/2', exact: true }),
        ).toBeVisible();
      }
      await pages[0]!.getByRole('button', { name: /确认下一手/ }).click();
      await expect(
        pages[1]!.getByRole('button', { name: '确认下一手 · 1/2', exact: true }),
      ).toBeVisible();
      await pages[1]!.reload();
      await expect(
        pages[1]!.getByRole('button', { name: '确认下一手 · 1/2', exact: true }),
      ).toBeVisible();
      await pages[1]!.getByRole('button', { name: /确认下一手/ }).click();
      for (const page of pages)
        await expect(page.getByRole('heading', { name: `第 ${hand + 1} 手` })).toBeVisible();
    }
    for (const page of pages) await expect(page.locator('.final-panel')).toBeVisible();
    expect(room.status).toBe('completed');
    expect(room.match!.completedHands).toHaveLength(9);
    expect(room.match!.effectiveDealerTurn).toBe(8);
    expect(room.match!.cumulativeScores.reduce((sum, score) => sum + score, 0)).toBe(2000);
    expect(room.remainingMs).toBeNull();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
