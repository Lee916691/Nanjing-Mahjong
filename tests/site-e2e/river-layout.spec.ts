import { expect, test } from '@playwright/test';
import { createNanjingMahjongDeck } from '@nanjing-mahjong/game-core';
import type { Page } from '@playwright/test';
import type { RoomView } from '@nanjing-mahjong/shared-types';
import { choices, start, tileView, view } from '../../apps/server/src/table';
import { createRoom, execute } from '../../cloud/commands';
import { eventRoom } from '../../apps/server/test/event-fixture';

test.use({
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
  viewport: { width: 844, height: 390 },
});

async function mount(page: Page, state: RoomView) {
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { roomId: state.id } });
    if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: { state } });
  });
  await page.goto('/');
}

async function layoutErrors(page: Page) {
  return page.evaluate(() => {
    const measure = (element: Element) => ({
      name: element.getAttribute('class'),
      rect: element.getBoundingClientRect(),
    });
    const obstructions = [
      ...document.querySelectorAll(
        '.hand .tile, .reopen-result, .table-center, .player-open .tile, .player-badge, .standing-hand .tile-back',
      ),
    ].map(measure);
    const collides = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 0.1 &&
      b.left < a.right - 0.1 &&
      a.top < b.bottom - 0.1 &&
      b.top < a.bottom - 0.1;
    const issues: string[] = [];
    for (const button of document.querySelectorAll('.action-seal')) {
      const seal = measure(button);
      const blocker = obstructions.find((other) => collides(seal.rect, other.rect));
      if (blocker) issues.push(`button vs ${blocker.name}`);
      obstructions.push(seal);
    }
    for (const grid of document.querySelectorAll('.discard-grid')) {
      const area = grid.getBoundingClientRect();
      const name = grid.parentElement!.className;
      if (grid.scrollWidth > grid.clientWidth || grid.scrollHeight > grid.clientHeight)
        issues.push(`${name} scrolls`);
      for (const item of grid.children) {
        const face = measure(item);
        const { rect } = face;
        if (
          rect.top < area.top ||
          rect.bottom > area.bottom ||
          rect.left < area.left ||
          rect.right > area.right
        )
          issues.push(`${name} overflow`);
        const blocker = obstructions.find((other) => collides(rect, other.rect));
        if (blocker) issues.push(`${name} vs ${blocker.name}`);
        obstructions.push(face);
      }
    }
    return [...new Set(issues)];
  });
}

test('a shuffled hand played to an actual draw retains every discard on the phone', async ({
  page,
}, info) => {
  const room = createRoom('p0', 'LEE');
  room.members = ['LEE', '秦淮月', '晚来一局', '听风'].map((name, seat) => ({
    name,
    session: `p${seat}`,
    ready: true,
    joined: seat,
  }));
  const online = new Set(room.members.map((m) => m!.session));
  start(room);
  // Decline every optional reaction so no discard is taken into a meld.
  for (let step = 0; step < 400 && !room.match!.currentHand.result; step++) {
    const next = room.members.flatMap((member, seat) => {
      const option = choices(room, seat, room.secret).find(
        (c) => c.view.kind === 'pass' || c.view.kind === 'discard',
      );
      return option ? [{ token: option.view.token, session: member!.session }] : [];
    })[0];
    if (!next) throw new Error(`No discard or pass at ${room.match!.currentHand.turnStage}`);
    execute(
      room,
      'game:action',
      { commandId: `river-${step}`, token: next.token },
      next.session,
      online,
    );
  }
  const state = view(room, 'p0', online, room.secret);
  expect(state.result).toBe('流局');
  expect(state.remaining).toBe(0);
  await mount(page, state);
  await page.getByRole('button', { name: '查看牌桌', exact: true }).click();
  await expect(page.locator('.revealed-hand, .win-mark')).toHaveCount(0);
  for (const player of state.players) {
    const faces = player!.discards.map((tile) => tile.label);
    expect(faces.length).toBeGreaterThan(16);
    const river = page.locator(`.river--${player!.seat} .tile`);
    expect(
      await river.evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('data-face'))),
    ).toEqual(faces);
  }
  expect(await layoutErrors(page)).toEqual([]);
  const counts = state.players.map((p) => p!.discards.length).join('-');
  await page.screenshot({ path: info.outputPath(`draw-${counts}.png`), animations: 'disabled' });
});

