import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { CommandAck, RoomCommand, RoomEvent } from '@nanjing-mahjong/shared-types';
import { createGame, createMatch, createNanjingMahjongDeck } from '@nanjing-mahjong/game-core';
import type { OrdinaryHandTile, Meld } from '@nanjing-mahjong/game-core';
import { apply, newRoom, view } from '../../apps/server/src/table';
import type { SavedRoom } from '../../apps/server/src/table';
import { execute, PublicError } from '../../cloud/commands';
import {
  anGangRoom,
  buGangRoom,
  eventRoom,
  ordinary,
  setEventHand,
} from '../../apps/server/test/event-fixture';
import {
  completeTwoPlayerWin,
  prepareTwoPlayerWin,
  twoPlayerRoom,
} from '../../apps/server/test/two-player-fixture';
import { settlementRoom } from '../web/hand-result-fixture';

test.use({ hasTouch: true, isMobile: true });

async function expectSharedScreen(page: Page) {
  const { width, height } = page.viewportSize()!;
  const portrait = width < height;
  await expect(page.locator('.app-viewport--touch')).toHaveCount(1);
  const screen = page.locator('.app-screen');
  await expect
    .poll(() =>
      screen.evaluate((node) => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        const rect = node.getBoundingClientRect();
        const viewport = node.parentElement!;
        const bounds = viewport.getBoundingClientRect();
        const safe = getComputedStyle(viewport);
        return {
          angle: Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI),
          edges: [
            rect.top - bounds.top - parseFloat(safe.paddingTop),
            bounds.right - rect.right - parseFloat(safe.paddingRight),
            bounds.bottom - rect.bottom - parseFloat(safe.paddingBottom),
            rect.left - bounds.left - parseFloat(safe.paddingLeft),
          ].map((edge) => Math.round(Math.abs(edge))),
        };
      }),
    )
    .toEqual({ angle: portrait ? 90 : 0, edges: [0, 0, 0, 0] });
  return screen.evaluate((node) => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
    return Math.hypot(matrix.a, matrix.b);
  });
}

async function expectFourSidedRivers(page: Page) {
  const center = (await page.locator('.table-center').boundingBox())!;
  const status = (await page.locator('.turn-banner').boundingBox())!;
  const remaining = (await page.locator('.remaining-tiles').boundingBox())!;
  expect(remaining.y + remaining.height).toBeLessThanOrEqual(status.y + 1);
  const rivers = page.locator('.river .discard-grid');
  const [own, right, across, left] = await Promise.all(
    Array.from({ length: 4 }, (_, seat) =>
      page.locator(`.river--${seat} .discard-grid`).boundingBox(),
    ),
  );
  await expect(rivers).toHaveCount(4);
  expect(own!.y).toBeGreaterThanOrEqual(center.y + center.height - 1);
  expect(across!.y + across!.height).toBeLessThanOrEqual(center.y + 1);
  expect(left!.x + left!.width).toBeLessThanOrEqual(center.x + 1);
  expect(right!.x).toBeGreaterThanOrEqual(center.x + center.width - 1);
  await expect(page.locator('.last-discard-note')).toHaveCount(0);
  await expect(page.locator('.river .tile.latest')).toHaveCount(1);
  await expect(page.locator('.jinling-wind.is-current')).toHaveCount(1);
  await expect(page.locator('.player-open .owned-label')).toHaveCount(0);
  for (const [seat, angle] of [0, -90, 180, 90].entries()) {
    const river = page.locator(`.river--${seat} .discard-grid`);
    expect(
      await river.evaluate((node) => {
        const style = getComputedStyle(node);
        const matrix = new DOMMatrixReadOnly(
          style.transform === 'none' ? undefined : style.transform,
        );
        const degrees = Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI);
        return degrees === -180 ? 180 : degrees;
      }),
    ).toBe(angle);
    await expect(river).toHaveCSS('grid-template-columns', /^(\d+(\.\d+)?px ?){8}$/);
    expect(
      await river.evaluate((node) => {
        const grid = node.getBoundingClientRect();
        return (
          [...node.children].every((tile) => {
            const rect = tile.getBoundingClientRect();
            return (
              rect.left >= grid.left &&
              rect.top >= grid.top &&
              rect.right <= grid.right &&
              rect.bottom <= grid.bottom
            );
          }) &&
          node.scrollHeight <= node.clientHeight &&
          node.scrollWidth <= node.clientWidth
        );
      }),
    ).toBe(true);
  }
}

async function mount(page: Page, saved: SavedRoom, self = 0) {
  const room = { ...saved, cloudFormat: 1 as const, secret: 'mobile-fixture', clockAt: null };
  const online = new Set(room.members.flatMap((member) => (member ? [member.session] : [])));
  const session = room.members[self]!.session;
  const commands: RoomCommand[] = [];
  const receipts = new Map<string, CommandAck>();
  const control = { network: true, hold: null as Promise<void> | null, drop: false, sessions: 0 };
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') {
      control.sessions++;
      return route.fulfill({ json: { roomId: room.id } });
    }
    if (!control.network) return route.abort();
    if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
    if (path === '/api/command') {
      const { event, command } = route.request().postDataJSON() as {
        event: RoomEvent;
        command: RoomCommand;
      };
      commands.push(command);
      await control.hold;
      let ack = receipts.get(command.commandId);
      if (!ack) {
        try {
          execute(room, event, command, session, online);
          ack = { commandId: command.commandId, ok: true };
        } catch (error) {
          if (!(error instanceof PublicError)) throw error;
          ack = {
            commandId: command.commandId,
            ok: false,
            error: { code: error.code, message: error.message },
          };
        }
        receipts.set(command.commandId, ack);
      }
      if (control.drop) {
        control.drop = false;
        return route.abort();
      }
      return route.fulfill({ json: { ack, state: view(room, session, online, room.secret) } });
    }
    return route.fulfill({ json: { state: view(room, session, online, room.secret) } });
  });
  await page.goto('/');
  await expect(page.getByLabel('麻将桌')).toBeVisible();
  return { room, online, control, commands };
}

