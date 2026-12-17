import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { RoomCommand, RoomEvent, RoomView } from '@nanjing-mahjong/shared-types';
import { advance, appendTableEvents, apply, view } from '../../apps/server/src/table';
import { buGangRoom, ordinary, specialRuleRoom } from '../../apps/server/test/event-fixture';
import { completeTwoPlayerWin, twoPlayerRoom } from '../../apps/server/test/two-player-fixture';
import { execute } from '../../cloud/commands';
import { settlementRoom } from '../web/hand-result-fixture';

declare global {
  interface Window {
    feedbackTest: {
      played: string[];
      native?: boolean;
      ended?: string;
      targets: string[];
      reject: boolean;
      hold: boolean;
      hidden: boolean;
    };
  }
}

async function mount(page: Page, source = buGangRoom()) {
  const room = { ...source, cloudFormat: 1 as const, secret: 'feedback-fixture', clockAt: null };
  const online = new Set(['p0', 'p1', 'p2', 'p3']);
  const control = { network: true, snapshot: null as RoomView | null, reject: false };
  const commands: RoomEvent[] = [];
  await page.addInitScript(() => {
    window.feedbackTest = { played: [], targets: [], reject: false, hold: false, hidden: false };
    Object.defineProperty(document, 'visibilityState', {
      get: () => (window.feedbackTest.hidden ? 'hidden' : 'visible'),
    });
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.feedbackTest.played.push(new URL(this.src).pathname);
      if (window.feedbackTest.native) {
        this.addEventListener('ended', () => {
          window.feedbackTest.ended = new URL(this.src).pathname;
        });
        return play.call(this);
      }
      if (window.feedbackTest.reject) return Promise.reject(new Error('NotAllowedError'));
      if (!window.feedbackTest.hold) setTimeout(() => this.dispatchEvent(new Event('ended')), 35);
      return Promise.resolve();
    };
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver((records) => {
        for (const record of records) {
          const nodes = record.type === 'attributes' ? [record.target] : [...record.addedNodes];
          for (const node of nodes) {
            if (!(node instanceof Element)) continue;
            const targets = [node, ...node.querySelectorAll('[data-feedback-id]')];
            for (const target of targets) {
              const id = target.getAttribute('data-feedback-id');
              if (id) window.feedbackTest.targets.push(id);
            }
          }
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-feedback-id'],
      });
    });
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { roomId: room.id } });
    if (!control.network) return route.abort();
    if (path === '/api/stream') return route.fulfill({ status: 404, json: {} });
    if (path === '/api/command') {
      const data = route.request().postDataJSON() as { event: RoomEvent; command: RoomCommand };
      commands.push(data.event);
      if (control.reject)
        return route.fulfill({
          json: {
            ack: {
              commandId: data.command.commandId,
              ok: false,
              error: { code: 'STALE_ACTION', message: '操作已失效，请重新选择' },
            },
          },
        });
      execute(room, data.event, data.command, 'p0', online);
      return route.fulfill({
        json: {
          ack: { commandId: data.command.commandId, ok: true },
          state: view(room, 'p0', online, room.secret),
        },
      });
    }
    return route.fulfill({
      json: { state: control.snapshot ?? view(room, 'p0', online, room.secret) },
    });
  });
  await page.goto('/');
  await expect(page.locator('.table')).toBeVisible();
  const publish = (events: Parameters<typeof appendTableEvents>[1]) => {
    appendTableEvents(room, events);
    room.revision++;
  };
  return { room, control, online, commands, publish };
}
const peng = {
  type: 'peng',
  hand: 1,
  seat: 0,
  fromSeat: 2,
  tile: { family: 'wan', label: '7万' },
} as const;
const played = (page: Page) => page.evaluate(() => window.feedbackTest.played);
const targets = (page: Page) => page.evaluate(() => window.feedbackTest.targets);

