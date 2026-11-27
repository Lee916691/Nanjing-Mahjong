'use strict';
/* global document, getComputedStyle, matchMedia, requestAnimationFrame, ResizeObserver, window */

const $ = (id) => document.getElementById(id);
const seats = ['青禾', '晚渡', '望山', '竹隐'];
const winds = ['东', '南', '西', '北'];
const relative = ['本人', '下家', '对家', '上家'];
const initialScores = [1080, 940, 1020, 960];
const flowers = [['春', '兰'], ['夏', '中'], ['梅'], ['秋', '发']];
const scenarios = {
  A: '正常出牌',
  B: '弃牌响应',
  C: '手上杠',
  D: '抢补杠',
  E: '胡牌结算',
  F: '密集牌河',
  G: '副露方向',
  H: '旁家摸牌',
};
const seatDirections = [
  { angle: 0, x: 1, y: 0 },
  { angle: -90, x: 0, y: -1 },
  { angle: 180, x: -1, y: 0 },
  { angle: 90, x: 0, y: 1 },
];
const meldCases = [
  { title: '东风 · 我碰上家', owner: 0, from: 3, face: '东' },
  { title: '南风 · 下家碰我的对家', owner: 1, from: 2, face: '南' },
  { title: '西风 · 对家碰我', owner: 2, from: 0, face: '西' },
  { title: '我碰对家', owner: 0, from: 2, face: '西' },
  { title: '我碰下家', owner: 0, from: 1, face: '北' },
];
let meldCase = 0;
let caseUpgraded = false;
let drawSeat = 1;
let afterOpponentDraw = true;
const labels = [
  ...['万', '条', '筒'].flatMap((suit) => Array.from({ length: 9 }, (_, i) => i + 1 + suit)),
  ...'东南西北中发白梅兰竹菊春夏秋冬',
];
const rivers = [
  '9万 北 1条 4筒 6条 西 3万 2筒',
  '1筒 南 6万 4条 8条 9万 3筒',
  '北 2万 7条 8筒 南 1筒 5万 9筒',
  '西 4万 6筒 2条 9筒 北 8条 7万',
].map((row) => row.split(' '));
const hands = {
  A: '1万 2万 3万 5万 6万 7万 2条 3条 4条 2筒 3筒 4筒 东 8筒',
  B: '1万 2万 3万 2条 3条 4条 3筒 4筒 5筒 5筒 5筒 东 东',
  C: '1万 1万 1万 1万 2万 3万 2条 3条 6筒 8筒 7筒',
  D: '1万 2万 3万 4万 5万 6万 2条 3条 4条 4筒 5筒 东 东',
  E: '1万 1万 3万 3万 6万 6万 2条 2条 4条 4条 2筒 2筒 7筒',
};
const choices = {
  A: ['discard'],
  B: ['hu', 'peng', 'ming', 'pass'],
  C: ['concealed', 'upgrade', 'discard'],
  D: ['hu', 'pass'],
  E: [],
  F: ['discard'],
  G: [],
  H: [],
};
const actionNames = {
  discard: '出牌',
  hu: '胡',
  peng: '碰',
  ming: '明杠',
  pass: '过',
  concealed: '暗杠 · 1万',
  upgrade: '补杠 · 7筒',
};
const westPairs = '1条 1条 3条 3条 5条 5条 6条 6条 1筒 1筒 8筒 8筒 7筒 7筒'.split(' ');
let game;
let selected = -1;
let mode = 'A';
let focusReturn = null;

function tile(label, classes = '', index = null) {
  const pos = (labels.indexOf(label) / (labels.length - 1)) * 100;
  const interactive = index !== null && game.choices.includes('discard');
  const tag = interactive ? 'button' : 'span';
  const attrs = interactive
    ? 'data-index="' + index + '" aria-pressed="' + (index === selected) + '"'
    : 'role="img"';
  return (
    '<' +
    tag +
    ' ' +
    attrs +
    ' aria-label="' +
    label +
    '" title="' +
    label +
    '" class="tile ' +
    classes +
    '" style="--pos:' +
    pos +
    '%"><span class="face"></span></' +
    tag +
    '>'
  );
}
const icon = (id) => '<svg aria-hidden="true"><use href="#' + id + '"/></svg>';
const back = () => '<span class="back" aria-hidden="true"></span>';
const signed = (value) => (value > 0 ? '+' : '') + value;
const meldNames = { peng: '碰', ming: '明杠', concealed: '暗杠', upgrade: '补杠' };
const denseFlowers = [
  ['春', '兰', '竹', '白'],
  ['夏', '中', '菊', '发'],
  ['梅', '冬', '白', '中'],
  ['秋', '发', '白', '中'],
];