test('four rivers fit through the third row and a crowded response without moving the hand', async ({
  page,
}, info) => {
  // Display snapshots only. Four simultaneous 24-tile rivers exceed a real deck.
  const state = view(eventRoom(), 'p0', new Set(['p0', 'p1', 'p2', 'p3']), 'river-layout');
  const deck = createNanjingMahjongDeck().map(tileView);
  const flowers = deck.filter((t) => t.family === 'flower');
  const own = state.players[0]!;
  own.hand = [
    'wan-2-1',
    'wan-4-1',
    'wan-5-1',
    'tiao-2-1',
    'tiao-3-1',
    'tiao-4-1',
    'tiao-5-1',
    'tong-1-1',
    'tong-1-2',
    'tong-2-1',
    'tong-3-1',
    'tong-4-1',
    'tong-7-1',
  ].map((id) => deck.find((t) => t.id === id)!);
  const faces = deck.filter((t) => t.family !== 'flower' && !own.hand!.includes(t));
  state.dealer = 1;
  state.current = 1;
  state.actions.choices = [];
  function populate(count: number, response = false) {
    state.remaining = count === 10 ? 37 : Math.max(1, 71 - count * 4);
    state.remainingFlowers = count === 10 ? 6 : 0;
    state.players.forEach((player, seat) => {
      if (!player) return;
      player.name = seat ? '雨雀' : 'LEE';
      if (seat) player.botVersion = '1.5';
      player.handCount = 13;
      if (seat === 1 && !response) {
        player.handCount++;
        player.hasDrawnTile = true;
      } else delete player.hasDrawnTile;
      player.flowers = flowers.slice(seat * 5, seat * 5 + (count === 10 ? [2, 5, 2, 5][seat]! : 5));
      // Coprime stride through the remaining 111 tiles gives repeatable, distinct discards.
      player.discards = Array.from(
        { length: count },
        (_, i) => faces[((i * 4 + seat) * 47 + 17) % faces.length]!,
      );
    });
    state.lastDiscard = state.players[response ? 3 : 0]!.discards.at(-1)!;
    state.revision++;
  }
  populate(10);
  await mount(page, state);
  const hand = page.locator('.hand .tile').first();
  const tile = page.locator('.river--0 .tile').first();
  await expect(page.locator('.badge--1.active')).toContainText('行牌中');
  await expect(page.locator('.jinling-wind--1.is-current')).toHaveCount(1);
  await expect(page.locator('.bot-mark')).toHaveCount(3);
  await expect(page.locator('.river .latest')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('phone.png'), animations: 'disabled' });
  const initialHand = (await hand.boundingBox())!;
  expect(initialHand.width).toBeGreaterThan(39);
  const rivers = page.locator('.river .tile');
  populate(16);
  await expect(rivers).toHaveCount(64);
  const large = (await tile.boundingBox())!;
  expect(large.width).toBeGreaterThan(19);
  populate(17);
  await expect(rivers).toHaveCount(68);
  const compact = (await tile.boundingBox())!;
  expect(compact.width).toBeLessThan(large.width);
  expect(compact.width).toBeGreaterThan(16);
  expect(await hand.boundingBox()).toEqual(initialHand);
  await page.screenshot({ path: info.outputPath('late.png'), animations: 'disabled' });
  state.phase = 'waiting-for-reaction';
  state.current = null;
  state.actions.choices = ['peng', 'ming-gang', 'hu', 'pass'].map((kind) => ({
    kind,
    token: kind,
    label: kind,
  }));
  populate(24, true);
  await expect(rivers).toHaveCount(96);
  await expect(page.locator('.action-seal')).toHaveCount(4);
  await expect(page.locator('.jinling-wind.is-current')).toHaveCount(0);
  await expect(page.locator('.river--3 .tile.latest')).toHaveAccessibleDescription('最新弃牌');
  for (const [width, height] of [
    [844, 390],
    [640, 320],
    [667, 375],
    [390, 844],
    [1366, 768],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.hand .tile').last()).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator('.action-seal[data-kind=hu]')).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: info.outputPath(`stress-${width}.png`), animations: 'disabled' });
    const errors = await layoutErrors(page);
    expect.soft(errors, `${width} × ${height}`).toEqual([]);
  }
});

