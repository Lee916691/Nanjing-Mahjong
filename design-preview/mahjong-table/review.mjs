// Run from the repository root with node design-preview/mahjong-table/review.mjs.
/* global console, document, DOMMatrixReadOnly, DOMPoint, game, getComputedStyle, innerHeight, innerWidth, process, renderRivers, renderSeats, URL */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const file = (name) => fileURLToPath(new URL(name, import.meta.url));
await mkdir(file('round-2'), { recursive: true });
const browser = await chromium.launch({ channel: process.env.PREVIEW_BROWSER || 'chrome' });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => errors.push(request.url()));
  await page.goto(new URL('index.html', import.meta.url).href);
  const scene = (key) => page.locator('[data-mode="' + key + '"]').click();
  const checkPublicTilesOnly = async () => {
    assert.deepEqual(await page.locator('#self-open, .open').allInnerTexts(), ['', '', '', '']);
  };
  const action = (key) => page.locator('[data-action="' + key + '"]').click();
  const count = () => page.locator('#hand .tile').count();
  const shot = async (name) => {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: file('round-2/' + name + '.png'), animations: 'disabled' });
  };
  const buttons = () =>
    page.locator('[data-action]').evaluateAll((nodes) => nodes.map((n) => n.dataset.action));
  const checkResultRows = async (rotated = false) => {
    for (const row of await page.locator('.result-tiles').all()) {
      assert.equal(await row.locator(':scope > .tile').count(), 13);
      const before = await row.locator(':scope > .tile').last().boundingBox();
      const winning = await row.locator('.winning-tile').boundingBox();
      const bounds = await row.boundingBox();
      const gap = rotated
        ? winning.y - before.y - before.height
        : winning.x - before.x - before.width;
      assert.ok(gap >= 8 && gap <= 13, 'winning tile gap');
      assert.ok(
        rotated ? Math.abs(winning.x - before.x) < 1 : Math.abs(winning.y - before.y) < 1,
        'winning tile remains on the right in the same row',
      );
      assert.ok(
        rotated
          ? winning.y + winning.height <= bounds.y + bounds.height + 0.5
          : winning.x + winning.width <= bounds.x + bounds.width + 0.5,
      );
      assert.equal(await row.locator('.winning-tile').getAttribute('aria-label'), '7筒');
    }
  };
  assert.equal(await count(), 14);
  assert.equal(await page.locator('.station').count(), 4);
  assert.equal(await page.locator('.backs .tile').count(), 0);
  assert.deepEqual(
    await page.locator('.open3 .meld .public-slot').evaluateAll((slots) =>
      slots.map((slot) => {
        const { a, b } = new DOMMatrixReadOnly(getComputedStyle(slot).transform);
        return [slot.dataset.role, Math.round((Math.atan2(b, a) * 180) / Math.PI)];
      }),
    ),
    [
      ['owned', 90],
      ['claim', 90],
      ['owned', 90],
      ['owned', 90],
    ],
  );
  assert.equal(await page.locator('#hand .drawn').count(), 1);
  await shot('full-table');
  const selected = page.locator('#hand .tile').nth(5);
  await selected.click();
  assert.equal(await selected.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await selected.getAttribute('aria-pressed'), 'false');
  await selected.click();
  await selected.click();
  assert.equal(await count(), 13);
  assert.equal(await page.locator('.river0 .latest').getAttribute('aria-label'), '7万');
  await scene('B');
  assert.deepEqual(await buttons(), ['hu', 'peng', 'ming', 'pass']);
  assert.equal(await page.locator('#actions .turn').count(), 0);
  await action('peng');
  assert.equal(await count(), 11);
  assert.equal(await page.locator('#self-open .meld .tile').count(), 3);
  await checkPublicTilesOnly();
  assert.equal(await page.locator('.river3 .latest').count(), 0);
  assert.deepEqual(await buttons(), ['discard']);
  await page.locator('#history').click();
  assert.match(await page.locator('dialog').innerText(), /碰后须先出一张牌/);
  await page.keyboard.press('Escape');
  await scene('B');
  await action('ming');
  assert.equal(await count(), 11);
  assert.equal(await page.locator('#self-open .meld .tile').count(), 4);
  await checkPublicTilesOnly();
  await scene('B');
  await action('hu');
  assert.match(await page.locator('dialog').innerText(), /48 分/);
  await page.keyboard.press('Escape');
  await scene('C');
  assert.deepEqual(await buttons(), ['concealed', 'upgrade', 'discard']);
  const scores = () =>
    page
      .locator('.station .score')
      .evaluateAll((nodes) =>
        nodes.map((node) => Number(node.firstChild.textContent.replaceAll(',', ''))),
      );
  for (const [first, second] of [
    ['concealed', 'upgrade'],
    ['upgrade', 'concealed'],
  ]) {
    await scene('C');
    const startingWall = Number(await page.locator('#remaining').textContent());
    await action(first);
    assert.equal(await count(), first === 'concealed' ? 8 : 11);
    assert.deepEqual(await buttons(), [second, 'discard']);
    assert.equal(await page.locator('#hand .drawn').getAttribute('aria-label'), '9筒');
    assert.equal(Number(await page.locator('#remaining').textContent()), startingWall - 1);
    await action(second);
    assert.deepEqual(await buttons(), ['discard']);
    assert.equal(await count(), 8);
    assert.equal(await page.locator('#hand .drawn').getAttribute('aria-label'), '1筒');
    assert.equal(Number(await page.locator('#remaining').textContent()), startingWall - 2);
    assert.equal(await page.locator('#self-open .meld .back').count(), 2);
    assert.equal(await page.locator('.meld[aria-label^="暗杠"] [data-role="claim"]').count(), 0);
    assert.equal(await page.locator('#self-open .added').count(), 1);
    await checkPublicTilesOnly();
    assert.deepEqual(
      await scores(),
      first === 'concealed' ? [1130, 910, 1010, 950] : [1130, 890, 1020, 960],
    );
  }
  await scene('D');
  assert.deepEqual(await buttons(), ['hu', 'pass']);
  assert.equal(await page.locator('.river .latest').count(), 0);
  assert.equal(await page.locator('.source').count(), 1);
  assert.equal(await page.locator('#actions .turn').count(), 0);
  await action('pass');
  assert.deepEqual(await buttons(), []);
  assert.equal(await page.locator('#actions').isVisible(), false);
  await scene('D');
  await action('hu');
  assert.match(await page.locator('dialog').innerText(), /144 分/);
  await page.keyboard.press('Escape');
  await scene('E');
  assert.equal(await page.locator('details.breakdown').count(), 2);
  assert.match(await page.locator('dialog').innerText(), /-260/);
  await page.locator('dialog summary').last().click();
  await checkResultRows();
  await shot('settlement');
  assert.match(await page.locator('details.breakdown').last().innerText(), /竹隐 → 望山\s+132 分/);
  assert.match(await page.locator('details.breakdown').last().innerText(), /缺一（无万）/);
  await page.getByRole('button', { name: '回看牌桌' }).click();
  await checkPublicTilesOnly();
  await page.locator('#history').click();
  await page.getByText('特殊事件提示示例', { exact: true }).click();
  assert.match(await page.locator('dialog').innerText(), /花杠/);
  await page.keyboard.press('Escape');
  await scene('F');
  assert.equal(await page.locator('.river .tile').count(), 70);
  assert.equal(await page.locator('#remaining').innerText(), '4');
  await page.locator('#hand button').last().click();
  await action('discard');
  assert.equal(await page.locator('.river .tile').count(), 71);
  assert.equal(await page.locator('.river0 .latest').getAttribute('aria-label'), '8筒');
  assert.equal(await page.locator('#actions').isVisible(), false);

  await scene('G');
  const meldBeforeAfter = [
    { seat: '#self-open', axis: 'x', angles: [-90, 0, 0], claim: 0, extra: 1, name: 'east' },
    { seat: '.open1', axis: 'y', angles: [0, -90, -90], claim: 0, extra: 1, name: 'south' },
    { seat: '.open2', axis: 'x', angles: [180, 180, 180], claim: 1, extra: -1, name: 'west' },
    { seat: '#self-open', axis: 'x', angles: [0, 0, 0], claim: 1, extra: 1 },
    { seat: '#self-open', axis: 'x', angles: [0, 0, 90], claim: 2, extra: -1 },
  ];
  for (const [index, { seat, axis, angles, claim, extra, name }] of meldBeforeAfter.entries()) {
    await page.getByLabel('副露案例').selectOption(String(index));
    const slots = page.locator(seat + ' .meld .public-slot');
    const measure = async () =>
      (
        await slots.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { a, b } = new DOMMatrixReadOnly(getComputedStyle(node).transform);
            const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI);
            const { x, y, width, height } = node.getBoundingClientRect();
            return {
              angle: angle === -180 ? 180 : angle,
              x,
              y,
              width,
              height,
              role: node.dataset.role,
            };
          }),
        )
      ).sort((a, b) => a[axis] - b[axis]);
    const before = await measure();
    assert.deepEqual(
      before.map((tile) => tile.angle),
      angles,
    );
    assert.equal(before[claim].role, 'claim');
    if (name) await shot(name + '-peng');
    await page.locator('#case-toggle').click();
    const after = await measure();
    const end = extra < 0 ? after.shift() : after.pop();
    assert.equal(end?.role, 'extra');
    assert.equal(
      end.angle,
      angles.find((_, i) => i !== claim),
    );
    assert.deepEqual(
      after,
      before,
      'three original tiles must keep their absolute positions and angles',
    );
    const four = extra < 0 ? [end, ...after] : [...after, end];
    const length = axis === 'x' ? 'width' : 'height';
    assert.ok(
      four.every((tile, i) => !i || four[i - 1][axis] + four[i - 1][length] <= tile[axis] + 0.5),
    );
    if (name) await shot(name + '-kong');
  }
  assert.deepEqual(
    await page.locator('.public-tiles .public-slot[data-role="flower"]').evaluateAll((nodes) => {
      const holders = ['#self-open', '.open1', '.open2', '.open3'];
      return holders.map((holder) => [
        ...new Set(
          nodes
            .filter((node) => node.closest(holder))
            .map((node) => Number.parseFloat(node.style.getPropertyValue('--slot-angle'))),
        ),
      ]);
    }),
    [[0], [-90], [180], [90]],
  );

  await scene('H');
  for (const [seat, name] of [
    [1, 'right'],
    [2, 'across'],
    [3, 'left'],
  ]) {
    await page.getByLabel('摸牌座位').selectOption(String(seat));
    const row = page.locator('.backs' + seat);
    const regular = row.locator('.standing-back:not(.drawn-back)');
    const before = await regular.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().toJSON()),
    );
    assert.equal(await page.locator('.backs .drawn-back').count(), 1);
    assert.equal(await page.locator('.backs [data-face], .backs .face, .backs .tile').count(), 0);
    assert.equal(await page.locator('.s' + seat + '.active').count(), 1);
    await shot('draw-' + name);
    await page.locator('#case-toggle').click();
    assert.equal(await page.locator('.backs .drawn-back').count(), 0);
    assert.equal(
      await page.locator('.river' + seat + ' .tile.latest').getAttribute('aria-label'),
      '5筒',
    );
    assert.deepEqual(
      await regular.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().toJSON()),
      ),
      before,
    );
  }

  const checkRivers = () =>
    page.evaluate(() => {
      const rivers = [...document.querySelectorAll('.river')];
      return rivers.every((river) => {
        const box = river.getBoundingClientRect();
        return (
          river.scrollHeight <= river.clientHeight &&
          river.scrollWidth <= river.clientWidth &&
          [...river.children].every((tile) => {
            const bounds = tile.getBoundingClientRect();
            return (
              bounds.width > 0 &&
              bounds.height > 0 &&
              bounds.left >= box.left &&
              bounds.right <= box.right &&
              bounds.top >= box.top &&
              bounds.bottom <= box.bottom
            );
          })
        );
      });
    });
  assert.ok(await checkRivers());
  // With 124 ordinary tiles and four 13-tile hands, at most 72 remain for discards.
  for (let seat = 0; seat < 4; seat++) {
    await page.evaluate((seat) => {
      game.discards = [[], [], [], []];
      game.discards[seat] = Array(72).fill('1筒');
      game.latest = seat;
      renderRivers();
    }, seat);
    assert.ok(await checkRivers(), 'full river at seat ' + seat);
  }
  for (const [width, height] of [
    [1440, 900],
    [1366, 768],
    [1024, 650],
    [844, 390],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    const checkStage = async (key) => {
      await checkPublicTilesOnly();
      assert.doesNotMatch(await page.locator('#stage').innerText(), /等待|待响应|待裁决/);
      assert.ok(await checkRivers(), 'all discards at ' + width + '×' + height + ' in ' + key);
      const issue = await page.evaluate(() => {
        const box = (el) => el.getBoundingClientRect();
        const areas = [
          ...document.querySelectorAll(
            '#hand .tile,#actions button,.station,.river,#dial,.standing-back,.public-slot',
          ),
        ];
        const stage = box(document.getElementById('frame'));
        if (
          areas.some((el) => {
            const r = box(el);
            return (
              r.left < stage.left - 1 ||
              r.right > stage.right + 1 ||
              r.top < stage.top - 1 ||
              r.bottom > stage.bottom + 1
            );
          })
        )
          return 'content outside table';
        const overlaps = (a, b) =>
          a.left < b.right - 1 &&
          a.right > b.left + 1 &&
          a.top < b.bottom - 1 &&
          a.bottom > b.top + 1;
        const rivers = [...document.querySelectorAll('.river')];
        // Adjacent parallelogram footprints across the table share an edge but their boxes overlap.
        // Check this row's physical spacing below; keep the box check between distinct groups.
        const publicTiles = [...document.querySelectorAll('.public-slot,.foot-shadows use')].map(
          (el) => ({
            rect: box(el),
            across: Boolean(el.closest('.backs2')),
          }),
        );
        if (
          publicTiles.some((rect, i) =>
            publicTiles
              .slice(i + 1)
              .some((other) => !(rect.across && other.across) && overlaps(rect.rect, other.rect)),
          )
        )
          return 'public tiles or tile footprints overlap';
        for (const row of document.querySelectorAll('.backs')) {
          const across = row.classList.contains('backs2');
          const sign = row.classList.contains('backs3') ? 1 : -1;
          const axis = across ? 'x' : 'y';
          const toTable = row.getScreenCTM().inverse();
          const tiles = [...row.querySelectorAll('.standing-back')]
            .map((el) => ({
              el,
              pos: new DOMPoint().matrixTransform(el.getScreenCTM()).matrixTransform(toTable),
            }))
            .sort((a, b) => sign * (a.pos[axis] - b.pos[axis]));
          for (let i = 1; i < tiles.length; i++) {
            const { el, pos } = tiles[i];
            const drawn = el.classList.contains('drawn-back');
            const prev = tiles[i - 1];
            if (prev.el.classList.contains('drawn-back')) return 'draw on wrong end';
            const distance = sign * (pos[axis] - prev.pos[axis]);
            const tileWidths = distance / (across ? 20 : 16);
            if (Math.abs(tileWidths - (drawn ? 1.9 : 1)) > 0.01)
              return 'unexpected spacing along the hand';
            if (
              Math.abs(across ? pos.y - prev.pos.y : pos.x - prev.pos.x + (distance * 7) / 16) > 0.1
            )
              return 'tile off the hand axis';
            if (across && !drawn) {
              const seam = new DOMPoint(10, -14).matrixTransform(el.getScreenCTM());
              if (document.elementFromPoint(seam.x, seam.y) !== prev.el)
                return 'open or exposed end at across seam';
            }
          }
        }
        const backs = [...document.querySelectorAll('.standing-back')];
        const neighbours = [...document.querySelectorAll('.public-slot,.station,.standing-back')];
        for (const body of backs) {
          const across = Boolean(body.closest('.backs2'));
          const cap = new DOMPoint(across ? 0 : 2, across ? -29 : -33);
          const spot = cap.matrixTransform(body.getScreenCTM());
          if (document.elementFromPoint(spot.x, spot.y) !== body) return 'standing tile cap hidden';
          if (
            neighbours.some(
              (el) =>
                el.closest('.backs') !== body.closest('.backs') && overlaps(box(el), box(body)),
            )
          )
            return 'upright hand overlaps another table area';
        }
        const rest = [
          ...document.querySelectorAll('#dial,.standing-back,.station,#actions,#hand,.public-slot'),
        ];
        for (const river of rivers) {
          const collision = [...rivers, ...rest].find(
            (el) => el !== river && overlaps(box(el), box(river)),
          );
          if (collision)
            return river.className + ' overlaps ' + (collision.id || collision.className);
        }
        if (document.documentElement.scrollWidth > innerWidth + 1) return 'horizontal overflow';
        const controls = box(document.querySelector('.demo'));
        if (
          controls.bottom > innerHeight + 1 ||
          controls.right > innerWidth + 1 ||
          controls.left < -1
        )
          return 'controls outside viewport';
        return null;
      });
      assert.equal(issue, null, key + ' at ' + width + '×' + height + ': ' + issue);
    };
    for (const key of ['A', 'B', 'C', 'D', 'F']) {
      await scene(key);
      await checkStage(key);
    }
    await scene('G');
    for (const index of meldBeforeAfter.keys()) {
      await page.getByLabel('副露案例').selectOption(String(index));
      await checkStage('G 碰 ' + index);
      await page.locator('#case-toggle').click();
      await checkStage('G 补杠 ' + index);
    }
    await scene('H');
    for (const seat of [1, 2, 3]) {
      await page.getByLabel('摸牌座位').selectOption(String(seat));
      await checkStage('H 摸牌 ' + seat);
      if (seat === 1 && width === 844) await shot('upright-phone');
      for (const count of [2, 14]) {
        await page.evaluate(
          ({ seat, count }) => {
            game.counts[seat] = count;
            renderSeats();
          },
          { seat, count },
        );
        assert.equal(await page.locator('.backs' + seat + ' .standing-back').count(), count);
        await checkStage('H ' + seat + ' 号座 ' + count + ' 张');
      }
      await page.locator('#case-toggle').click();
      await checkStage('H 出牌 ' + seat);
    }
    await scene('E');
    await page.locator('dialog summary').last().click();
    await checkResultRows(width < height);
    await page.getByRole('button', { name: '关闭' }).click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await scene('F');
  const portraitBox = await page.locator('#frame').boundingBox();
  assert.ok(portraitBox.height > portraitBox.width);
  assert.ok(await page.locator('html').evaluate((root) => root.classList.contains('is-rotated')));
  await page.locator('#hand button').last().click();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator('html:not(.is-rotated) #frame').waitFor({ state: 'visible' });
  const landscapeBox = await page.locator('#frame').boundingBox();
  assert.ok(Math.abs(portraitBox.height - landscapeBox.width) < 1);
  assert.ok(Math.abs(portraitBox.width - landscapeBox.height) < 1);
  assert.equal(await page.locator('#hand button').last().getAttribute('aria-pressed'), 'true');
  await action('discard');
  assert.equal(await page.locator('.river .tile').count(), 71);
  await scene('E');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.is-rotated dialog[open]').waitFor({ state: 'visible' });
  assert.match(await page.locator('dialog').innerText(), /一炮多响/);
  const rotatedPanel = await page.locator('dialog').boundingBox();
  assert.ok(rotatedPanel.x >= 0 && rotatedPanel.y >= 0);
  assert.ok(
    rotatedPanel.x + rotatedPanel.width <= 390 && rotatedPanel.y + rotatedPanel.height <= 844,
    JSON.stringify(rotatedPanel),
  );
  await page.getByRole('button', { name: '关闭' }).click();
  assert.deepEqual(errors, []);

  const touchPage = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await touchPage.goto(new URL('index.html', import.meta.url).href);
  await touchPage.locator('.is-rotated [data-mode="F"]').tap();
  await touchPage.locator('#hand button').last().tap();
  await touchPage.locator('[data-action="discard"]').tap();
  assert.equal(await touchPage.locator('.river .tile').count(), 71);
  console.log(
    'OK: A–H, five meld origins, stable upgrade slots, three hidden draws, winning tile spacing, actions and scoring, full rivers, and five viewport sizes.',
  );
} finally {
  await browser.close();
}