// A conserved 144-tile layout fixture, including dense public areas. Not a natural played match.
function denseRoom(duo: boolean, riverCounts = duo ? [25, 25] : [17, 15, 15, 15]) {
  const room = newRoom('p0', '金陵手机玩家', duo ? 'nanjing-open-duo' : 'nanjing-open');
  const count = duo ? 2 : 4;
  room.members = Array.from({ length: count }, (_, seat) => ({
    session: `p${seat}`,
    name: `${seat}甲乙丙丁戊己庚辛壬癸子丑寅卯辰`,
    ready: true,
    joined: seat,
  }));
  const deck = createNanjingMahjongDeck();
  const take = (face?: string) => {
    const index = deck.findIndex(
      (tile) => tile.category !== 'flower' && (!face || tile.id.startsWith(face)),
    );
    if (index < 0) throw new Error('Fixture deck exhausted');
    return deck.splice(index, 1)[0] as OrdinaryHandTile;
  };
  const melds: Meld[] = ['wan-7-', 'tong-7-', 'tiao-7-', 'wind-north-'].map((face, index) => ({
    id: `meld-${index + 1}`,
    type: 'an-gang',
    tiles: Array.from({ length: 4 }, () => take(face)),
  }));
  const base = createGame({ ruleSetId: room.ruleSetId });
  const players = base.players.map((player, seat) => {
    const hand = Array.from({ length: seat === 0 ? 14 : seat === 1 ? 1 : 13 }, () => take());
    const flowers = deck.filter((tile) => tile.category === 'flower').slice(0, duo ? 10 : 5);
    flowers.forEach((tile) => deck.splice(deck.indexOf(tile), 1));
    return {
      ...player,
      hand,
      flowers,
      melds: seat === 1 ? melds : [],
      discardPile: [] as typeof player.discardPile,
    };
  });
  players.forEach((player, seat) => {
    player.discardPile = Array.from({ length: riverCounts[seat]! }, () => ({
      tile: take(),
    }));
  });
  const last = players[1]!.discardPile.at(-1)!.tile;
  room.status = 'playing';
  room.match = {
    ...createMatch({ ruleSetId: room.ruleSetId }),
    status: 'playing',
    currentHandStatus: 'playing',
    cumulativeScores: players.map((_, seat) => (seat === 0 ? -1080 : seat === 1 ? 3080 : 1000)),
    currentHand: {
      ...base,
      players,
      wall: deck,
      phase: 'playing',
      turnStage: 'waiting-for-discard',
      nextMeldSequence: 5,
      pendingAction: { type: 'discard', playerIndex: 0, seat: 'east' },
      selfDrawProvenance: {
        playerIndex: 0,
        tileId: players[0]!.hand.at(-1)!.id,
        source: 'wall-head',
      },
      lastDiscard: { tile: last, tileId: last.id, fromPlayerIndex: 1, fromSeat: players[1]!.seat },
    },
  };
  return room;
}