test('across flowers and melds stay beside the across hand', async ({ page }) => {
  const state = view(eventRoom(), 'p0', new Set(['p0', 'p1', 'p2', 'p3']), 'across');
  const flowers = createNanjingMahjongDeck()
    .map(tileView)
    .filter((t) => t.family === 'flower');
  const across = state.players[2]!;
  state.players[3]!.handCount = 14;
  await mount(page, state);
  const rack = page.locator('.station--2');
  for (const [count, groups] of [
    [5, 0],
    [6, 0],
    [5, 1],
    [0, 1],
    [20, 0],
    [10, 4],
    [20, 4],
  ] as const) {
    across.flowers = flowers.slice(0, count);
    across.handCount = 13 - 3 * groups;
    across.melds = Array.from({ length: groups }, () => ({
      kind: 'peng',
      fromSeat: 1,
      claimedTileIndex: 0,
      tiles: Array(3).fill({ family: 'wan', label: '1万' }),
    }));
    state.revision++;
    await expect(rack.locator('.flower-tiles .tile')).toHaveCount(count);
    await expect(rack.locator('.meld')).toHaveCount(groups);
    await expect(rack.locator('.meld .tile')).toHaveCount(groups * 3);
    for (const [width, height] of [
      [1366, 768],
      [844, 390],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(rack).toBeInViewport({ ratio: 0.99 });
      const errors = await rack.evaluate((node) => {
        const rect = (el: Element) => el.getBoundingClientRect();
        const blockers = [
          ...document.querySelectorAll('.jinling-title, .standing-hand .tile-back, .river'),
        ];
        const issues: string[] = [];
        const hand = rect(document.querySelector('.seat-region--2 .standing-hand')!);
        const first = rect(node.querySelector('.tile')!);
        if (hand.width > hand.height ? first.top > hand.bottom : first.right < hand.left)
          issues.push('outside top lane');
        for (const tile of node.querySelectorAll('.tile')) {
          const a = rect(tile);
          for (const other of blockers) {
            const b = rect(other);
            if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
              issues.push(other.getAttribute('class')!);
          }
          blockers.push(tile);
        }
        return [...new Set(issues)];
      });
      expect.soft(errors, `${count} flowers, ${groups} melds, ${width}`).toEqual([]);
    }
  }
});

test('side racks clear names and avatars when flowers wrap beside four melds', async ({
  page,
}, info) => {
  const state = view(eventRoom(), 'p0', new Set(['p0', 'p1', 'p2', 'p3']), 'side-racks');
  const flowers = createNanjingMahjongDeck()
    .map(tileView)
    .filter((t) => t.family === 'flower');
  for (const seat of [1, 3]) {
    const player = state.players[seat]!;
    player.name = '秦淮河边的麻友';
    player.handCount = 1;
    player.melds = Array.from({ length: 4 }, (_, i) => ({
      kind: 'peng',
      fromSeat: (seat + 1) % 4,
      claimedTileIndex: 0,
      tiles: Array(3).fill({ family: 'wan', label: `${i + 1}万` }),
    }));
  }
  await mount(page, state);
  for (const seat of [1, 3]) {
    const player = state.players[seat]!;
    state.players[4 - seat]!.flowers = [];
    player.flowers = flowers;
    state.revision++;
    await expect(page.locator(`.station--${seat} .flower-tiles .tile`)).toHaveCount(20);
    for (const [width, height] of [
      [1366, 768],
      [844, 390],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('.hand-count')).toHaveText(
        state.players.map((p) => `${p!.handCount}张`),
      );
      const overlaps = await page.locator(`.station--${seat} .tile`).evaluateAll((tiles) => {
        const obstacles = [
          ...document.querySelectorAll(
            '.player-avatar, .seat-name, .player-identity b, .hand-count, .standing-hand .tile-back',
          ),
        ];
        return tiles.some((tile) => {
          const a = tile.getBoundingClientRect();
          return obstacles.some((el) => {
            const b = el.getBoundingClientRect();
            return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          });
        });
      });
      expect(overlaps).toBe(false);
      if (width === 844) await page.screenshot({ path: info.outputPath(`side-${seat}.png`) });
    }
  }
});