async function expectMeldOutline(page: Page, kind: 'peng' | 'bu-gang', count: number) {
  const tiles = page.locator(`.meld[data-meld-kind="${kind}"] .meld-visible.feedback-target`);
  await expect(tiles).toHaveCount(1);
  const geometry = await tiles.evaluate((outline) => {
    const bounds = outline.getBoundingClientRect();
    const slots = [...outline.querySelectorAll('.meld-slot')];
    const visible = slots.map((slot) => slot.getBoundingClientRect());
    const empty = outline
      .parentElement!.querySelector('.meld-extra[aria-hidden="true"]')
      ?.getBoundingClientRect();
    return {
      count: slots.length,
      fits:
        bounds.left === Math.min(...visible.map((slot) => slot.left)) &&
        bounds.right === Math.max(...visible.map((slot) => slot.right)) &&
        bounds.top === Math.min(...visible.map((slot) => slot.top)) &&
        bounds.bottom === Math.max(...visible.map((slot) => slot.bottom)),
      excludesEmpty: empty
        ? empty.right <= bounds.left ||
          empty.left >= bounds.right ||
          empty.bottom <= bounds.top ||
          empty.top >= bounds.bottom
        : undefined,
      outline: getComputedStyle(outline).outlineStyle,
    };
  });
  expect(geometry).toEqual({
    count,
    fits: true,
    excludesEmpty: kind === 'peng' ? true : undefined,
    outline: 'solid',
  });
}

async function showTools(page: Page) {
  const menu = page.getByRole('button', { name: '牌桌菜单' });
  if ((await menu.getAttribute('aria-expanded')) === 'false') await menu.click();
}
const soundSettings = (page: Page) => page.getByRole('button', { name: '音效设置' });
type SoundOption = '晓晓' | '学姐' | 'Pika' | '静音';
const soundOption = (page: Page, name: SoundOption) =>
  page.getByRole('button', { name, exact: true });
async function selectSound(page: Page, name: SoundOption) {
  await showTools(page);
  await soundSettings(page).click();
  await soundOption(page, name).click();
}

test('a confirmed peng marks its vacated slot and exact meld without restoring a playable tile', async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { room, control, online, commands, publish } = await mount(page);
  const before = view(room, 'p0', online, room.secret);
  before.revision = ++room.revision;
  before.players[0]!.melds = [];
  before.players[2]!.discards = [{ ...peng.tile, id: 'visible-claim' }];
  control.snapshot = before;
  const grid = page.locator('[data-seat="2"].seat-region .discard-grid');
  const discard = grid.locator('.tile');
  await expect(discard).toHaveCount(1);
  const original = await discard.boundingBox();
  publish([peng]);
  control.snapshot = null;
  const origin = grid.locator('.peng-origin');
  await expect(origin).toBeVisible();
  const spot = (await origin.boundingBox())!;
  expect(spot.x).toBeCloseTo(original!.x, 0);
  expect(spot.y).toBeCloseTo(original!.y, 0);
  await expect(discard).toHaveCount(0);
  await expect(page.locator('.seat-region[data-seat="0"] .meld-visible.peng-arrival')).toHaveCount(
    1,
  );
  await expect(origin).toHaveCSS('pointer-events', 'none');
  await expect(origin).toHaveCSS('animation-name', 'none');
  await expectMeldOutline(page, 'peng', 3);
  await page.screenshot({ path: info.outputPath('peng-source-and-meld.png') });
  expect(commands).toHaveLength(0);
  await page.reload();
  await expect(page.locator('.seat-region[data-seat="0"] .meld')).toBeVisible();
  await expect(page.locator('.peng-origin, .peng-arrival')).toHaveCount(0);
});

test('a confirmed added kong outlines only the four occupied slots', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { room, publish } = await mount(page);
  const player = room.match!.currentHand.players[0]!;
  const existing = player.melds[0]!;
  if (existing.type !== 'peng') throw new Error('Expected an exposed triplet');
  player.melds[0] = {
    ...existing,
    type: 'bu-gang',
    tiles: [...existing.tiles, ordinary('wan-7-4')],
  };
  player.hand = [];
  publish([{ ...peng, type: 'bu-gang' }]);
  await expectMeldOutline(page, 'bu-gang', 4);
  await expect(page.locator('.meld-zone.feedback-target')).toHaveCount(0);
});