test(`four friends use the rotated lobby and start a phone game through the HTTP service`, async ({
  browser,
}, info) => {
  const contexts = await Promise.all(
    Array.from({ length: 4 }, () =>
      browser.newContext({
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
      }),
    ),
  );
  try {
    const pages = await Promise.all(contexts.map((context) => context.newPage()));
    const host = pages[0]!;
    await host.goto('/');
    await expectSharedScreen(host);
    await host.getByRole('button', { name: '创建房间', exact: true }).tap();
    await expect(host.getByRole('combobox')).toHaveCount(0);
    await expect(host.locator('form')).not.toContainText('双人');
    await host.getByLabel('你的昵称').fill('手机房主');
    await host.getByLabel('自定义房间号（可选）').fill(String(Date.now()).slice(-12));
    await host.screenshot({ path: info.outputPath('phone-rotated-lobby.png') });
    await host.setViewportSize({ width: 844, height: 390 });
    await expectSharedScreen(host);
    await expect(host.getByLabel('你的昵称')).toHaveValue('手机房主');
    await host.screenshot({ path: info.outputPath('phone-landscape-lobby.png') });
    await host.setViewportSize({ width: 390, height: 844 });
    await expectSharedScreen(host);
    await host.locator('form').getByRole('button', { name: '创建房间', exact: true }).tap();
    await expect(host.locator('.seat-card')).toHaveCount(4);
    const seats = await host
      .locator('.seat-grid')
      .evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length);
    expect(seats).toBe(4);
    await host.screenshot({ path: info.outputPath('phone-rotated-waiting.png') });
    for (const [index, page] of pages.entries()) {
      if (index) {
        await page.goto(host.url());
        await page.getByLabel('你的昵称').fill(`手机好友${index}`);
        await page.locator('form').getByRole('button', { name: '加入房间', exact: true }).tap();
      }
      await page.getByRole('button', { name: '准备好了', exact: true }).tap();
    }
    await expect(host.locator('.seat-region')).toHaveCount(4);
    await expectSharedScreen(host);
    await expect(host.getByRole('button', { name: '继续竖屏' })).toHaveCount(0);
    await host.setViewportSize({ width: 844, height: 390 });
    await expectSharedScreen(host);
    await expect(host.locator('.seat-region')).toHaveCount(4);
    await host.reload();
    await expect(host.getByLabel('麻将桌')).toBeVisible();
    await expectSharedScreen(host);
    await host.screenshot({ path: info.outputPath('phone-live-room.png') });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

for (const duo of [false, true]) {
  test(`${duo ? 'two' : 'four'} mobile players retain readable tiles and actions across landscape sizes`, async ({
    page,
  }, info) => {
    await mount(page, denseRoom(duo));
    for (const [width, height] of [
      [640, 320],
      [667, 375],
      [740, 360],
      [844, 390],
      [932, 430],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      const scale = await expectSharedScreen(page);
      const tableScale =
        scale *
        (await page
          .locator('.table-stage')
          .evaluate((node) => Number(getComputedStyle(node).zoom || 1)));
      await expect(page.locator('.seat-region')).toHaveCount(duo ? 2 : 4);
      if (duo) {
        await expect(
          page.locator('.seat-region--1, .seat-region--3, .river--1, .river--3'),
        ).toHaveCount(0);
        const center = (await page.locator('.table-center').boundingBox())!;
        const across = (await page.locator('.river--2').boundingBox())!;
        const own = (await page.locator('.river--0').boundingBox())!;
        expect(across.y + across.height).toBeLessThanOrEqual(center.y + 1);
        expect(own.y).toBeGreaterThanOrEqual(center.y + center.height - 1);
      } else {
        await expectFourSidedRivers(page);
      }
      await expect(page.locator('.hand .tile')).toHaveCount(14);
      await expect(page.locator('.hand .draw-label')).toHaveCount(0);
      if (!duo) {
        const stage = (await page.locator('.table-stage').boundingBox())!;
        expect(Math.abs(stage.width - width!)).toBeLessThan(2);
        expect(Math.abs(stage.height - height!)).toBeLessThan(2);
        await expect(page.locator('.header')).not.toBeVisible();
        expect(
          (await page.locator('.hand .tile').first().boundingBox())!.height / height!,
        ).toBeGreaterThan(0.125);
        expect(
          (await page.locator('.river--0 .tile').first().boundingBox())!.width / tableScale,
        ).toBeGreaterThan(32);
      }
      const hand = page.locator('.hand');
      const size = await hand.locator('.tile').first().boundingBox();
      expect(size!.width / tableScale).toBeGreaterThanOrEqual(36 - 0.5);
      expect(size!.height / tableScale).toBeGreaterThanOrEqual(50 - 0.5);
      expect(await hand.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const action = await page.getByRole('button', { name: '杠', exact: true }).boundingBox();
      expect(action!.width / tableScale).toBeGreaterThanOrEqual(44 - 0.5);
      expect(action!.height / tableScale).toBeGreaterThanOrEqual(44 - 0.5);
      expect(action!.y + action!.height).toBeLessThanOrEqual(height! + 1);
      const buttons = await page.locator('.action-bar button').all();
      for (let index = 1; index < buttons.length; index++) {
        const before = (await buttons[index - 1]!.boundingBox())!;
        const after = (await buttons[index]!.boundingBox())!;
        if (Math.abs(before.y - after.y) < 1)
          expect((after.x - before.x - before.width) / tableScale).toBeGreaterThanOrEqual(8 - 0.5);
      }
      for (const selector of ['.turn-banner', '.action-hint', '.seat-region--0 .player-identity b'])
        expect(
          await page
            .locator(selector)
            .evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
        ).toBeGreaterThanOrEqual(14);
      expect(
        (await page
          .locator(duo ? '.last-discard-tile .tile' : '.river .tile.latest')
          .boundingBox())!.width / tableScale,
      ).toBeGreaterThanOrEqual(28 - 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(
        await page
          .locator('.hand .tile')
          .first()
          .evaluate((node) => getComputedStyle(node.parentElement!).transform),
      ).toBe('none');
      for (const selector of ['.river .tile', '.player-open .tile']) {
        for (const tile of await page.locator(selector).all()) {
          const box = await tile.boundingBox();
          expect(Math.max(box!.width, box!.height) / tableScale).toBeGreaterThanOrEqual(28 - 0.5);
          expect(Math.min(box!.width, box!.height) / tableScale).toBeGreaterThanOrEqual(20 - 0.5);
        }
      }
      await page.screenshot({
        path: info.outputPath(`${duo ? 'duo' : 'four'}-${width}x${height}.png`),
      });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expectSharedScreen(page);
    await page.locator('.hand .tile:enabled').first().tap();
    await expect(page.locator('.hand .selected')).toBeEnabled();
    await page.screenshot({ path: info.outputPath('portrait-rotated.png') });
  });

  test(`${duo ? 'two' : 'four'}-player mouse can inspect a disabled hand on another player's turn`, async ({
    browser,
    baseURL,
  }, info) => {
    for (const self of [0, 1]) {
      const desktop = await browser.newPage({
        baseURL,
        hasTouch: false,
        isMobile: false,
        viewport: { width: 1366, height: 768 },
      });
      try {
        const { commands } = await mount(desktop, denseRoom(duo), self);
        const tiles = desktop.locator('.hand button.tile');
        const tile = tiles.first();
        if (self === 0) {
          await expect(tiles).toHaveCount(14);
          await expect(desktop.locator('.turn-banner span')).toBeVisible();
        } else await expect(tile).toBeDisabled();
        await tile.hover({ force: true });
        await expect(tile).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, -5)');
        await expect(tile).toHaveAttribute('aria-pressed', 'false');
        await desktop.mouse.down();
        await desktop.mouse.up();
        await expect(tile).toHaveAttribute('aria-pressed', String(self === 0));
        if (self === 0) await expect(tile).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, -11)');
        expect(
          await tile.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(b.x + b.width / 2, b.top + 1));
          }),
        ).toBe(true);
        expect(commands).toHaveLength(0);
        await desktop.screenshot({
          path: info.outputPath(self === 0 ? 'own-selected.png' : 'off-turn-hover.png'),
        });
        await desktop.mouse.move(0, 0);
        if (self !== 0) await expect(tile).toHaveCSS('transform', 'none');
      } finally {
        await desktop.close();
      }
    }
  });

  test(`${duo ? 'two' : 'four'}-player hand centers after a concealed kong`, async ({
    browser,
    baseURL,
    page,
  }, info) => {
    const desktop = await browser.newPage({ baseURL, viewport: { width: 1366, height: 768 } });
    try {
      await page.setViewportSize({ width: 844, height: 390 });
      for (const surface of [desktop, page]) {
        const { commands } = await mount(surface, denseRoom(duo));
        const tiles = surface.locator('.hand .tile');
        const stage = surface.locator('.table-stage');
        const badge = surface.locator('.badge--0');
        await expect(tiles).toHaveCount(14);
        const fullFirst = (await tiles.first().boundingBox())!;
        const fullLast = (await tiles.last().boundingBox())!;
        const badgeBox = (await badge.boundingBox())!;
        const stageBox = (await stage.boundingBox())!;
        expect(fullFirst.x).toBeGreaterThanOrEqual(badgeBox.x + badgeBox.width);
        expect(fullLast.x + fullLast.width).toBeLessThan(stageBox.x + stageBox.width);

        const orientations = surface === desktop ? ['desktop'] : ['landscape', 'portrait'];
        for (const orientation of orientations) {
          const rotated = orientation === 'portrait';
          if (rotated) {
            await surface.setViewportSize({ width: 390, height: 844 });
            await expectSharedScreen(surface);
          }
          const axis = rotated ? 'y' : 'x';
          const size = rotated ? 'height' : 'width';
          const row = surface.locator('.seal-row');
          const drawn = surface.locator('.hand .drawn');
          await expect
            .poll(async () => {
              const buttons = (await row.boundingBox())!;
              const tile = (await drawn.boundingBox())!;
              return Math.abs(buttons[axis] + buttons[size] / 2 - tile[axis] - tile[size] / 2);
            })
            .toBeLessThanOrEqual(1);
          await surface.screenshot({ path: info.outputPath(`aligned-actions-${orientation}.png`) });
        }
        if (surface === page) await surface.setViewportSize({ width: 844, height: 390 });
        await surface.getByRole('button', { name: '杠', exact: true }).click();
        await surface.getByRole('button', { name: '一万', exact: true }).press('Enter');
        await expect(tiles).toHaveCount(11);
        await expect(tiles.last()).toHaveClass(/\bdrawn\b/);
        await expect(surface.locator('.self-open [data-meld-kind="an-gang"]')).toHaveCount(1);

        for (const orientation of orientations) {
          const rotated = orientation === 'portrait';
          if (rotated) {
            await surface.setViewportSize({ width: 390, height: 844 });
            await expectSharedScreen(surface);
          }
          const axis = rotated ? 'y' : 'x';
          const size = rotated ? 'height' : 'width';
          await expect
            .poll(async () => {
              const table = (await stage.boundingBox())!;
              const first = (await tiles.first().boundingBox())!;
              const last = (await tiles.last().boundingBox())!;
              return Math.abs(
                (first[axis] + last[axis] + last[size]) / 2 - (table[axis] + table[size] / 2),
              );
            })
            .toBeLessThanOrEqual(1);
          await surface.screenshot({ path: info.outputPath(`centered-hand-${orientation}.png`) });
        }
        await tiles.first().dblclick();
        await expect(tiles).toHaveCount(10);
        expect(commands).toHaveLength(2);
      }
    } finally {
      await desktop.close();
    }
  });

  test(`${duo ? 'two' : 'four'}-player touch confirmation uses the same physical tile and current action`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 320 });
    const { commands, online, room } = await mount(page, denseRoom(duo));
    const hand = page.locator('.hand');
    const first = hand.locator('button').nth(0);
    const second = hand.locator('button').nth(1);
    expect(await first.getAttribute('data-face')).toBe(await second.getAttribute('data-face'));
    await first.tap();
    await second.tap();
    await expect(first).toHaveAttribute('aria-pressed', 'false');
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '取消选择' }).tap();
    await expect(hand.locator('.selected')).toHaveCount(0);

    await second.tap();
    room.epoch++;
    room.revision++;
    await expect(hand.locator('.selected')).toHaveCount(0);
    const target = (await second.boundingBox())!;
    const originalX = Math.round(target.x + target.width / 2);
    const originalY = Math.round(target.y + target.height - 2);
    await page.touchscreen.tap(originalX, originalY);
    expect(commands).toHaveLength(0);
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    const fresh = view(room, 'p0', online, room.secret);
    const expected = fresh.actions.choices.find(
      (choice) => choice.tileId === fresh.players[0]!.hand![1]!.id,
    );
    await page.touchscreen.tap(originalX, originalY);
    await expect.poll(() => commands.length).toBe(1);
    expect(commands[0]!.token).toBe(expected?.token);
    expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
  });

  test(`${duo ? 'two' : 'four'}-player touch drag on a selected hand tile sends no command`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 320 });
    const { commands } = await mount(page, denseRoom(duo));
    const second = page.locator('.hand button').nth(1);
    await second.tap();
    const tile = (await second.boundingBox())!;
    const x = Math.round(tile.x + tile.width / 2);
    const y = Math.round(tile.y + tile.height / 2);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y - 24 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(commands).toHaveLength(0);
  });

  test(`${duo ? 'two' : 'four'}-player fixed landscape scales the desktop geometry and touch dragging keeps the page still`, async ({
    browser,
    page,
  }, info) => {
    const desktop = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    try {
      const computer = await desktop.newPage();
      const saved = denseRoom(duo);
      await mount(computer, structuredClone(saved));
      await page.setViewportSize({ width: 844, height: 390 });
      const { commands } = await mount(page, saved);
      const scale = await expectSharedScreen(page);
      await computer.setViewportSize(
        await page.locator('.app-screen').evaluate((node) => ({
          width: (node as HTMLElement).offsetWidth,
          height: (node as HTMLElement).offsetHeight,
        })),
      );
      const desktopFrame = (await computer.locator('.table-frame').boundingBox())!;
      const phoneFrame = (await page.locator('.table-frame').boundingBox())!;
      if (duo) {
        await expect(
          computer.locator('.seat-region--1, .seat-region--3, .river--1, .river--3'),
        ).toHaveCount(0);
      }
      for (const selector of [
        '.table-toolbar',
        '.table-center',
        '.river--0',
        '.river--2',
        ...(duo ? [] : ['.river--1', '.river--3']),
        '.action-bar',
        '.hand',
      ]) {
        const a = (await computer.locator(selector).boundingBox())!;
        const b = (await page.locator(selector).boundingBox())!;
        expect(Math.abs((b.x - phoneFrame.x) / scale - (a.x - desktopFrame.x))).toBeLessThan(2);
        expect(Math.abs((b.y - phoneFrame.y) / scale - (a.y - desktopFrame.y))).toBeLessThan(2);
        expect(Math.abs(b.width / scale - a.width)).toBeLessThan(2);
      }
      await computer.screenshot({ path: info.outputPath('desktop-fixed-reference.png') });
      await page.screenshot({ path: info.outputPath('phone-fixed-844.png') });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: 8, y: 280 }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 8, y: 120 }],
      });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      expect(
        await page.evaluate(() => [
          scrollX,
          scrollY,
          document.scrollingElement!.scrollHeight - innerHeight,
        ]),
      ).toEqual([0, 0, 0]);
      expect(await page.locator('.table-frame').boundingBox()).toEqual(phoneFrame);
      const river = page.locator('.river--0 .discard-grid');
      const scrollTop = await river.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
        return node.scrollTop;
      });
      expect(scrollTop).toBe(0);
      expect(commands).toEqual([]);
    } finally {
      await desktop.close();
    }
  });
}

