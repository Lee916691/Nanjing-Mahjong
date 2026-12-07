import { expect, test } from '@playwright/test';
import type { RoomCommand, RoomEvent } from '@nanjing-mahjong/shared-types';
import { anGangRoom, eventRoom } from '../../apps/server/test/event-fixture';
import { restoreRoomRules, view } from '../../apps/server/src/table';
import { execute } from '../../cloud/commands';

test('approved public racks and drawn tile backs match their seats', async ({ page }, info) => {
  const state = view(eventRoom(), 'p0', new Set(['p0', 'p1', 'p2', 'p3']), 'public-layout');
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { roomId: state.id } });
    if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: { state } });
  });
  const tiles = Array.from({ length: 4 }, () => ({ family: 'wind', label: '东' }));
  const cases = [
    { owner: 0, from: 3, turn: -90, axis: 'x', claimAtStart: true, extraAtStart: false },
    { owner: 0, from: 2, turn: 0, axis: 'x', claimAtStart: null, extraAtStart: false },
    { owner: 0, from: 1, turn: 90, axis: 'x', claimAtStart: false, extraAtStart: true },
    { owner: 1, from: 2, turn: 0, axis: 'y', claimAtStart: true, extraAtStart: false },
    { owner: 2, from: 0, turn: 180, axis: 'x', claimAtStart: null, extraAtStart: true },
  ] as const;
  await page.goto('/');
  await expect(page.locator('.table--jinling')).toBeVisible();
  for (const fixture of cases) {
    const player = state.players[fixture.owner]!;
    player.flowers = [{ family: 'flower', label: '梅' }];
    const meld = {
      kind: 'peng',
      tiles: tiles.slice(0, 3),
      fromSeat: fixture.from,
      claimedTileIndex: 0,
    };
    player.melds = [meld];
    state.revision++;
    const rack = page.locator(`[data-owner="${fixture.owner}"] .meld`);
    await expect(rack).toHaveAttribute('data-meld-kind', 'peng');
    const layout = () =>
      rack.locator('.meld-slot:not(.meld-extra)').evaluateAll((slots) =>
        slots.map((slot) => {
          const tile = slot.firstElementChild!;
          const matrix = new DOMMatrixReadOnly(getComputedStyle(tile).transform);
          const rect = tile.getBoundingClientRect();
          const turn = Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI);
          return { x: rect.x, y: rect.y, turn, called: slot.classList.contains('called') };
        }),
      );
    const plainTurn = [0, -90, 180][fixture.owner];
    await expect
      .poll(async () => {
        const slots = await layout();
        return (
          slots.length === 3 &&
          slots.every((tile) => tile.turn === (tile.called ? fixture.turn : plainTurn))
        );
      })
      .toBe(true);
    await rack.locator('.meld-slot:not(.meld-extra) > .tile').evaluateAll(async (tiles) => {
      await Promise.allSettled(
        tiles.flatMap((tile) => tile.getAnimations().map((a) => a.finished)),
      );
    });
    const before = await layout();
    const flower = page.locator(`[data-owner="${fixture.owner}"] .flower-tiles .tile`);
    expect(
      await flower.evaluate((node) => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        return Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI);
      }),
    ).toBe(plainTurn);
    const coordinates = before.map((tile) => tile[fixture.axis]).sort((a, b) => a - b);
    const called = before.find((tile) => tile.called)![fixture.axis];
    expect(called).toBe(
      coordinates[fixture.claimAtStart === null ? 1 : fixture.claimAtStart ? 0 : 2],
    );
    player.melds = [{ ...meld, kind: 'bu-gang', tiles }];
    state.revision++;
    await expect(rack).toHaveAttribute('data-meld-kind', 'bu-gang');
    await expect.poll(layout).toEqual(before);
    const extra = (await rack.locator('.meld-extra .tile').boundingBox())![fixture.axis];
    expect(fixture.extraAtStart ? extra < coordinates[0]! : extra > coordinates[2]!).toBe(true);
    player.melds = [];
  }
  expect((await page.locator('.player-open').allTextContents()).join('')).not.toMatch(/花牌|碰|杠/);
  for (const seat of [1, 2, 3]) {
    const player = state.players[seat]!;
    player.handCount = 14;
    player.hasDrawnTile = true;
    state.revision++;
    const hand = page.locator(`.seat-region--${seat} .standing-hand`);
    await expect(hand.locator('.tile-back')).toHaveCount(14);
    await expect(hand.locator('.drawn-back')).toHaveCount(1);
    expect(
      await hand
        .locator('.drawn-back')
        .evaluate((tile: SVGGraphicsElement) => tile.getBBox().width),
    ).toBeGreaterThan(0);
    expect(
      await hand.locator('.drawn-back').evaluate((tile) => {
        const measure = (item: Element) => {
          const matrix = (item as SVGGraphicsElement).transform.baseVal.consolidate()!.matrix;
          return matrix.f === 0 ? matrix.e : matrix.f;
        };
        const positions = [
          ...tile.parentElement!.querySelectorAll('.tile-back:not(.drawn-back)'),
        ].map(measure);
        const drawn = measure(tile);
        const distances = positions.map((position) => Math.abs(position - drawn));
        return Math.min(...distances) / Math.abs(positions[0]! - positions[1]!);
      }),
    ).toBeCloseTo(1.9);
    if (seat === 3) await page.screenshot({ path: info.outputPath('standing-drawn-tiles.png') });
    delete player.hasDrawnTile;
    player.handCount = 13;
    state.revision++;
    await expect(hand.locator('.drawn-back')).toHaveCount(0);
  }
});