test('chooses and persists Xiaoxiao, Xuejie and mute without replaying queued or historical events', async ({
  page,
}) => {
  const { room, publish } = await mount(page);
  await showTools(page);
  await soundSettings(page).click();
  await expect(soundOption(page, '晓晓')).toHaveAttribute('aria-pressed', 'true');
  await soundOption(page, '静音').click();
  await expect(soundSettings(page)).toBeFocused();
  publish([peng]);
  await expect(page.locator('.meld[data-feedback-id]')).toHaveCount(1);
  expect(await played(page)).toEqual([]);

  await selectSound(page, '晓晓');
  await page.evaluate(() => {
    window.feedbackTest.hold = true;
  });
  publish([peng, { ...peng, type: 'bu-gang' }]);
  await expect.poll(() => played(page)).toEqual(['/sounds/peng.wav']);
  await selectSound(page, '学姐');
  await page.evaluate(() => {
    window.feedbackTest.hold = false;
  });
  publish([
    peng,
    { type: 'special-rule-confirmed', hand: 1, rule: 'three-pure', seat: 1 },
    { type: 'tile-discarded', hand: 1, seat: 0, tile: peng.tile },
  ]);
  await expect
    .poll(() => played(page))
    .toEqual([
      '/sounds/peng.wav',
      '/sounds/xuejie/peng.wav',
      '/sounds/three-pure.wav',
      '/sounds/discard.wav',
    ]);

  await page.reload();
  // Do not activate audio with a menu click before the first incoming event.
  await expect(page.getByRole('button', { name: '牌桌菜单' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(await played(page)).toEqual([]);
  expect(await targets(page)).toEqual([]);
  publish([peng]);
  await expect.poll(() => targets(page)).toContain(String(room.tableEvents.at(-1)!.id));
  expect(await played(page)).toEqual([]);
  await showTools(page);
  await expect(soundSettings(page)).toHaveAttribute('aria-expanded', 'false');
  await soundSettings(page).click();
  await expect(soundOption(page, '学姐')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(soundSettings(page)).toBeFocused();
  await expect(soundOption(page, '学姐')).toHaveCount(0);
  await showTools(page);
  await soundSettings(page).click();
  await page.locator('.table-room').click();
  await expect(soundOption(page, '学姐')).toHaveCount(0);
  publish([peng]);
  await expect.poll(() => played(page)).toEqual(['/sounds/xuejie/peng.wav']);
  await selectSound(page, '静音');
  await page.reload();
  await showTools(page);
  await soundSettings(page).click();
  await expect(soundOption(page, '静音')).toHaveAttribute('aria-pressed', 'true');
});

test('Pika persists on a phone and uses its own three-pure clip with shared discards', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 640, height: 320 });
  const { publish } = await mount(page);
  await selectSound(page, 'Pika');
  await page.reload();
  await showTools(page);
  await soundSettings(page).click();
  await expect(soundOption(page, 'Pika')).toHaveAttribute('aria-pressed', 'true');
  const choices = page.getByRole('group', { name: '音效选项' }).getByRole('button');
  await expect(choices).toHaveText(['晓晓', '学姐', 'Pika', '静音']);
  for (const choice of await choices.all()) await expect(choice).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('pika-settings.png') });
  await page.keyboard.press('Escape');
  publish([
    peng,
    { type: 'special-rule-confirmed', hand: 1, rule: 'three-pure', seat: 1 },
    { type: 'tile-discarded', hand: 1, seat: 0, tile: peng.tile },
  ]);
  await expect
    .poll(() => played(page))
    .toEqual(['/sounds/pika/peng.wav', '/sounds/pika/three-pure.wav', '/sounds/discard.wav']);
});