for (const duo of [false, true]) {
  test(`long ${duo ? 'two' : 'four'}-player rivers show every discard in both phone orientations`, async ({
    page,
  }) => {
    await mount(page, denseRoom(duo, duo ? [43, 25] : [43, 8, 6, 5]));
    for (const viewport of [
      { width: 844, height: 390 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await expectSharedScreen(page);
      const river = page.locator('.river--0 .discard-grid');
      const tiles = river.locator('.tile');
      await expect(tiles).toHaveCount(43);
      expect(
        await river.evaluate(
          (node) => getComputedStyle(node).gridTemplateColumns.split(' ').length,
        ),
      ).toBe(duo ? 16 : 12);
      await expect(tiles.first()).toBeInViewport({ ratio: 0.99 });
      await expect(tiles.last()).toBeInViewport({ ratio: 0.99 });
      expect(await river.evaluate((node) => node.scrollHeight === node.clientHeight)).toBe(true);
    }
  });
}

test('own flowers stay clear of a crowded upper-seat rack', async ({
  browser,
  baseURL,
  page,
}, info) => {
  const desktop = await browser.newPage({ baseURL, viewport: { width: 1366, height: 768 } });
  try {
    await page.setViewportSize({ width: 844, height: 390 });
    for (const surface of [desktop, page]) {
      const saved = denseRoom(false);
      const hand = saved.match!.currentHand;
      const flowers = hand.players.flatMap((player) => player.flowers);
      const upperMelds = hand.players[1]!.melds.slice(0, 2);
      const distributeFlowers = (ownCount: number) => {
        hand.players = hand.players.map((player, seat) => ({
          ...player,
          flowers:
            seat === 0 ? flowers.slice(0, ownCount) : seat === 3 ? flowers.slice(ownCount) : [],
          melds: seat === 3 ? upperMelds : [],
        }));
      };
      distributeFlowers(1);
      const { room } = await mount(surface, saved);
      const own = surface.locator('.self-open .flower-tiles .tile');
      const upper = surface.locator('.station--3 .flower-tiles .tile');
      for (const count of [1, 19]) {
        if (count === 19) {
          distributeFlowers(count);
          room.revision++;
        }
        await expect(own).toHaveCount(count);
        await expect(upper).toHaveCount(flowers.length - count);
        for (const orientation of surface === desktop ? ['desktop'] : ['landscape', 'portrait']) {
          const rotated = orientation === 'portrait';
          if (surface === page) {
            await surface.setViewportSize(
              rotated ? { width: 390, height: 844 } : { width: 844, height: 390 },
            );
            await expectSharedScreen(surface);
          }
          const geometry = await own.evaluateAll((tiles, rotated) => {
            const stage = tiles[0]!.closest('.table-stage')!;
            const bounds = stage.getBoundingClientRect();
            const neighbors = stage.querySelectorAll(
              '.station--3 :is(.tile, .tile-back), .river--3, .river--0, .hand, .action-bar',
            );
            const flowerBoxes = tiles.map((tile) => tile.getBoundingClientRect());
            const occupied = [...neighbors].map((node) => node.getBoundingClientRect());
            return {
              rows: new Set(flowerBoxes.map((box) => Math.round(rotated ? box.x : box.y))).size,
              clear: flowerBoxes.every(
                (box) =>
                  box.left >= bounds.left &&
                  box.right <= bounds.right &&
                  box.top >= bounds.top &&
                  box.bottom <= bounds.bottom &&
                  occupied.every(
                    (other) =>
                      box.right <= other.left ||
                      box.left >= other.right ||
                      box.bottom <= other.top ||
                      box.top >= other.bottom,
                  ),
              ),
            };
          }, rotated);
          expect(geometry).toEqual({ rows: count === 1 ? 1 : 2, clear: true });
          await surface.screenshot({
            path: info.outputPath(`flowers-${count}-${orientation}.png`),
          });
        }
      }
    }
  } finally {
    await desktop.close();
  }
});

for (const [first, second] of [
  ['an-gang', 'bu-gang'],
  ['bu-gang', 'an-gang'],
]) {
  test(`four-player table offers ${second} after completing ${first}`, async ({ page }, info) => {
    const saved = buGangRoom();
    const state = saved.match!.currentHand;
    state.wall = ['tong-1-4', 'tong-9-4', 'tong-8-4'].map(ordinary);
    state.players = state.players.map((player, seat) =>
      seat === 0
        ? {
            ...player,
            melds: [
              {
                ...player.melds[0]!,
                tiles: [1, 2, 3].map((copy) => ordinary(`tong-7-${copy}`)),
                claimedTileId: 'tong-7-3',
              },
            ],
            buGangDrawProvenance: [{ targetMeldId: 'meld-1', tileId: 'tong-7-4' }],
          }
        : player,
    );
    setEventHand(
      saved,
      0,
      [
        'wan-1-1',
        'wan-1-2',
        'wan-1-3',
        'wan-1-4',
        'wan-2-1',
        'wan-3-1',
        'tiao-8-1',
        'tiao-9-1',
        'tong-6-1',
        'tong-8-1',
        'tong-7-4',
      ].map(ordinary),
    );
    await page.setViewportSize({ width: 844, height: 390 });
    const { commands, room } = await mount(page, saved);
    const gang = page.getByRole('button', { name: '杠', exact: true });
    const target = page.getByRole('button', {
      name: first === 'an-gang' ? '一万' : '七筒',
      exact: true,
    });
    const back = page.getByRole('button', { name: '返回', exact: true });
    await gang.tap();
    await expect(page.locator('.seal-row button')).toHaveText(['一万', '七筒', '‹‹返回']);
    await page.locator('.seal-face').evaluateAll(async (nodes) => {
      await Promise.all(
        nodes.flatMap((node) => node.getAnimations().map((animation) => animation.finished)),
      );
    });
    await page.screenshot({ path: info.outputPath('kong-targets.png') });
    await back.tap();
    await expect(gang).toBeVisible();
    await expect(page.locator('.hand button').first()).toBeEnabled();
    await gang.tap();
    room.epoch++;
    room.revision++;
    await expect(back).toHaveCount(0);
    await gang.tap();
    expect(commands).toHaveLength(0);
    const expected = view(
      room,
      'p0',
      new Set(['p0', 'p1', 'p2', 'p3']),
      room.secret,
    ).actions.choices.find((choice) => choice.kind === first)!;
    // The middle target is under the previous 杠 button. A rapid tap at the same
    // point is deliberately suppressed; make a distinct tap on the left of the face.
    await target.tap({ position: { x: 12, y: 28 } });
    await expect(page.locator('.hand .drawn')).toHaveAttribute('data-face', '8筒');
    expect(commands.map((command) => command.token)).toEqual([expected.token]);
    await gang.tap();
    await expect(page.locator('.hand .drawn')).toHaveAttribute('data-face', '9筒');
    await expect(page.locator('.hand .tile')).toHaveCount(8);
    await expect(page.locator('.self-open [data-meld-kind="an-gang"]')).toHaveCount(1);
    await expect(page.locator('.self-open [data-meld-kind="bu-gang"]')).toHaveCount(1);
    await expect(gang).toHaveCount(0);
    expect(commands).toHaveLength(2);
  });
}

test('two-player kong picker restores hu and leaves the table geometry fixed', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { room, commands } = await mount(page, denseRoom(true));
  const buttons = page.locator('.seal-label');
  await expect(buttons).toHaveText(['杠', '胡']);
  const geometry = () =>
    Promise.all(
      ['.table-stage', '.hand', '.river--0', '.self-open'].map((selector) =>
        page.locator(selector).boundingBox(),
      ),
    );
  const initial = await geometry();
  const gang = page.getByRole('button', { name: '杠', exact: true });
  await gang.focus();
  await page.keyboard.press('Enter');
  await expect(buttons).toHaveText(['一万', '二万', '三万', '返回']);
  expect(await geometry()).toEqual(initial);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.screenshot({ path: info.outputPath('duo-kong-targets.png') });
  await page.keyboard.press('Escape');
  await expect(gang).toBeFocused();
  await expect(buttons).toHaveText(['杠', '胡']);
  await gang.tap();
  await page.getByRole('button', { name: '返回', exact: true }).tap();
  expect(commands).toHaveLength(0);
  const tileId = room.match!.currentHand.players[0]!.hand[0]!.id;
  apply(room, { type: 'DISCARD_TILE', tileId });
  await expect(buttons).toHaveCount(0);
  expect(await geometry()).toEqual(initial);
});

for (const input of ['mouse', 'Enter', 'Space']) {
  test(`desktop ${input} confirmation discards once on the same tile`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    try {
      const page = await context.newPage();
      const { commands } = await mount(page, denseRoom(false));
      const first = page.locator('.hand button').first();
      const discard = page.getByRole('button', { name: '出牌', exact: true });
      await expect(discard).toHaveCount(0);
      await first.focus();
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      expect(commands).toHaveLength(0);
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.action-hint')).not.toContainText('再点这张牌出牌');
      await expect(discard).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(first).toHaveAttribute('aria-pressed', 'false');
      if (input === 'mouse') {
        await first.dblclick();
      } else {
        await page.keyboard.press(input);
        await expect(first).toHaveAttribute('aria-pressed', 'true');
        expect(commands).toHaveLength(0);
        await page.keyboard.press(input);
      }
      await expect.poll(() => commands.length).toBe(1);
    } finally {
      await context.close();
    }
  });
}