function denseDiscards(hand, melds) {
  // This fixture distributes unused ordinary tiles without reusing any physical copy.
  const pool = Array.from({ length: 4 }, () => labels.slice(0, 31)).flat();
  for (const face of hand) pool.splice(pool.indexOf(face), 1);
  for (const meld of melds.flat()) {
    const size = meld.kind === 'ming' ? 4 : 3;
    for (let i = 0; i < size; i++) pool.splice(pool.indexOf(meld.face), 1);
  }
  const rows = [[], [], [], []];
  for (let i = 0; i < 70; i++) rows[(i + 2) % 4].push(pool[(i * 27) % pool.length]);
  return rows;
}

function reset(next) {
  mode = next;
  selected = -1;
  const melds = [
    [],
    [{ kind: 'peng', face: '9条', from: 2 }],
    [],
    [{ kind: 'ming', face: '8万', from: 1 }],
  ];
  if (mode === 'C') melds[0].push({ kind: 'peng', face: '7筒', from: 1 });
  if (mode === 'D') melds[3] = [{ kind: 'peng', face: '6筒', from: 2 }];
  const example = mode === 'G' ? meldCases[meldCase] : null;
  if (example) {
    melds[example.owner] = [
      { kind: caseUpgraded ? 'upgrade' : 'peng', face: example.face, from: example.from },
    ];
  }
  const hand = (hands[mode] ?? hands.A).split(' ');
  if (example || mode === 'H') hand.pop();
  if (example?.owner === 0) hand.splice(-3);
  const discards = mode === 'F' ? denseDiscards(hand, melds) : rivers.map((row) => [...row]);
  if (mode === 'B') discards[3].push('5筒');
  if (mode === 'D') discards[3][2] = '3万';
  if (mode === 'E') discards[3].push('7筒');
  if (example) {
    for (const row of discards) {
      for (let i = row.length - 1; i >= 0; i--) if (row[i] === example.face) row.splice(i, 1);
    }
  }
  if (mode === 'H' && !afterOpponentDraw) discards[drawSeat].push('5筒');
  const notices = [
    ['望山补花 · 梅', '从牌尾补入一张牌，梅放入西位的公开花牌区。'],
    ['晚渡碰 9条', '望山打出 9条，晚渡取牌成碰。横置牌标出来向。'],
  ];
  const head = {
    A: ['你摸入 8筒', '新摸牌单独放在手牌右端。'],
    B: ['竹隐打出 5筒', '北位牌河的末张是这次响应的来源。'],
    C: ['你摸入 7筒', '本手快照提供两种杠候选，亦可直接出牌。'],
    D: ['竹隐声明补杠 · 6筒', '原碰仍在桌上。'],
    E: ['竹隐打出 7筒', '青禾与望山分别选择胡牌。'],
    F: ['牌墙余 4 张', '四家已经打出 70 张牌。你刚摸入 8筒，可以继续出牌。'],
    G: example && [
      example.title,
      caseUpgraded
        ? '第四张牌加入端位，原碰三张保留原位。'
        : '来牌方为' + seats[example.from] + '。',
    ],
    H: [
      seats[drawSeat] + (afterOpponentDraw ? '摸牌' : '打出 5筒'),
      '本场景只显示旁家牌背与公开弃牌。',
    ],
  }[mode];
  const counts = [hand.length, 10, 13, mode === 'D' ? 11 : 10];
  if (example?.owner === 2) counts[2] = 10;
  if (mode === 'H' && afterOpponentDraw) counts[drawSeat]++;
  const openCount = melds.flat().reduce((n, m) => n + (m.kind === 'peng' ? 3 : 4), 0);
  const wall =
    144 -
    counts.reduce((a, b) => a + b) -
    openCount -
    discards.flat().length -
    (mode === 'F' ? denseFlowers : flowers).flat().length;
  game = {
    hand,
    melds,
    discards,
    counts,
    wall,
    scores: [...initialScores],
    choices: [...choices[mode]],
    kongTail: mode === 'C' ? ['9筒', '1筒'] : ['9筒'],
    log: [...notices, head],
    latest:
      mode === 'D' || example || (mode === 'H' && afterOpponentDraw)
        ? null
        : mode === 'H'
          ? drawSeat
          : 3,
    active: example ? null : mode === 'H' ? (afterOpponentDraw ? drawSeat : null) : 0,
    drawn: mode === 'A' || mode === 'C' || mode === 'F',
    opponentDrawn: mode === 'H' && afterOpponentDraw ? drawSeat : null,
    result: null,
    deltas: [0, 0, 0, 0],
  };
  if (mode === 'E') {
    // The west winner has two suits, earning one soft flower for the missing suit.
    game.result = [
      {
        seat: 0,
        payer: 3,
        amount: 128,
        type: '点炮',
        pattern: '七对 · 门清',
        terms: '底分 10 ＋ 七对 40 ＋ 门清 10',
        hard: 2,
        soft: 0,
        factor: '',
        faces: [...hand, '7筒'],
      },
      {
        seat: 2,
        payer: 3,
        amount: 132,
        type: '点炮',
        pattern: '七对 · 门清',
        terms: '底分 10 ＋ 七对 40 ＋ 门清 10',
        hard: 2,
        soft: 1,
        softReason: '缺一（无万）',
        factor: '',
        faces: westPairs,
      },
    ];
    // The settlement snapshot includes a second public flower at the west seat.
    game.wall--;
    settleScores();
  }
  render();
  if (mode === 'E') openPanel('result');
}