test('ordered audio and visual IDs survive duplicate/stale views and history remains passive', async ({
  page,
}) => {
  const { room, publish, control } = await mount(page);
  await selectSound(page, '晓晓');
  const old = view(room, 'p0', new Set(['p0', 'p1', 'p2', 'p3']), room.secret);
  room.match!.currentHand.players[0]!.melds.push({
    id: 'meld-2',
    type: 'an-gang',
    tiles: [1, 2, 3, 4].map((copy) => ordinary(`wan-8-${copy}`)),
  });
  publish([
    peng,
    { type: 'an-gang', hand: 1, seat: 0, tile: { family: 'wan', label: '8万' } },
    { type: 'special-rule-confirmed', hand: 1, rule: 'three-pure', seat: 1 },
    { type: 'special-rule-confirmed', hand: 1, rule: 'flower-kong', seat: 0 },
    {
      type: 'score-changed',
      hand: 1,
      reason: 'flower-kong-created',
      changes: [{ seat: 0, delta: 60 }],
    },
  ]);
  const ids = room.tableEvents.slice(0, 2).map((event) => String(event.id));
  await expect
    .poll(() => played(page))
    .toEqual([
      '/sounds/peng.wav',
      '/sounds/gang.wav',
      '/sounds/three-pure.wav',
      '/sounds/flower-kong.wav',
    ]);
  await expect(page.locator('.seat-region[data-seat="1"] .table-broadcast')).toHaveText('三清');
  await expect.poll(() => targets(page)).toEqual(ids);
  const before = await played(page);
  const visualBefore = await targets(page);
  for (let i = 0; i < 2; i++) await page.locator('.table-history > summary').click();
  control.snapshot = old;
  await page.waitForTimeout(500);
  control.snapshot = null;
  room.revision++;
  await page.waitForTimeout(800);
  expect(await played(page)).toEqual(before);
  expect(await targets(page)).toEqual(visualBefore);
  await expect(page.locator('[data-feedback-id]')).toHaveCount(0);
});

test('rejected audio never blocks notifications, visual feedback, history or later events', async ({
  page,
}) => {
  const { room, publish } = await mount(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await selectSound(page, '晓晓');
  await page.evaluate(() => {
    window.feedbackTest.reject = true;
  });
  publish([peng, { type: 'special-rule-confirmed', hand: 1, rule: 'follow-discard', seat: 2 }]);
  await expect(page.locator('.table-event-notice')).toContainText('碰牌成立');
  await expect.poll(() => targets(page)).toContain(String(room.tableEvents[0]!.id));
  await expect.poll(() => played(page)).toHaveLength(2);
  await expect(page.locator('.table-event-notice')).toContainText('跟打一圈成立', {
    timeout: 6000,
  });
  await expect(page.locator('.table-event-notice')).toHaveClass(/notice-emphasis/);
  await expect(page.locator('.table-history')).toContainText('跟打一圈成立');
  await page.evaluate(() => {
    window.feedbackTest.reject = false;
  });
  publish([peng]);
  await expect.poll(() => played(page)).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('a single failed poll preserves the live peng voice, broadcast and outline', async ({
  page,
}) => {
  const { publish } = await mount(page);
  await selectSound(page, '晓晓');
  await page.route(
    '**/api/poll',
    async (route) => {
      publish([peng]);
      await route.abort();
    },
    { times: 1 },
  );
  await expect(page.locator('.seat-region[data-seat="0"] .table-broadcast')).toHaveText('碰');
  await expect.poll(() => played(page)).toEqual(['/sounds/peng.wav']);
  await expect.poll(() => targets(page)).toEqual(['1']);
  await expect(page.locator('.table-broadcast')).toHaveCount(0);
  expect(await played(page)).toEqual(['/sounds/peng.wav']);
  expect(await targets(page)).toEqual(['1']);
});

test('a slow WAV download still allows the native voice to finish', async ({ page }) => {
  const { publish } = await mount(page);
  await selectSound(page, '晓晓');
  await page.evaluate(() => {
    window.feedbackTest.native = true;
  });
  await page.route('**/sounds/four-winds-gathered.wav', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1400));
    await route.continue();
  });
  publish([{ type: 'special-rule-confirmed', hand: 1, rule: 'four-winds-gathered', seat: 1 }]);
  await expect
    .poll(() => page.evaluate(() => window.feedbackTest.ended))
    .toBe('/sounds/four-winds-gathered.wav');
  expect(await played(page)).toEqual(['/sounds/four-winds-gathered.wav']);
});