test('peng, gang and hu stand out together on desktop and the smallest phone', async ({
  browser,
  page,
}, info) => {
  const responseRoom = () => {
    const room = eventRoom();
    setEventHand(room, 0, [ordinary('wan-1-4')]);
    setEventHand(
      room,
      1,
      [
        'wan-1-1',
        'wan-1-2',
        'wan-1-3',
        'wan-2-1',
        'wan-3-1',
        'tiao-2-1',
        'tiao-3-1',
        'tiao-4-1',
        'tong-2-1',
        'tong-3-1',
        'tong-4-1',
        'wind-east-1',
        'wind-east-2',
      ].map(ordinary),
    );
    apply(room, { type: 'DISCARD_TILE', tileId: 'wan-1-4' });
    return room;
  };
  const desktop = await browser.newContext({
    hasTouch: false,
    isMobile: false,
    viewport: { width: 1366, height: 768 },
  });
  try {
    const desktopPage = await desktop.newPage();
    await page.setViewportSize({ width: 640, height: 320 });
    await mount(desktopPage, responseRoom(), 1);
    const { commands } = await mount(page, responseRoom(), 1);
    for (const [surface, name, viewport] of [
      [desktopPage, 'desktop', { width: 1366, height: 768 }],
      [page, 'phone-landscape', { width: 640, height: 320 }],
      [page, 'phone-rotated', { width: 320, height: 640 }],
    ] as const) {
      await surface.setViewportSize(viewport);
      const bar = surface.locator('.action-bar');
      const seals = bar.locator('.action-seal');
      await expect(seals.locator('.seal-label')).toHaveText(['碰', '杠', '胡', '过']);
      const rotated = viewport.width < viewport.height;
      const mobile = name !== 'desktop';
      const boxes = [];
      for (const [index, color] of [
        '83, 139, 121',
        '226, 187, 115',
        '206, 105, 83',
        '101, 119, 110',
      ].entries()) {
        const button = seals.nth(index);
        await expect(button).toBeEnabled();
        await expect(button).toBeInViewport({ ratio: 0.999 });
        await expect(button.locator('.seal-face')).toHaveCSS('background-image', new RegExp(color));
        const box = (await button.boundingBox())!;
        const [w, h] = rotated ? [box.height, box.width] : [box.width, box.height];
        expect(w).toBeCloseTo(index === 3 ? (mobile ? 48 : 64) : mobile ? 52 : 72, 0);
        expect(h).toBeCloseTo(index === 3 ? (mobile ? 52 : 70) : mobile ? 56 : 78, 0);
        boxes.push(box);
      }
      for (let i = 1; i < boxes.length; i++) {
        const before = boxes[i - 1]!,
          after = boxes[i]!;
        const gap = rotated
          ? after.y - before.y - before.height
          : after.x - before.x - before.width;
        expect(gap).toBeGreaterThanOrEqual(
          (mobile ? 12 : 20) + (i === 3 ? (mobile ? 4 : 6) : 0) - 0.2,
        );
        const x = rotated ? after.x + after.width / 2 : after.x - gap / 2;
        const y = rotated ? after.y - gap / 2 : after.y + after.height / 2;
        expect(
          await surface.evaluate(
            ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('button'),
            [x, y],
          ),
        ).toBe(false);
        await surface.mouse.click(x, y);
      }
      await expect(seals).toHaveCount(4);
      const barBox = (await bar.boundingBox())!;
      const lastBox = boxes.at(-1)!;
      const rowEnd = rotated ? lastBox.y + lastBox.height : lastBox.x + lastBox.width;
      const barEnd = rotated ? barBox.y + barBox.height : barBox.x + barBox.width;
      expect(rowEnd).toBeLessThanOrEqual(barEnd + 1);
      await surface.screenshot({ path: info.outputPath(name + '.png') });
    }
    const ming = page.getByRole('button', { name: '杠', exact: true });
    await ming.dblclick();
    await expect.poll(() => commands.length).toBe(1);
  } finally {
    await desktop.close();
  }
});