function ownedFlowers(seat) {
  if (mode === 'F') return denseFlowers[seat];
  return mode === 'E' && seat === 2 ? ['梅', '菊'] : flowers[seat];
}
function publicRow(entries, seat, className, label) {
  const { angle, x, y } = seatDirections[seat];
  const tileWidth = 22;
  const tileHeight = 31;
  const gap = 3;
  const spans = entries.map(({ turn }) => (turn ? tileHeight : tileWidth));
  const length = spans.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, spans.length - 1);
  let offset = 0;
  const slots = entries
    .map(({ face, role, turn = 0, hidden }, index) => {
      const center = offset + spans[index] / 2;
      offset += spans[index] + gap;
      if (hidden) return '';
      const along = x + y > 0 ? center : length - center;
      const cx = x ? along : tileHeight / 2;
      const cy = y ? along : tileHeight / 2;
      return (
        '<span class="public-slot" data-role="' +
        role +
        '" style="--slot-x:' +
        cx +
        'px;--slot-y:' +
        cy +
        'px;--slot-angle:' +
        (angle + turn) +
        'deg">' +
        (face ? tile(face, role === 'extra' ? 'added' : '') : back()) +
        '</span>'
      );
    })
    .join('');
  return (
    '<div class="' +
    className +
    '" role="group" aria-label="' +
    label +
    '" style="width:' +
    (x ? length : tileHeight) +
    'px;height:' +
    (y ? length : tileHeight) +
    'px">' +
    slots +
    '</div>'
  );
}
function meldMarkup(m, seat) {
  const sourceSeat = m.from === null ? 0 : (m.from - seat + 4) % 4;
  const direct = m.kind === 'ming';
  const claimIndex = [null, direct ? 3 : 2, 1, 0][sourceSeat];
  const localTurn = [0, 90, 0, -90][sourceSeat];
  const entries = Array.from({ length: direct || m.kind === 'concealed' ? 4 : 3 }, (_, index) => ({
    face: m.kind === 'concealed' && (index === 0 || index === 3) ? null : m.face,
    role: index === claimIndex ? 'claim' : 'owned',
    turn: index === claimIndex ? localTurn : 0,
  }));
  if (m.kind === 'peng' || m.kind === 'upgrade') {
    // Reserve the endpoint in both states so upgrading never moves the first three tiles.
    const extra = { face: m.face, role: 'extra', hidden: m.kind === 'peng' };
    if (sourceSeat === 1) entries.unshift(extra);
    else entries.push(extra);
  }
  const source = mode === 'D' && seat === 3 && !game.result;
  const label =
    meldNames[m.kind] +
    ' ' +
    m.face +
    (m.from === null ? '' : ' · 来自' + seats[m.from]) +
    (source ? ' · 补杠来源' : '');
  return publicRow(entries, seat, source ? 'meld source' : 'meld', label);
}
function openMarkup(seat) {
  const flowers = ownedFlowers(seat).map((face) => ({ face, role: 'flower' }));
  return (
    (flowers.length ? publicRow(flowers, seat, 'public-tiles', seats[seat] + '的花牌') : '') +
    game.melds[seat].map((m) => meldMarkup(m, seat)).join('')
  );
}
function standingHand(seat, count, drawn) {
  const across = seat === 2;
  const shape = across ? 'across' : 'side';
  const regular = count - Number(drawn);
  const pitch = across ? 20 : 16;
  const positions = Array.from({ length: count }, (_, i) => {
    const isDraw = drawn && i === regular;
    // Space along the felt. The visible height of a standing tile doesn't affect its place in line.
    const distance = (i - (regular - 1) / 2 + (isDraw ? 0.9 : 0)) * pitch;
    const x = across ? -distance : (-7 * distance) / pitch;
    const y = across ? 0 : seatDirections[seat].y * distance;
    return { isDraw, transform: `translate(${x} ${y})${seat === 1 ? ' scale(-1 1)' : ''}` };
  });
  // The side rows paint far-to-near. Across the table, each back covers its left neighbour's end.
  if (seat === 1 || across) positions.reverse();
  const feet = positions.map(
    ({ transform }) => `<use href="#foot-${shape}" transform="${transform}"/>`,
  );
  const bodies = positions.map(({ transform, isDraw }) => {
    const attrs = isDraw ? 'role="img" aria-label="新摸牌的牌背"' : 'aria-hidden="true"';
    return `<use class="standing-back${isDraw ? ' drawn-back' : ''}" href="#upright-${shape}" transform="${transform}" ${attrs}/>`;
  });
  const label = `${seats[seat]}手牌 ${count} 张${drawn ? '，含新摸牌' : ''}`;
  const view = across ? '-200 -34 400 42' : '-90 -175 180 350';
  return `<svg class="backs backs${seat}" viewBox="${view}" role="group" aria-label="${label}"><title>${label}</title><g class="foot-shadows" aria-hidden="true">${feet.join('')}</g>${bodies.join('')}</svg>`;
}