test('both reconnect paths baseline offline events and preserve subsequent live feedback', async ({
  page,
}) => {
  const { room, publish, control } = await mount(page);
  await selectSound(page, '晓晓');
  publish([peng]);
  await expect.poll(() => played(page)).toHaveLength(1);
  for (const offlineChanges of [false, true]) {
    control.network = false;
    await expect(page.locator('.connection')).toContainText('正在重连', { timeout: 8000 });
    if (offlineChanges) publish([peng]);
    control.network = true;
    await expect(page.locator('.connection')).toHaveText('已连接', { timeout: 8000 });
    await expect(page.locator('[data-feedback-id]')).toHaveCount(0);
    const count = (await played(page)).length;
    const before = await targets(page);
    publish([peng]);
    await expect.poll(() => played(page)).toHaveLength(count + 1);
    await expect
      .poll(() => targets(page))
      .toEqual([...before, String(room.tableEvents.at(-1)!.id)]);
  }
});

test('a real discard is emphasized without blocking reactions; unconfirmed and rejected kong never succeeds early', async ({
  page,
}) => {
  const { room, control } = await mount(page);
  await selectSound(page, '晓晓');
  control.reject = true;
  await page.getByRole('button', { name: '杠', exact: true }).click();
  await expect(page.locator('.notice')).toContainText('操作已失效');
  expect(await played(page)).toEqual([]);
  expect(await targets(page)).toEqual([]);
  control.reject = false;
  await page.reload();
  await page.getByRole('button', { name: '杠', exact: true }).click();
  await expect(page.locator('.turn-banner')).toContainText('等待抢补杠胡响应');
  await expect(page.locator('.seat-region[data-seat="0"] .table-broadcast')).toHaveText(
    '等待抢补杠响应',
  );
  expect(await played(page)).toEqual([]);
  expect(await targets(page)).toEqual([]);
  // A separate authoritative discard fact from the real rules engine.
  const source = buGangRoom();
  apply(source, { type: 'DISCARD_TILE', tileId: 'wan-7-4' });
  room.match = source.match;
  room.tableEvents = source.tableEvents;
  room.nextTableEventId = source.nextTableEventId;
  room.nextTableEventSequence = source.nextTableEventSequence;
  room.revision++;
  await expect.poll(() => targets(page)).toContain(String(source.tableEvents[0]!.id));
  await expect(page.locator('.tile.latest')).toHaveAttribute(
    'data-feedback-id',
    String(source.tableEvents[0]!.id),
  );
  await expect.poll(() => played(page)).toEqual(['/sounds/discard.wav']);
  await expect(page.locator('.table-broadcast')).toHaveCount(0);
});