test('rotated layout survives hand changes and reconnects without sending commands', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { room, online, control, commands } = await mount(page, anGangRoom());
  await expectSharedScreen(page);
  await page.setViewportSize({ width: 400, height: 800 });
  room.match!.currentHandIndex++;
  room.revision++;
  await expect(page.getByRole('heading', { name: '第 2 手' })).toBeVisible();
  await expectSharedScreen(page);
  online.delete('p2');
  await expect(page.locator('.turn-banner')).toContainText('暂停');
  await page.setViewportSize({ width: 844, height: 390 });
  await expectSharedScreen(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectSharedScreen(page);
  online.add('p2');
  control.network = false;
  await expect(page.locator('.turn-banner')).toContainText('重连');
  control.network = true;
  await expect(page.locator('.turn-banner')).toHaveText('轮到你出牌');
  expect(control.sessions).toBe(1);
  expect(commands).toEqual([]);
  await page.reload();
  await expect(page.getByLabel('麻将桌')).toBeVisible();
  await expectSharedScreen(page);
});

test('touch selection and open panels survive rotation; pending and lost acknowledgements keep the command', async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { control, commands } = await mount(page, anGangRoom());
  const tile = page.locator('.hand .tile:enabled').first();
  await tile.tap();
  await expect(tile).toHaveClass(/selected/);
  await page.getByRole('button', { name: '取消选择', exact: true }).tap();
  await expect(page.locator('.hand .selected')).toHaveCount(0);
  await tile.tap();
  await page.locator('.table-history > summary').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.table-history')).toHaveAttribute('open');
  await expect(page.locator('.hand .selected')).toHaveCount(1);
  await page.locator('.table-history > summary').click();
  await page.setViewportSize({ width: 844, height: 390 });
  const rules = page.getByRole('button', { name: '规则说明', exact: true });
  await page.getByRole('button', { name: '牌桌菜单' }).tap();
  await rules.click();
  await page.setViewportSize({ width: 740, height: 360 });
  await expect(page.getByRole('dialog', { name: '规则说明' })).toBeVisible();
  await expect(page.locator('.hand .selected')).toHaveCount(1);
  await page.getByRole('button', { name: '关闭规则说明' }).click();
  await expect(page.getByRole('button', { name: '牌桌菜单' })).toBeFocused();
  await tile.evaluate((node) => node.parentElement!.scrollBy({ left: 80 }));
  expect(commands).toEqual([]);
  let release!: () => void;
  control.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  control.drop = true;
  await page.getByRole('button', { name: '杠', exact: true }).tap();
  await expect(page.locator('.turn-banner')).toContainText('正在提交');
  await page.setViewportSize({ width: 667, height: 375 });
  await expect(page.locator('.action-bar button:enabled')).toHaveCount(0);
  release();
  await expect(page.getByRole('button', { name: '重试操作' })).toBeVisible();
  await page.getByRole('button', { name: '重试操作' }).click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0]!.commandId).toBe(commands[1]!.commandId);
});

test('low-height settlement keeps details, confirmation and clock through rotation in both modes', async ({
  page,
}, info) => {
  for (const duo of [false, true]) {
    await page.unroute('**/api/**');
    const saved = duo ? twoPlayerRoom() : settlementRoom('discard');
    if (duo) completeTwoPlayerWin(saved);
    saved.members.forEach((member) => {
      member!.name += '甲乙丙丁戊己庚辛壬癸';
    });
    await page.setViewportSize({ width: 640, height: 320 });
    const { room, commands } = await mount(page, saved);
    const lowScale = await expectSharedScreen(page);
    const remaining = room.remainingMs;
    const next = page.getByRole('button', { name: /确认下一手/ });
    const lowButton = (await next.boundingBox())!;
    expect(lowButton.height / lowScale).toBeGreaterThanOrEqual(44 - 0.5);
    expect(lowButton.y + lowButton.height).toBeLessThanOrEqual(320);
    const scores = page.locator('.hand-deltas strong');
    await expect(scores).toHaveCount(duo ? 2 : 4);
    const footer = (await page.locator('.result-bottom').boundingBox())!;
    for (const points of await scores.all()) {
      const score = (await points.boundingBox())!;
      expect(score.y + score.height).toBeLessThanOrEqual(footer.y);
    }
    await page.screenshot({
      path: info.outputPath(`settlement-${duo ? 'duo' : 'four'}-summary.png`),
    });
    await page.locator('.hand-score-details > summary').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectSharedScreen(page);
    await expect(next).toBeInViewport();
    await expect(page.locator('.hand-score-details')).toHaveAttribute('open');
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator('.hand-score-details')).toHaveAttribute('open');
    await page.locator('.table-history > summary').click();
    await page.screenshot({ path: info.outputPath(`settlement-${duo ? 'duo' : 'four'}.png`) });
    await page.locator('.table-history > summary').click();
    const box = await next.boundingBox();
    const scale = await expectSharedScreen(page);
    expect(box!.height / scale).toBeGreaterThanOrEqual(44 - 0.5);
    expect(box!.y + box!.height).toBeLessThanOrEqual(390);
    expect(room.remainingMs).toBe(remaining);
    expect(commands).toEqual([]);
    await next.click();
    await expect(page.getByRole('button', { name: `你已确认 · 1/${duo ? 2 : 4}` })).toBeDisabled();
  }
});

