import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { interval } from './ai-benchmark.mjs';
import { candidate } from './ai-143-match.mjs';
import { dir, first, target, groups, fingerprint, readBlock } from './ai-143-run.mjs';

function add(target, source) {
  for (const [key, value] of Object.entries(source)) target[key] = (target[key] ?? 0) + value;
}
function estimate(samples) {
  const sum = samples.reduce((s, [n]) => s + n, 0);
  const n = samples.reduce((s, [, count]) => s + count, 0);
  const mean = n ? sum / n : null;
  return { sum, n, mean, seeds: samples.length, ci: n ? interval(samples, mean, n) : null };
}
export function comparePairs(pairs) {
  const actual = {},
    control = {},
    bySeed = new Map(),
    walls = new Set();
  let better = 0,
    worse = 0;
  for (const p of pairs) {
    add(actual, p.actual);
    add(control, p.control);
    walls.add([p.seed, p.wallSeed, p.dealer, p.seat].join('/'));
    const diff = p.actual.net - p.control.net;
    if (diff > 0) better++;
    if (diff < 0) worse++;
    const cluster = bySeed.get(p.seed) ?? [0, 0];
    cluster[0] += diff;
    cluster[1]++;
    bySeed.set(p.seed, cluster);
  }
  return {
    actual,
    control,
    better,
    worse,
    same: pairs.length - better - worse,
    wallSeats: walls.size,
    delta: estimate([...bySeed.values()]),
  };
}
export function analyze(group, rows) {
  const totals = { candidate: { n: 0 }, baseline: { n: 0 } },
    bySeed = new Map(),
    pairs = [],
    excluded = {};
  let hands = 0,
    selected = 0,
    discards = 0,
    eligible = 0,
    multiple = 0;
  for (const row of rows) {
    const cluster = bySeed.get(row.seed) ?? [0, 0];
    bySeed.set(row.seed, cluster);
    for (const h of row.hands) {
      hands++;
      cluster[1]++;
      for (const [seat, a] of h.accounts.entries()) {
        const isNew = row.seats[seat] === candidate;
        const side = isNew ? totals.candidate : totals.baseline;
        side.n++;
        add(side, a);
        // Sum integer minority scores before applying the zero-sum 4/3 conversion.
        if (isNew === (group === 'A')) cluster[0] += group === 'A' ? a.net : -a.net;
      }
    }
    const seen = new Set();
    for (const p of row.pairs) {
      if (seen.has(p.hand)) multiple++;
      seen.add(p.hand);
      discards += p.discards;
      eligible += p.eligible;
      add(excluded, p.excluded);
      pairs.push({
        group,
        seed: row.seed,
        rotation: row.rotation,
        wallSeed: row.wallSeeds[p.hand],
        dealer: row.hands[p.hand].dealer,
        ...p,
      });
    }
    selected += seen.size;
  }
  const delta = estimate([...bySeed.values()].map(([net, n]) => [(net * 4) / 3, n]));
  assert.equal(totals.candidate.net + totals.baseline.net, 0);
  assert.ok(
    Math.abs(
      delta.mean -
        (totals.candidate.net / totals.candidate.n - totals.baseline.net / totals.baseline.n),
    ) < 1e-8,
  );
  const changed = pairs.filter((p) => p.changes.length);
  const pure = pairs.filter((p) => p.threePure);
  const summary = {
    matches: rows.length,
    hands,
    totals,
    delta,
    selected,
    extraSeats: multiple,
    discards,
    eligible,
    excluded,
    evaluatedHands: pairs.filter((p) => p.eligible).length,
    noDiscard: pairs.filter((p) => !p.discards).length,
    changes: changed.reduce((s, p) => s + p.changes.length, 0),
    all: comparePairs(pairs),
    changed: comparePairs(changed),
    pure: comparePairs(pure),
    pureEligible: pure.filter((p) => p.eligible).length,
    pureChanged: pure.filter((p) => p.changes.length).length,
    pureDiscardChoices: pure.flatMap((p) =>
      p.changes.map((c) => {
        const keepsSuit = (tile) =>
          c.hand.every((id) => id === tile || id.split('-')[0] === p.threePure);
        return {
          seed: p.seed,
          hand: p.hand,
          seat: p.seat,
          suit: p.threePure,
          old: keepsSuit(c.old),
          chosen: keepsSuit(c.chosen),
        };
      }),
    ),
  };
  return { summary, pairs };
}
const fields = {
  net: '净分',
  win: '胡牌',
  self: '自摸',
  discard: '放铳',
  loss: '放铳实付',
  income: '胡牌收入',
  paid: '胡牌支出',
  pureWin: '清一色胡',
  threeIncome: '三清收入',
  threePaid: '三清支出',
};
const kinds = { wan: '万', tong: '筒', tiao: '条', wind: '风' };
function tileName(id) {
  const [kind, value] = id.split('-');
  const winds = { east: '东', south: '南', west: '西', north: '北' };
  return (winds[value] ?? '一二三四五六七八九'[Number(value) - 1]) + kinds[kind];
}
function csv(pairs) {
  const header = [
    '组',
    '种子',
    '轮换少数席(0起)',
    '局序(1起)',
    '墙种',
    '庄家(0起)',
    '替换席(0起)',
    '前三组同类',
    '三副露弃牌次数',
    '进攻评价次数',
    '改弃次数',
    '首次分歧副露牌面',
    '首次分歧暗手',
    '首次分歧原版弃牌',
    '首次分歧候选弃牌',
    '首次改弃余墙',
    '候选减原版净分',
    ...['候选', '原版'].flatMap((v) => Object.values(fields).map((k) => v + k)),
  ];
  const rows = pairs.map((p) => {
    const c = p.changes[0];
    return [
      p.group,
      p.seed,
      p.rotation,
      p.hand + 1,
      p.wallSeed,
      p.dealer,
      p.seat,
      kinds[p.threePure] ?? '',
      p.discards,
      p.eligible,
      p.changes.length,
      c?.melds.map(tileName).join(' '),
      c?.hand.map(tileName).join(' '),
      c && tileName(c.old),
      c && tileName(c.chosen),
      c?.wall,
      p.actual.net - p.control.net,
      ...[p.actual, p.control].flatMap((a) => Object.keys(fields).map((k) => a[k])),
    ];
  });
  return '\uFEFF' + [header, ...rows].map((row) => row.join(',')).join('\r\n') + '\r\n';
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = fingerprint();
  assert.equal(JSON.parse(readFileSync(dir + '/manifest.json')).id, id);
  const rows = { A: [], B: [] },
    totals = { A: 0, B: 0 };
  for (let seed = first; groups.some((g) => totals[g] < target); seed++) {
    const block = readBlock(seed, id);
    for (const g of groups) {
      if (totals[g] >= target) continue;
      block[g].forEach((row, rotation) => {
        rows[g].push({ ...row, rotation });
        totals[g] += row.hands.length;
      });
    }
  }
  const report = { id, first, target },
    pairs = [];
  for (const g of groups) {
    const result = analyze(g, rows[g]);
    pairs.push(...result.pairs);
    report[g] = result.summary;
    assert.equal(report[g].hands, totals[g]);
  }
  const scenarios = new Map();
  const unique = [];
  for (const p of pairs) {
    const key = [p.seed, p.wallSeed, p.dealer, p.seat].join('/');
    if (!scenarios.has(key)) scenarios.set(key, new Set());
    const outcomes = scenarios.get(key);
    const outcome = JSON.stringify([p.changes, p.actual, p.control]);
    if (!outcomes.has(outcome)) unique.push(p);
    outcomes.add(outcome);
  }
  report.wallSeats = scenarios.size;
  report.distinctOutcomes = [...scenarios.values()].filter((s) => s.size > 1).length;
  report.unique = {
    all: comparePairs(unique),
    changed: comparePairs(unique.filter((p) => p.changes.length)),
    pure: comparePairs(unique.filter((p) => p.threePure)),
    pureEligible: unique.filter((p) => p.threePure && p.eligible).length,
    pureChanged: unique.filter((p) => p.threePure && p.changes.length).length,
  };
  writeFileSync(dir + '/pairs.jsonl', pairs.map((p) => JSON.stringify(p)).join('\n') + '\n');
  writeFileSync(dir + '/pairs.csv', csv(pairs));
  writeFileSync(dir + '/report.json', JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report) + '\n');
}