test.describe('touch landscape broadcasts', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('flower chains speak once after setup and muted score changes still render', async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { room, publish } = await mount(page, specialRuleRoom('four-winds-gathered'));
    await selectSound(page, '晓晓');
    const flower = (label: string) =>
      ({
        type: 'flower-replaced',
        hand: 1,
        seat: 1,
        flower: { family: 'flower', label },
      }) as const;
    const flowerSeat = page.locator('.seat-region[data-seat="1"] .table-broadcast');
    publish([{ type: 'hand-started', hand: 1, dealer: 0 }, flower('梅'), flower('兰')]);
    await expect(flowerSeat).toHaveText('补花 ×2');
    await expect(flowerSeat).toHaveCount(0);
    expect(await played(page)).toEqual(['/sounds/deal.wav']);

    publish([
      { type: 'tile-discarded', hand: 1, seat: 0, tile: { family: 'wan', label: '1万' } },
      ...['春', '夏', '秋'].flatMap((label) => [
        { type: 'tile-drawn', hand: 1, seat: 1 } as const,
        flower(label),
      ]),
    ]);
    await expect(flowerSeat).toHaveText('补花 ×3');
    await expect(flowerSeat).toHaveCSS('animation-name', 'none');
    const expectedSounds = ['/sounds/deal.wav', '/sounds/discard.wav', '/sounds/flower.wav'];
    await expect(flowerSeat).toHaveCount(0);
    expect(await played(page)).toEqual(expectedSounds);
    await selectSound(page, '静音');
    await page.setViewportSize({ width: 640, height: 320 });
    await expect(page.locator('.app-viewport--touch.app-viewport--landscape')).toHaveCount(1);
    await showTools(page);
    await soundSettings(page).tap();
    await expect(page.getByRole('group', { name: '音效选项' })).toBeInViewport({ ratio: 1 });
    await expect(soundOption(page, '静音')).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: info.outputPath('sound-settings-landscape.png') });
    await page.locator('.table-room').tap();
    await expect(soundOption(page, '静音')).toHaveCount(0);
    apply(room, { type: 'DISCARD_TILE', tileId: 'wind-north-1' });
    advance(room);
    room.revision++;
    await expect(page.locator('.seat-region[data-seat="0"] .table-broadcast')).toHaveText(
      '四风归齐',
    );
    await expect(page.locator('[data-score-seat="0"]')).toBeVisible();
    await expect(page.locator('.table-broadcast-delta')).toHaveText(['+30', '−10', '−10', '−10']);
    await expect(page.locator('.seat-region[data-seat="0"] .player-identity b')).toContainText(
      /1,?030/,
    );
    expect(
      await page.locator('.table-broadcast-delta').evaluateAll((nodes) =>
        nodes.every((node) => {
          const box = node.getBoundingClientRect();
          return (
            box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
          );
        }),
      ),
    ).toBe(true);
    expect(await played(page)).toEqual(expectedSounds);
    await page.screenshot({ path: info.outputPath('four-winds-small-landscape.png') });
  });
});