for (const duo of [false, true]) {
  const mode = duo ? 'duo' : 'four';
  test(`scoring rules and standalone fullscreen are reachable on desktop and mobile for ${mode}`, async ({
    page,
    browser,
  }, info) => {
    const desktop = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    try {
      await page.setViewportSize({ width: 640, height: 320 });
      for (const [surface, device] of [
        [await desktop.newPage(), 'desktop'],
        [page, 'phone'],
      ] as const) {
        const { commands } = await mount(surface, duo ? twoPlayerRoom() : anGangRoom());
        const toolbar = surface.locator('.table-toolbar');
        const rules = toolbar.getByRole('button', { name: '规则说明', exact: true });
        const fullscreen = toolbar.getByRole('button', { name: '全屏', exact: true });
        const menu = toolbar.getByRole('button', { name: '牌桌菜单' });
        if (!duo) await menu.click();
        await expect(
          toolbar.locator(duo ? ':scope > button' : '.table-menu-panel > button'),
        ).toHaveText(['房间选项', '规则说明', '全屏']);
        await expect(fullscreen).toBeInViewport({ ratio: 0.99 });
        await expect(rules).toBeInViewport({ ratio: 0.99 });
        if (device === 'desktop') {
          await rules.focus();
          await rules.press('Enter');
        } else {
          await rules.tap();
        }
        const dialog = surface.getByRole('dialog', { name: '规则说明', exact: true });
        await expect(dialog).toContainText('向上取整至 5 的倍数');
        await expect(dialog).toContainText('先乘 3 再取整');
        const close = dialog.getByRole('button', { name: '关闭规则说明', exact: true });
        await expect(close).toBeFocused();
        await expect(close).toBeInViewport({ ratio: 0.99 });
        expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(35);
        if (duo) {
          await expect(dialog.getByRole('heading', { name: '双人和四人怎么计分' })).toBeVisible();
          const compare = dialog.getByRole('table');
          await expect(compare.getByRole('row', { name: /^四风归齐/ })).toContainText(
            '对手付 10 分',
          );
          await expect(compare.getByRole('row', { name: /^自摸/ })).toContainText('加 2 软花');
          await expect(compare.getByRole('row', { name: /^跟打一圈/ })).toContainText('停用');
        } else {
          await expect(dialog.getByRole('heading', { name: '四人敞开头计分' })).toBeVisible();
          await expect(dialog).toContainText('其余三家各付一份');
          await expect(dialog).toContainText('补杠者向每位胡家付三份');
          await expect(dialog).toContainText('只比较牌型分');
          await expect(dialog).toContainText('该张被胡时，以上奖罚均不成立');
        }
        await surface.screenshot({ path: info.outputPath(`rules-${mode}-${device}.png`) });
        const catalog = dialog.getByText('牌面速查', { exact: true });
        await catalog.click();
        await expect(dialog.getByText(/中、发、白均作花牌/)).toBeVisible();
        if (device === 'phone') {
          await dialog.evaluate((node) => (node.scrollTop = node.scrollHeight));
          await expect(dialog.getByText(/中、发、白均作花牌/)).toBeInViewport();
          await expect(close).toBeInViewport({ ratio: 0.99 });
        }
        await catalog.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(duo ? rules : menu).toBeFocused();
        expect(commands).toEqual([]);
      }
    } finally {
      await desktop.close();
    }
  });
}

