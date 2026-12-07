// Reproduce the frozen stage-two schedule, then audit and summarize its complete journal.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import { summarize } from './ai-benchmark.mjs';
const withM = process.argv.includes('--improvement'),
  firstSeed = withM ? 14072000 : 14071000;
const base = 'AI_V1_3_1',
  arms = withM ? ['AI_V1_4_A', 'AI_V1_4_A_M'] : [base, 'AI_V1_4_A', 'AI_V1_4_B', 'AI_V1_4_C'];
const root = withM ? 'data/ai-benchmark/v1.4-improvement' : 'data/ai-benchmark/v1.4-eq',
  schedule = [];
for (let i = 0; i < 24; i++)
  for (let seat = 0; seat < 4; seat++)
    for (let j = 0; j < arms.length; j++) {
      const seats = Array(4).fill(base),
        arm = arms[(j + seat + i) % arms.length];
      seats[seat] = arm;
      schedule.push({ seed: firstSeed + i, seats, seat, arm });
    }
if (process.argv[2] === 'schedule') {
  mkdirSync(root, { recursive: true });
  writeFileSync(root + '/schedule.json', JSON.stringify(schedule));
} else {
  const rows = readFileSync(root + '/development.json.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    JSON.parse(readFileSync(root + '/development.json.config.json', 'utf8')).schedule,
    schedule,
  );
  assert.equal(rows.length, schedule.length);
  const byArm = new Map(arms.map((a) => [a, []])),
    walls = new Map();
  for (const [i, r] of rows.entries()) {
    const { seed, seats, seat, arm } = schedule[i];
    assert.equal(r.index, i);
    assert.equal(r.seed, seed);
    assert.deepEqual(r.seats, seats);
    assert.ok(!r.error && !r.fallbackEvents.length);
    assert.equal(
      r.stats.reduce((n, s) => n + s.net, 0),
      0,
    );
    assert.equal(r.wallSeeds.length, r.hands);
    const prev = walls.get(seed) ?? [],
      common = Math.min(prev.length, r.hands);
    assert.deepEqual(prev.slice(0, common), r.wallSeeds.slice(0, common));
    if (r.hands > prev.length) walls.set(seed, r.wallSeeds);
    byArm.get(arm).push({ ...r, stats: [r.stats[seat]], seats: [arm] });
  }
  const report = {},
    clusters = {};
  for (const [arm, group] of byArm) {
    const v = summarize(group).strategies[arm];
    const sum = (k) => group.reduce((n, r) => n + (r.stats[0][k] ?? 0), 0);
    const div = (n, d) => (d ? n / d : null);
    clusters[arm] = Array.from({ length: 24 }, (_, i) =>
      group
        .filter((r) => r.seed === firstSeed + i)
        .reduce(([n, h], r) => [n + r.stats[0].net, h + r.hands], [0, 0]),
    );
    report[arm] = {
      hands: v.seatHands,
      net: v.netTotal,
      netPerHand: v.netPerHand,
      netPerMatch: v.netPerMatch,
      p99: v.p99Ms,
      handsPerWorkerSecond: (v.seatHands * 1000) / group.reduce((s, r) => s + r.ms, 0),
      win: v.rates.wins,
      selfDraw: v.rates.selfDraw,
      discharge: v.rates.discharges,
      winIncome: v.meanWinIncome,
      structuralHands: sum('structReady'),
      structuralTurn: v.firstStructuralTurn,
      legalHands: sum('legalReady'),
      legalTurn: v.firstLegalTurn,
      firstLegalWidth: div(sum('firstLegalUnknown'), sum('legalReady')),
      oneAwayHands: sum('oneAwayHands'),
      oneToLegalHands: sum('oneToLegalHands'),
      censored: sum('oneAwayHands') - sum('oneToLegalHands'),
      naturalDrawsToLegal: div(sum('oneToLegalDraws'), sum('oneToLegalHands')),
    };
  }
  function paired(a, b) {
    const A = report[a],
      B = report[b],
      diff = A.netPerHand - B.netPerHand;
    // Paired ratio-estimator influence by seed, allowing matches to end at different lengths.
    const residues = clusters[a].map(([n, h], i) => {
      const [m, k] = clusters[b][i];
      return (n - h * A.netPerHand) / A.hands - (m - k * B.netPerHand) / B.hands;
    });
    const width = 2.069 * Math.sqrt((24 / 23) * residues.reduce((s, x) => s + x * x, 0));
    return { diff, ci: [diff - width, diff + width] };
  }
  const contrasts = {};
  for (let i = 1; i < arms.length; i++)
    for (let j = 0; j < i; j++) contrasts[arms[i] + ' vs ' + arms[j]] = paired(arms[i], arms[j]);
  const result = { report, contrasts };
  writeFileSync(root + '/paired.json', JSON.stringify(result, null, 2) + '\n');
  console.table(report);
  console.log(contrasts);
}