test('background clears pending sounds and consumes missed events without catch-up', async ({
  page,
}) => {
  const { publish } = await mount(page);
  await selectSound(page, '晓晓');
  await page.evaluate(() => {
    window.feedbackTest.hold = true;
  });
  publish([peng, peng]);
  await expect.poll(() => played(page)).toHaveLength(1);
  await page.evaluate(() => {
    window.feedbackTest.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  publish([peng]);
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    window.feedbackTest.hidden = false;
    window.feedbackTest.hold = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('.table-history > summary').click();
  expect(await played(page)).toHaveLength(1);
  await expect(page.locator('[data-feedback-id]')).toHaveCount(0);
  publish([peng]);
  await expect.poll(() => played(page)).toHaveLength(2);
});

test('the two-player table displays both real-time amounts at the occupied seats', async ({
  page,
}) => {
  const { publish } = await mount(page, twoPlayerRoom());
  publish([
    { type: 'special-rule-confirmed', hand: 1, rule: 'flower-kong', seat: 1 },
    {
      type: 'score-changed',
      hand: 1,
      reason: 'flower-kong-created',
      changes: [
        { seat: 0, delta: -20 },
        { seat: 1, delta: 20 },
      ],
    },
  ]);
  await expect(page.locator('.seat-region[data-seat="1"] .table-broadcast')).toHaveText('花杠');
  await expect(page.locator('[data-score-seat="1"]')).toBeVisible();
  await expect(page.locator('.table-broadcast-delta')).toHaveText(['−20', '+20']);
  expect(await played(page)).toEqual([]);
});

test('reduced motion removes transitions and canceled effects cannot block the next hand', async ({
  page,
}) => {
  const { room, publish, commands } = await mount(page);
  await selectSound(page, '晓晓');
  // Lengthen only the test transition so cancellation is exercised, not an empty animation list.
  const transitionStyle = await page.addStyleTag({
    content: '.feedback-target { transition-duration: 10s; }',
  });
  publish([peng]);
  const meld = page.locator('.meld[data-feedback-id]');
  await expect(meld).toHaveCount(1);
  expect(
    await meld.evaluate((node) => {
      const animations = node.getAnimations({ subtree: true });
      animations.forEach((animation) => animation.cancel());
      return animations.length;
    }),
  ).toBeGreaterThan(0);
  await expect(meld).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Remove the test-only override before checking the production reduced-motion styles.
  await transitionStyle.evaluate((node) => node.remove());
  const result = settlementRoom('draw');
  room.match = result.match;
  room.scores = result.scores;
  room.remainingMs = result.remainingMs;
  publish([
    { type: 'draw', hand: 1, summary: '牌墙耗尽，流局' },
    {
      type: 'hand-settled',
      hand: 1,
      result: 'draw',
      winnerSeats: [],
      changes: [],
      summary: '牌墙耗尽，流局',
    },
  ]);
  const title = page.locator('#hand-result-title');
  await expect(title).toHaveAttribute('data-feedback-id');
  expect(await title.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe('0s');
  expect(await title.evaluate((node) => getComputedStyle(node).filter)).toBe('none');
  await title.evaluate((node) => node.getAnimations().forEach((animation) => animation.cancel()));
  await page.getByRole('button', { name: /确认下一手/ }).click();
  await expect(page.getByRole('button', { name: '你已确认 · 1/4' })).toBeDisabled();
  expect(commands).toEqual(['room:next-ready']);
  await expect.poll(() => played(page)).toEqual(['/sounds/peng.wav', '/sounds/draw.wav']);
  await expect.poll(() => targets(page)).toHaveLength(3);
  await expect(page.locator('[data-feedback-id]')).toHaveCount(0);
});

test('live multi-winner hu shows each winner and keeps the settlement silent', async ({ page }) => {
  const { room } = await mount(page);
  await selectSound(page, '晓晓');
  await page.evaluate(() => {
    const root = document.documentElement;
    document.addEventListener('animationstart', (event) => {
      if ((event.target as Element).closest('.revealed-hand'))
        root.dataset.flipStart ??= String(performance.now());
    });
    document.addEventListener('animationend', (event) => {
      if ((event.target as Element).closest('.revealed-hand'))
        root.dataset.flipDuration = String(event.elapsedTime);
    });
    new MutationObserver(() => {
      if (document.querySelector('.hand-result'))
        root.dataset.panelTime ??= String(performance.now());
    }).observe(document.body, { childList: true, subtree: true });
  });
  const result = settlementRoom('discard');
  room.match = result.match;
  room.scores = result.scores;
  room.remainingMs = result.remainingMs;
  room.tableEvents = result.tableEvents;
  room.nextTableEventId = result.nextTableEventId;
  room.nextTableEventSequence = result.nextTableEventSequence;
  room.revision++;
  await expect(page.locator('.win-mark')).toHaveText(['胡', '胡', '胡']);
  await expect(page.locator('.opponent-hand .winning-face')).toHaveCount(3);
  await expect(page.locator('.hand-result')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-flip-duration', '0.5');
  await expect(page.locator('.hand-result')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('hu-reveal.png') });
  await expect(page.locator('.result-winner')).toHaveCount(3);
  await expect(page.locator('.win-mark')).toHaveCount(0);
  const elapsed = await page.evaluate(
    () =>
      Number(document.documentElement.dataset.panelTime) -
      Number(document.documentElement.dataset.flipStart),
  );
  expect(elapsed).toBeGreaterThan(1750);
  expect(elapsed).toBeLessThan(2500);
  await expect(page.locator('#hand-result-title')).toHaveAttribute('data-feedback-id');
  await expect
    .poll(() => played(page))
    .toEqual(['/sounds/discard.wav', '/sounds/hu.wav', '/sounds/hu.wav', '/sounds/hu.wav']);
  const ids = result.tableEvents
    .filter(
      (event) =>
        event.type === 'tile-discarded' || event.type === 'hu' || event.type === 'hand-settled',
    )
    .map((event) => String(event.id));
  await expect.poll(() => targets(page)).toEqual(ids);
  await expect(page.locator('[data-feedback-id]')).toHaveCount(0);
  await page.getByRole('button', { name: '查看牌桌', exact: true }).click();
  await expect(page.locator('.revealed-hand')).toHaveCount(3);
  await expect(page.locator('.winning-face .tile').first()).toHaveCSS('animation-name', 'none');
  await page.locator('.reopen-result').click();
  room.revision++;
  await page.locator('.table-history > summary').click();
  expect(await played(page)).toHaveLength(4);
  expect(await targets(page)).toEqual(ids);
});

test('reduced motion keeps a live self draw face up without flipping', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { room } = await mount(page);
  const result = settlementRoom('self-draw');
  room.match = result.match;
  room.scores = result.scores;
  room.tableEvents = result.tableEvents;
  room.remainingMs = result.remainingMs;
  room.revision++;
  await expect(page.locator('.hand.revealed-hand .tile')).toHaveCount(14);
  await expect(page.locator('.winning-face .tile')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.hand-result')).toBeVisible();
});

for (const dealer of [0, 1] as const) {
  test(`duo final self-draw reveals seat ${1 - dealer} before the ranking`, async ({ page }) => {
    const source = twoPlayerRoom();
    source.match!.effectiveDealerTurn = 8;
    source.match!.dealerIndex = dealer;
    const { room } = await mount(page, source);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    completeTwoPlayerWin(room);
    room.revision++;
    expect(room.status).toBe('completed');
    const winner = 1 - dealer;
    await expect(page.locator(`[data-seat="${winner}"] .win-mark`)).toHaveText('胡');
    const rack = page.locator(
      winner === 0 ? '.hand.revealed-hand' : '.opponent-hand.revealed-hand',
    );
    await expect(rack.locator('.tile')).toHaveCount(14);
    await expect(rack.locator('.winning-face .tile')).toHaveCSS('animation-name', 'none');
    await expect(page.locator('.final-panel')).toHaveCount(0);
    await expect(page.locator('.final-panel')).toBeVisible();
    await page.reload();
    await expect(page.locator('.final-panel')).toBeVisible();
    await expect(page.locator('.win-mark')).toHaveCount(0);
  });
}

test('long names, multi-winner result and expanded history keep the sound toggle and actions usable', async ({
  page,
}, info) => {
  const source = settlementRoom('discard');
  source.members.forEach((member, seat) => {
    member!.name = `${seat}甲乙丙丁戊己庚辛壬癸子丑寅卯辰`;
  });
  const { publish, commands } = await mount(page, source);
  await expect(page.locator('.result-winner')).toHaveCount(3);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await showTools(page);
    const toggle = soundSettings(page);
    await expect(toggle).toBeVisible();
    await selectSound(page, '晓晓');
    await page.locator('.table-history > summary').click();
    await page.locator('.hand-score-details > summary').click();
    publish([{ type: 'mouth-locked', hand: 1, seat: 1, fromSeat: 0, mouths: 3 }]);
    await expect(page.locator('.table-event-notice')).toContainText('三嘴');
    await expect(page.locator('.table-event-notice')).toHaveClass(/notice-emphasis/);
    const next = page.getByRole('button', { name: /确认下一手/ });
    await expect(next).toBeVisible();
    await expect(next).toBeEnabled();
    const [button, dialog, history] = await Promise.all([
      page.getByRole('button', { name: '牌桌菜单' }).boundingBox(),
      page.locator('.hand-result').boundingBox(),
      page.locator('.table-history').boundingBox(),
    ]);
    expect(button!.x).toBeGreaterThanOrEqual(history!.x + history!.width);
    expect(history!.y + history!.height).toBeLessThanOrEqual(dialog!.y);
    for (const selector of [
      '.table',
      '.hand-result-content',
      '.result-actions',
      '.table-event-notice',
    ])
      expect(
        await page.locator(selector).evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    await page.screenshot({ path: info.outputPath(`feedback-${width}-history-settlement.png`) });
    await page.locator('.table-history > summary').click();
    await page.locator('.hand-score-details > summary').click();
    await expect(page.locator('.table-event-notice')).toHaveCount(0, { timeout: 6000 });
  }
  expect(commands).toEqual([]);
  for (const sound of [
    'deal',
    'discard',
    'flower',
    'peng',
    'gang',
    'hu',
    'self-draw',
    'special',
    'draw',
    'match-end',
  ]) {
    const response = await page.request.get(`/sounds/${sound}.wav`);
    expect(response.ok()).toBe(true);
    const wav = await response.body();
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.length).toBeLessThan(56000);
  }
});