function renderSeats() {
  $('seats').innerHTML = seats
    .map((name, i) => {
      const active = !game.result && game.active === i;
      const state = game.result
        ? ' · 已结算'
        : active && !game.choices.includes('pass')
          ? ' · 行动中'
          : '';
      const drawn = game.opponentDrawn === i;
      return (
        '<section class="station s' +
        i +
        (active ? ' active' : '') +
        '"><span class="avatar">' +
        icon('av' + i) +
        '</span><div><div class="seat-meta">' +
        winds[i] +
        '位 · ' +
        relative[i] +
        state +
        '</div><div class="player-name">' +
        name +
        (i === 3 ? '<b class="dealer">庄</b>' : '') +
        '</div><div class="score">' +
        game.scores[i].toLocaleString('en-US') +
        '<small>分</small><small class="hand-count">' +
        game.counts[i] +
        ' 张</small></div></div></section>' +
        (i
          ? standingHand(i, game.counts[i], drawn) +
            '<div class="open open' +
            i +
            '">' +
            openMarkup(i) +
            '</div>'
          : '')
      );
    })
    .join('');
  $('self-open').innerHTML = openMarkup(0);
}

function renderRivers() {
  $('rivers').innerHTML = game.discards
    .map((row, seat) => {
      const columns = row.length <= 24 ? 8 : row.length <= 30 ? 10 : 12;
      const rows = Math.max(3, Math.ceil(row.length / columns));
      return (
        '<div class="river river' +
        seat +
        '" role="group" aria-label="' +
        seats[seat] +
        '的弃牌，共 ' +
        row.length +
        ' 张" style="--columns:' +
        columns +
        ';--rows:' +
        rows +
        '">' +
        row
          .map((face, i) =>
            tile(face, game.latest === seat && i === row.length - 1 ? 'latest' : ''),
          )
          .join('') +
        '</div>'
      );
    })
    .join('');
}