test('fullscreen rejection, small viewports and finished rooms remain usable', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 640, height: 320 });
  await page.addInitScript(() => {
    Element.prototype.requestFullscreen = () => Promise.reject(new Error('not allowed'));
  });
  const { room } = await mount(page, anGangRoom());
  await page.getByRole('button', { name: '牌桌菜单' }).click();
  await page.getByRole('button', { name: '全屏', exact: true }).click();
  await expect(page.locator('.fullscreen-error')).toContainText('手动横置');
  await expect(page.locator('.fullscreen-error')).not.toContainText('F11');
  await page.locator('.fullscreen-error button').click();
  await page.locator('.app-viewport').evaluate((node) => {
    (node as HTMLElement).style.setProperty('--safe-left', '24px');
    (node as HTMLElement).style.setProperty('--safe-right', '24px');
  });
  await page.setViewportSize({ width: 667, height: 375 });
  await expectSharedScreen(page);
  const insetHand = (await page.locator('.hand').boundingBox())!;
  expect(insetHand.x).toBeGreaterThanOrEqual(24);
  expect(insetHand.x + insetHand.width).toBeLessThanOrEqual(667 - 24);
  await page.setViewportSize({ width: 375, height: 667 });
  await expectSharedScreen(page);
  await page.locator('.app-viewport').evaluate((node) => node.removeAttribute('style'));
  const protocol = await page.context().newCDPSession(page);
  await protocol.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
  await expect.poll(() => page.evaluate(() => window.visualViewport?.scale)).toBe(2);
  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).not.toMatch(
    /user-scalable=no|maximum-scale=1/,
  );
  await protocol.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  await page.setViewportSize({ width: 560, height: 280 });
  await expectSharedScreen(page);
  await page.locator('.hand .tile:enabled').first().click();
  await expect(page.locator('.hand .selected')).toBeEnabled();
  await page.getByRole('button', { name: '牌桌菜单' }).click();
  await page.getByRole('button', { name: '房间选项', exact: true }).click();
  await expect(page.getByRole('button', { name: '返回牌桌', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看结算明细', exact: true }).click();
  await expect(page.locator('.score-log')).toHaveAttribute('open');
  await page.locator('.score-log > summary').click();
  room.status = 'ended';
  room.revision++;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.final-panel')).toBeVisible();
  await expectSharedScreen(page);
  await expect(page.getByRole('button', { name: '再来一将' })).toBeInViewport({ ratio: 0.99 });
  await page.screenshot({ path: info.outputPath('phone-final.png') });
});

test('desktop four-player table keeps its four seat positions and works in a narrow window', async ({
  browser,
}, info) => {
  const context = await browser.newContext({ hasTouch: false, isMobile: false });
  try {
    const page = await context.newPage();
    await mount(page, denseRoom(false));
    for (const [width, height] of [
      [1440, 900],
      [1366, 768],
      [1920, 1080],
      [1024, 540],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      await expect(page.locator('.app-viewport--touch')).toHaveCount(0);
      await expect(page.locator('.app-screen')).toHaveCSS('transform', 'none');
      await expect(page.locator('.table-stage')).toHaveCSS('transform', 'none');
      const seat = (relative: number) =>
        page.locator(`.seat-region--${relative} .discard-grid`).boundingBox();
      const [self, right, across, left] = await Promise.all([seat(0), seat(1), seat(2), seat(3)]);
      expect(self!.y).toBeGreaterThan(across!.y);
      expect(left!.x).toBeLessThan(self!.x);
      expect(right!.x).toBeGreaterThan(self!.x);
      const actions = (await page.locator('.action-bar').boundingBox())!;
      const hand = (await page.locator('.hand').boundingBox())!;
      expect(actions.y + actions.height).toBeLessThanOrEqual(hand.y);
      const center = (await page.locator('.table-center').boundingBox())!;
      for (const river of await page.locator('.discard-grid').all()) {
        const tiles = (await river.boundingBox())!;
        expect(
          center.y + center.height <= tiles.y ||
            tiles.y + tiles.height <= center.y ||
            center.x + center.width <= tiles.x ||
            tiles.x + tiles.width <= center.x,
        ).toBe(true);
      }
      if (width! > height!) await expectFourSidedRivers(page);
      await page.screenshot({ path: info.outputPath(`desktop-${width}.png`) });
    }
  } finally {
    await context.close();
  }
});

test('native fullscreen owns its safe area and exiting preserves the selected tile', async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    Object.defineProperty(screen.orientation, 'lock', {
      value: (orientation: string) => {
        document.documentElement.dataset.orientationRequest = orientation;
        return Promise.reject(new Error('lock unavailable'));
      },
    });
  });
  await page.setViewportSize({ width: 844, height: 390 });
  const { room, commands } = await mount(page, anGangRoom());
  await page.locator('.hand .tile:enabled').first().tap();
  await page.locator('.app-viewport').evaluate((node) => {
    (node as HTMLElement).style.setProperty('--safe-left', '24px');
    (node as HTMLElement).style.setProperty('--safe-right', '24px');
    (node as HTMLElement).style.setProperty('--safe-top', '8px');
    (node as HTMLElement).style.setProperty('--safe-bottom', '8px');
  });
  await page.getByRole('button', { name: '牌桌菜单' }).tap();
  await page.getByRole('button', { name: '全屏', exact: true }).tap();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-orientation-request', 'landscape');
  await expectSharedScreen(page);
  const hand = (await page.locator('.hand').boundingBox())!;
  expect(hand.x).toBeGreaterThanOrEqual(24);
  expect(hand.x + hand.width).toBeLessThanOrEqual(844 - 24);
  await page.screenshot({ path: info.outputPath('phone-fullscreen.png') });
  await page.getByRole('button', { name: '牌桌菜单' }).tap();
  await page.getByRole('button', { name: '退出全屏', exact: true }).tap();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  await expect(page.locator('.hand .selected')).toBeEnabled();
  await page.getByRole('button', { name: '牌桌菜单' }).tap();
  await page.getByRole('button', { name: '全屏', exact: true }).tap();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement?.matches('.app-viewport')))
    .toBe(true);
  await page.getByRole('button', { name: '牌桌菜单' }).tap();
  await page.getByRole('button', { name: '房间选项', exact: true }).tap();
  await expect(page.getByRole('button', { name: '返回牌桌', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.fullscreenElement?.matches('.app-viewport'))).toBe(
    true,
  );
  await page.getByRole('button', { name: '返回牌桌', exact: true }).tap();
  room.match!.currentHandIndex++;
  room.revision++;
  await expect(page.getByRole('heading', { name: '第 2 手' })).toBeVisible();
  expect(await page.evaluate(() => document.fullscreenElement?.matches('.app-viewport'))).toBe(
    true,
  );
  await page.getByRole('button', { name: '牌桌菜单' }).tap();
  await page.getByRole('button', { name: '退出全屏', exact: true }).tap();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  expect(commands).toEqual([]);
});

test('phones without the optional visual viewport API still render and rotate', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'visualViewport', { value: undefined }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, anGangRoom());
  await expectSharedScreen(page);
  await page.setViewportSize({ width: 667, height: 375 });
  await expectSharedScreen(page);
  await page.locator('.hand .tile:enabled').first().tap();
  await expect(page.locator('.hand .selected')).toBeEnabled();
});

test('authoritative tile removal and a new hand clear stale phone selections', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { room, commands } = await mount(page, anGangRoom());
  await page.locator('.hand .tile:enabled').first().tap();
  await expect(page.locator('.hand .selected')).toHaveCount(1);
  apply(room, {
    type: 'DECLARE_AN_GANG',
    playerIndex: 0,
    tileFace: { category: 'number', suit: 'wan', rank: 1 },
  });
  room.epoch++;
  room.revision++;
  await expect(page.locator('.hand .tile')).toHaveCount(11);
  await expect(page.locator('.hand .selected')).toHaveCount(0);
  await page.locator('.hand .tile:enabled').first().tap();
  await expect(page.locator('.hand .selected')).toBeEnabled();
  room.match!.currentHandIndex++;
  room.revision++;
  await expect(page.getByRole('heading', { name: '第 2 手' })).toBeVisible();
  await expect(page.locator('.hand .selected')).toHaveCount(0);
  expect(commands).toEqual([]);
});

test('a two-player winning action still uses the original legal choices on a phone', async ({
  page,
}) => {
  const saved = twoPlayerRoom();
  const winner = prepareTwoPlayerWin(saved);
  apply(saved, { type: 'DRAW_TILE' });
  await page.setViewportSize({ width: 667, height: 375 });
  const { commands } = await mount(page, saved, winner);
  await page.getByRole('button', { name: '胡', exact: true }).tap();
  await expect(page.locator('.hand-result')).toBeVisible();
  expect(commands).toHaveLength(1);
});

test('iPhone-style missing element fullscreen offers home screen help without leaving the hand', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 852, height: 393 });
  await page.addInitScript(() =>
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined }),
  );
  const { commands } = await mount(page, anGangRoom());
  const tile = page.locator('.hand .tile:enabled').first();
  await tile.tap();
  const menu = page.getByRole('button', { name: '牌桌菜单' });
  await menu.tap();
  await expect(page.getByRole('button', { name: '全屏', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '全屏帮助' }).tap();
  await expect(page.locator('.fullscreen-error')).toContainText('添加到主屏幕');
  await page.screenshot({ path: info.outputPath('home-screen-help.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.getByRole('button', { name: '知道了' }).tap();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await expect(menu).toBeFocused();
  await menu.tap();
  await page.getByRole('button', { name: '全屏帮助' }).tap();
  await page.keyboard.press('Escape');
  await expect(page.locator('.fullscreen-error')).toHaveCount(0);
  await menu.tap();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  expect(commands).toEqual([]);
  const manifest = await page.locator('link[rel="manifest"]').getAttribute('href');
  const data = await (await page.request.get(manifest!)).json();
  expect(data).toMatchObject({ display: 'standalone', start_url: '/' });
  const icon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect((await page.request.get(icon!)).headers()['content-type']).toContain('image/png');
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.reload();
  await menu.tap();
  await expect(page.getByText('已在独立窗口打开')).toBeVisible();
  await expect(page.getByRole('button', { name: '全屏帮助' })).toHaveCount(0);
});