test('four viewpoints share public kong faces and back/face/face/back through recovery and settlement', async ({
  browser,
}, info) => {
  const room = {
    ...anGangRoom(),
    cloudFormat: 1 as const,
    secret: 'public-tiles-browser',
    clockAt: null,
  };
  const online = new Set(['p0', 'p1', 'p2', 'p3']);
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext()));
  const network = { enabled: true };
  const responses: string[] = [];
  try {
    const pages = await Promise.all(
      contexts.map(async (context, seat) => {
        await context.route('**/api/**', async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/api/session') return route.fulfill({ json: { roomId: room.id } });
          if (!network.enabled) return route.abort();
          if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
          let ack;
          if (path === '/api/command') {
            const data = route.request().postDataJSON() as {
              event: RoomEvent;
              command: RoomCommand;
            };
            execute(room, data.event, data.command, `p${seat}`, online);
            ack = { commandId: data.command.commandId, ok: true };
          }
          const raw = JSON.stringify({
            state: view(room, `p${seat}`, online, room.secret),
            ...(ack ? { ack } : {}),
          });
          if (room.match!.currentHand.players[0]!.melds.length) responses.push(raw);
          return route.fulfill({ contentType: 'application/json', body: raw });
        });
        const page = await context.newPage();
        await page.goto('/');
        return page;
      }),
    );
    await pages[0]!.getByRole('button', { name: '杠', exact: true }).click();
    for (const [self, page] of pages.entries()) {
      const meld = page.locator('[data-owner="0"] .meld[aria-label="暗杠 1万"]');
      await expect(meld).toBeVisible();
      await expect(meld.locator('.meld-slot')).toHaveCount(4);
      expect(
        await meld
          .locator('.meld-slot')
          .evaluateAll((slots) =>
            slots.map((slot) =>
              slot.querySelector('.tile-back')
                ? 'back'
                : slot.querySelector('[data-face]')?.getAttribute('data-face'),
            ),
          ),
      ).toEqual(['back', '1万', '1万', 'back']);
      const direction = ['row', 'column-reverse', 'row-reverse', 'column'][(4 - self) % 4];
      await expect(meld).toHaveCSS('flex-direction', direction!);
      await expect(meld.locator('.tile-face path').first()).toBeVisible();
      await page.locator('.table-history > summary').click();
      await expect(page.locator('.table-history')).toContainText('暗杠成立：1万');
    }
    await pages[0]!.screenshot({ path: info.outputPath('concealed-kong-self.png') });
    await pages[1]!.screenshot({ path: info.outputPath('concealed-kong-opponent.png') });
    Object.assign(room, restoreRoomRules(JSON.parse(JSON.stringify(room)) as typeof room));
    await pages[1]!.reload();
    await expect(
      pages[1]!.locator('[data-owner="0"] .meld[aria-label="暗杠 1万"] .tile-back'),
    ).toHaveCount(2);
    network.enabled = false;
    await expect(pages[2]!.locator('.connection')).toContainText('正在重连', { timeout: 8000 });
    network.enabled = true;
    await expect(pages[2]!.locator('.connection')).toHaveText('已连接', { timeout: 8000 });
    await expect(
      pages[2]!.locator('[data-owner="0"] .meld[aria-label="暗杠 1万"] .tile-back'),
    ).toHaveCount(2);
    for (const raw of responses) {
      expect(raw).not.toMatch(/wan-1-[1-4]/);
      const state = JSON.parse(raw).state;
      expect(
        JSON.stringify(state.players.flatMap((player: { melds: unknown[] }) => player.melds)),
      ).not.toMatch(/"id"\s*:/);
    }
    await pages[0]!.getByRole('button', { name: '胡', exact: true }).click();
    for (const page of pages) {
      await expect(page.locator('.hand-result')).toBeVisible();
      await page.locator('.hand-score-details > summary').click();
      await expect(page.locator('.hand-result .meld-group [data-face="1万"]')).toHaveCount(4);
    }
    room.status = 'completed';
    room.revision++;
    for (const page of pages) {
      await expect(page.locator('.final-panel')).toBeVisible();
      await expect(page.locator('.final-hand-details .meld-group [data-face="1万"]')).toHaveCount(
        4,
      );
    }
    for (const raw of responses) {
      expect(raw).not.toMatch(/wan-1-[1-4]/);
      expect(JSON.stringify(JSON.parse(raw).state.scores)).not.toMatch(/"id"\s*:/);
    }
    expect(
      room.scores.find((score) => score.winningHand)!.winningHand!.melds[0]!.tiles[0]!.id,
    ).toBe('wan-1-1');
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('necessary hand IDs still select and submit a real discard after a concealed kong', async ({
  page,
}) => {
  const room = {
    ...anGangRoom(),
    cloudFormat: 1 as const,
    secret: 'public-tiles-discard',
    clockAt: null,
  };
  const online = new Set(['p0', 'p1', 'p2', 'p3']);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { roomId: room.id } });
    if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
    let ack;
    if (path === '/api/command') {
      const data = route.request().postDataJSON() as { event: RoomEvent; command: RoomCommand };
      execute(room, data.event, data.command, 'p0', online);
      ack = { commandId: data.command.commandId, ok: true };
    }
    return route.fulfill({
      json: { state: view(room, 'p0', online, room.secret), ...(ack ? { ack } : {}) },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '杠', exact: true }).click();
  await page.locator('.hand').getByRole('button', { name: '东', exact: true }).last().click();
  await page.getByRole('button', { name: '出牌', exact: true }).click();
  await expect(page.locator('.tile.latest')).toHaveAttribute('data-face', '东');
  expect(room.tableEvents.some((event) => event.type === 'tile-discarded')).toBe(true);
  expect(room.match!.currentHand.players[0]!.melds[0]!.tiles.map((tile) => tile.id)).toEqual(
    [1, 2, 3, 4].map((copy) => `wan-1-${copy}`),
  );
});