function renderTurn() {
  let title = '';
  let hint = '';
  if (game.result) {
    title = '本手已结算';
    hint = game.result.length > 1 ? '一炮多响' : '胡法与付款见明细';
  } else if (game.choices.includes('discard')) {
    title = '轮到你出牌';
    hint =
      selected >= 0 ? '已选 ' + game.hand[selected] + ' · 再点一次打出' : '选择手牌，再次点击出牌';
  }
  const buttons = game.result
    ? '<button class="act primary" data-action="result">查看结算</button>'
    : (selected >= 0 ? '<button class="act pass" data-action="cancel">取消</button>' : '') +
      game.choices
        .map(
          (a) =>
            '<button class="act ' +
            (a === 'hu' ? 'win' : a === 'pass' ? 'pass' : a === 'discard' ? 'primary' : '') +
            '" data-action="' +
            a +
            '" ' +
            (a === 'discard' && selected < 0 ? 'disabled' : '') +
            '>' +
            actionNames[a] +
            '</button>',
        )
        .join('');
  $('actions').innerHTML =
    (title
      ? '<div class="turn"><i></i><b>' + title + '</b><small>' + hint + '</small></div>'
      : '') + (buttons ? '<div class="buttons">' + buttons + '</div>' : '');
  $('hand').innerHTML = game.hand
    .map((f, i) =>
      tile(
        f,
        'hand-tile' +
          (game.drawn && i === game.hand.length - 1 ? ' drawn' : '') +
          (i === selected ? ' selected' : ''),
        i,
      ),
    )
    .join('');
}
function render() {
  renderSeats();
  renderRivers();
  renderTurn();
  $('remaining').textContent = game.wall;
  document.querySelector('.round').textContent = '北位庄家';
  $('event').classList.toggle('event-flash', game.log.length > 3);
  $('event').innerHTML = '<small>牌局动态　›</small><span>' + game.log.at(-1)[0] + '</span>';
  $('modes').innerHTML = Object.entries(scenarios)
    .map(
      ([k, v]) =>
        '<button class="mode" data-mode="' +
        k +
        '" aria-pressed="' +
        (mode === k) +
        '"><em>' +
        k +
        '</em>' +
        v +
        '</button>',
    )
    .join('');
  $('scenario-options').innerHTML =
    mode === 'G'
      ? '<select aria-label="副露案例">' +
        meldCases
          .map(
            ({ title }, i) =>
              '<option value="' +
              i +
              '"' +
              (meldCase === i ? ' selected' : '') +
              '>' +
              title +
              '</option>',
          )
          .join('') +
        '</select><button id="case-toggle" aria-pressed="' +
        caseUpgraded +
        '">' +
        (caseUpgraded ? '恢复碰牌' : '展示补杠') +
        '</button>'
      : mode === 'H'
        ? '<select aria-label="摸牌座位">' +
          [1, 2, 3]
            .map(
              (seat) =>
                '<option value="' +
                seat +
                '"' +
                (drawSeat === seat ? ' selected' : '') +
                '>' +
                relative[seat] +
                ' · ' +
                seats[seat] +
                '</option>',
            )
            .join('') +
          '</select><button id="case-toggle" aria-pressed="' +
          !afterOpponentDraw +
          '">' +
          (afterOpponentDraw ? '模拟出牌' : '恢复摸牌') +
          '</button>'
        : '';
  fit();
}
function note(title, why, delta = '') {
  game.log.push([title, why, delta]);
  $('announce').textContent = title;
}
function settleScores() {
  for (const line of game.result) {
    game.deltas[line.seat] += line.amount;
    game.deltas[line.payer] -= line.amount;
  }
  game.scores = game.scores.map((s, i) => s + game.deltas[i]);
  game.choices = [];
  game.active = null;
  note(
    game.result.length > 1 ? '一炮多响 · 青禾、望山胡牌' : '青禾' + game.result[0].type + '胡牌',
    '北位分别向胡家付款，详情见本手结算。',
    signed(game.deltas[0]) + ' 分',
  );
}
function act(a) {
  if (a === 'result') return openPanel('result');
  if (a === 'cancel') {
    const old = selected;
    selected = -1;
    renderTurn();
    $('hand').children[old]?.focus();
    return;
  }
  if (!game.choices.includes(a)) return;
  if (a === 'discard') {
    if (selected < 0) return;
    const origin = $('hand').children[selected].getBoundingClientRect();
    const [f] = game.hand.splice(selected, 1);
    game.discards[0].push(f);
    game.latest = 0;
    game.drawn = false;
    game.choices = [];
    game.active = null;
    note('你打出 ' + f, '牌已进入东位牌河。');
    requestAnimationFrame(() => animateDiscard(origin, f));
  } else if (a === 'pass') {
    game.choices = [];
    game.active = null;
    note('你选择过', '你放弃了这次响应。');
  } else if (a === 'hu') {
    const rob = mode === 'D';
    game.result = [
      {
        seat: 0,
        payer: 3,
        type: rob ? '抢补杠' : '点炮',
        pattern: '门清 · 平胡',
        terms: '底分 10 ＋ 门清 10',
        hard: 2,
        soft: 0,
        factor: rob ? ' × 抢补杠 3' : '',
        amount: rob ? 144 : 48,
        faces: [...game.hand, rob ? '6筒' : '5筒'],
      },
    ];
    settleScores();
  } else {
    const response = a === 'peng' || a === 'ming';
    const face = response ? '5筒' : a === 'concealed' ? '1万' : '7筒';
    const removed = { peng: 2, ming: 3, concealed: 4, upgrade: 1 }[a];
    for (let i = 0; i < removed; i++) game.hand.splice(game.hand.indexOf(face), 1);
    if (response) {
      game.discards[3].pop();
      game.latest = null;
    }
    const originalPeng = game.melds[0][0];
    if (a === 'upgrade') originalPeng.kind = 'upgrade';
    else game.melds[0].push({ kind: a, face, from: response ? 3 : null });
    game.drawn = a !== 'peng';
    const replacement = game.drawn ? game.kongTail.shift() : null;
    if (game.drawn) {
      game.hand.push(replacement);
      game.wall--;
    }
    const payer = originalPeng?.kind === 'upgrade' ? originalPeng.from : null;
    if (a === 'concealed') {
      game.scores[0] += 30;
      for (let seat = 1; seat < game.scores.length; seat++) game.scores[payer ?? seat] -= 10;
    }
    if (a === 'ming' || a === 'upgrade') {
      game.scores[0] += 20;
      game.scores[a === 'ming' ? 3 : payer] -= 20;
    }
    // The C fixture already supplies both legal kongs. Only the completed candidate is used up.
    game.choices = response ? ['discard'] : game.choices.filter((choice) => choice !== a);
    const tailNote = '从牌尾补入 ' + replacement + '。';
    note(
      '你' + meldNames[a] + ' ' + face,
      {
        peng: '北位的弃牌已移入你的副露。碰后须先出一张牌。',
        ming: '北位点杠支付 20 分。' + tailNote,
        concealed:
          (payer === null
            ? '三家各付 10 分。'
            : '杠后承包，' + seats[payer] + '支付三份，各 10 分。') + tailNote,
        upgrade:
          '三家均过，原碰升级。原点碰者' +
          seats[payer] +
          '支付 20 分，并在本次出牌前承担后续杠分。' +
          tailNote,
      }[a],
      a === 'peng' ? '' : a === 'concealed' ? '+30 分' : '+20 分',
    );
  }
  game.counts[0] = game.hand.length;
  selected = -1;
  render();
  if (a === 'discard') document.querySelector('.river0 .latest')?.classList.add('landed');
  if (a === 'hu') openPanel('result');
}

function animateDiscard(origin, face) {
  const destination = document.querySelector('.river0 .latest')?.getBoundingClientRect();
  if (!destination || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const flight = document.createElement('div');
  flight.className = 'flight';
  flight.innerHTML = tile(face);
  Object.assign(flight.style, {
    left: origin.left + 'px',
    top: origin.top + 'px',
    width: origin.width + 'px',
    height: origin.height + 'px',
  });
  if (document.documentElement.classList.contains('is-rotated')) {
    Object.assign(flight.firstElementChild.style, {
      width: origin.height + 'px',
      height: origin.width + 'px',
      transform: 'translateX(' + origin.width + 'px) rotate(90deg)',
      transformOrigin: 'top left',
    });
  }
  flight.setAttribute('aria-hidden', 'true');
  document.body.append(flight);
  flight.animate(
    [
      { transform: 'none', opacity: 0.95 },
      {
        transform:
          'translate(' +
          (destination.left - origin.left) +
          'px,' +
          (destination.top - origin.top) +
          'px) scale(' +
          destination.width / origin.width +
          ')',
        opacity: 0.3,
      },
    ],
    { duration: 230, easing: 'ease-out' },
  ).onfinish = () => flight.remove();
}

function panelHead(title, sub) {
  return (
    '<div class="panel-head"><small>金陵牌室　/　第 06 手</small><h2>' +
    title +
    '</h2><p>' +
    sub +
    '</p><button class="close" aria-label="关闭">×</button></div>'
  );
}
function resultMarkup() {
  const rows = game.result
    .map(
      (line, i) =>
        '<details class="breakdown" ' +
        (i === 0 ? 'open' : '') +
        '><summary>' +
        seats[line.seat] +
        '　' +
        line.type +
        ' · ' +
        line.pattern +
        '　+' +
        line.amount +
        '</summary><div class="result-tiles" aria-label="公开胡牌牌面" style="--regular-count:' +
        (line.faces.length - 1) +
        '">' +
        line.faces
          .slice(0, -1)
          .map((face) => tile(face))
          .join('') +
        '<span class="winning-slot" role="group" aria-label="胡牌张">' +
        tile(line.faces.at(-1), 'winning-tile') +
        '</span></div><p>胡牌 ' +
        line.faces.at(-1) +
        '　·　硬花 ' +
        line.hard +
        '（' +
        ownedFlowers(line.seat).join('、') +
        '）　·　软花 ' +
        line.soft +
        (line.softReason ? ' · ' + line.softReason : '') +
        '</p><p>花分　（' +
        line.hard +
        ' 硬花 ＋ ' +
        line.soft +
        ' 软花）× 花二 2 ＝ ' +
        (line.hard + line.soft) * 2 +
        ' 分</p><p class="formula">（' +
        line.terms +
        ' ＋ 花分 ' +
        (line.hard + line.soft) * 2 +
        '）<br>× 比下胡 2' +
        line.factor +
        ' ＝ <b>' +
        line.amount +
        ' 分</b></p><p>付款　' +
        seats[line.payer] +
        ' → ' +
        seats[line.seat] +
        '　' +
        line.amount +
        ' 分</p></details>',
    )
    .join('');
  return (
    panelHead(
      game.result.length > 1 ? '一炮多响' : '胡牌结算',
      seats[3] +
        ' · ' +
        (mode === 'D' ? '补杠被抢，原碰保留' : '点炮') +
        '　／　' +
        game.result.map((l) => seats[l.seat]).join('、') +
        '胡牌',
    ) +
    '<div class="panel-body"><div class="scoreboard">' +
    seats
      .map(
        (name, i) =>
          '<div><span>' +
          name +
          '</span><b class="' +
          (game.deltas[i] < 0 ? 'loss' : '') +
          '">' +
          signed(game.deltas[i]) +
          '</b><small>累计 ' +
          game.scores[i] +
          '</small></div>',
      )
      .join('') +
    '</div><h3>计分明细</h3>' +
    rows +
    '<button class="panel-foot" data-close>回看牌桌</button></div>'
  );
}
function historyMarkup() {
  return (
    panelHead('牌局记录', '按发生顺序保留本场景的公开动作与付款依据。') +
    '<div class="panel-body">' +
    [...game.log]
      .reverse()
      .map(
        ([t, why, delta]) =>
          '<div class="event-row"><em>' +
          (delta || '') +
          '</em><strong>' +
          t +
          '</strong><small>' +
          why +
          '</small></div>',
      )
      .join('') +
    (game.result ? '<button class="panel-foot" data-result>查看本手计分</button>' : '') +
    '<details class="breakdown"><summary>特殊事件提示示例</summary><ul><li>花杠 · 春夏秋冬齐全，三家各付 20 分。</li><li>杠开 · 暗杠后从牌尾直接补得普通牌并自摸。</li><li>花开 · 普通补花链未形成新花杠，补得普通牌并自摸。</li><li>天胡 · 庄家初始补花结束，首次出牌前胡牌。</li><li>地胡 · 闲家初始补花后、庄家首次出牌前听牌并报地胡，本手随后合法胡牌。</li><li>全球独钓 · 四组副露，手中单牌钓将。</li><li>三嘴包子 · 三嘴生效后，受益者自然听对对胡，由锁定责任人点炮，按全球独钓自摸付三份。</li><li>三清包子 · 三清有效时他家点出第四组同类碰，按清一色全球独钓自摸结算，由来牌方付三份。</li><li>杠后承包 · 直接明杠成立后，受益者尾补杠开，点杠者承包三份。</li><li>流局 · 本手没有胡牌付款，已经结算的实时分保留。</li></ul></details><button class="panel-foot" data-close>回看牌桌</button></div>'
  );
}
function openPanel(type) {
  if (!$('panel').open) focusReturn = document.activeElement;
  $('panel-content').innerHTML = type === 'result' ? resultMarkup() : historyMarkup();
  $('panel').setAttribute('aria-label', type === 'result' ? '胡牌结算' : '牌局记录');
  if (!$('panel').open) $('panel').showModal();
  $('panel').querySelector('.close').focus();
}
function fit() {
  const root = document.documentElement;
  const viewport = $('viewport');
  const screen = $('screen');
  const stage = $('stage');
  const frame = $('frame');
  const main = document.querySelector('main');
  const nav = document.querySelector('.demo');
  const bounded = matchMedia('(pointer: coarse), (max-width: 700px)').matches;
  const viewWidth = bounded ? viewport.clientWidth : root.clientWidth;
  const viewHeight = bounded ? viewport.clientHeight : root.clientHeight;
  const rotated = bounded && viewWidth < viewHeight;
  const [logicalWidth, logicalHeight] = rotated ? [viewHeight, viewWidth] : [viewWidth, viewHeight];
  root.classList.toggle('is-rotated', rotated);
  root.style.setProperty('--preview-width', logicalWidth + 'px');
  root.style.setProperty('--preview-height', logicalHeight + 'px');
  screen.classList.toggle('compact', logicalHeight <= 570 || logicalWidth <= 875);
  nav.style.maxWidth = '';
  const mainStyle = getComputedStyle(main);
  const width =
    main.clientWidth - parseFloat(mainStyle.paddingLeft) - parseFloat(mainStyle.paddingRight);
  const available =
    logicalHeight -
    document.querySelector('.topbar').offsetHeight -
    nav.offsetHeight -
    parseFloat(mainStyle.gap) -
    parseFloat(mainStyle.paddingTop) -
    parseFloat(mainStyle.paddingBottom) -
    3;
  const scale = Math.min(width / stage.offsetWidth, Math.max(1, available) / stage.offsetHeight);
  stage.style.transform = 'scale(' + scale + ')';
  frame.style.width = stage.offsetWidth * scale + 'px';
  frame.style.height = stage.offsetHeight * scale + 'px';
  if (!screen.classList.contains('compact') && !$('scenario-options').childElementCount)
    nav.style.maxWidth = frame.style.width;
}
$('hand').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-index]');
  if (!btn) return;
  const i = Number(btn.dataset.index);
  if (selected === i) {
    act('discard');
    return;
  }
  selected = i;
  renderTurn();
  $('hand').children[i].focus();
});
$('actions').addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (button) act(button.dataset.action);
});
$('modes').addEventListener('click', (e) => {
  const button = e.target.closest('[data-mode]');
  if (button) {
    caseUpgraded = false;
    afterOpponentDraw = true;
    reset(button.dataset.mode);
    if (!$('panel').open) $('modes').querySelector('[aria-pressed=true]').focus();
  }
});
$('scenario-options').addEventListener('change', (e) => {
  if (mode === 'G') {
    meldCase = Number(e.target.value);
    caseUpgraded = false;
  } else {
    drawSeat = Number(e.target.value);
    afterOpponentDraw = true;
  }
  reset(mode);
  $('scenario-options').querySelector('select').focus();
});
$('scenario-options').addEventListener('click', (e) => {
  if (!e.target.closest('#case-toggle')) return;
  if (mode === 'G') caseUpgraded = !caseUpgraded;
  else afterOpponentDraw = !afterOpponentDraw;
  reset(mode);
  $('case-toggle').focus();
});
$('reset').onclick = () => {
  caseUpgraded = false;
  afterOpponentDraw = true;
  reset(mode);
};
$('event').onclick = $('history').onclick = () => openPanel('history');
$('panel').addEventListener('click', (e) => {
  if (e.target.closest('.close,[data-close]') || e.target === $('panel')) $('panel').close();
  else if (e.target.closest('[data-result]')) openPanel('result');
});
$('panel').addEventListener('close', () => {
  (focusReturn?.isConnected && focusReturn !== document.body
    ? focusReturn
    : $('modes').querySelector('[aria-pressed=true]')
  )?.focus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('panel').open && selected >= 0) act('cancel');
});
window.addEventListener('resize', fit);
new ResizeObserver(fit).observe($('viewport'));
reset('A');
