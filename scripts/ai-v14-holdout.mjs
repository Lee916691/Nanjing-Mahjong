// Recompute the preregistered contrasts from complete seat-rotation blocks only.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import console from 'node:console';
import { summarize } from './ai-benchmark.mjs';
const root = 'data/ai-benchmark/v1.4-holdout',
  candidate = 'AI_V1_4_A',
  report = {};
for (const [group, baseline, firstSeed] of [
  ['main', 'AI_V1_3_1', 14074000],
  ['supplement', 'AI_V1_2', 14075000],
]) {
  const summary = JSON.parse(readFileSync(`${root}/${group}.json`, 'utf8'));
  const rows = readFileSync(`${root}/${group}.json.jsonl`, 'utf8')
    .trim()
    .split('\n')
    .map((r) => JSON.parse(r));
  assert.equal(summary.config.candidate, candidate);
  assert.equal(summary.config.baseline, baseline);
  assert.ok(summary.config.attackHoldout);
  assert.equal(rows.length % 4, 0);
  assert.equal(rows.length, summary.matches);
  let hands = 0,
    prev = [];
  for (const [i, r] of rows.entries()) {
    assert.ok(!r.error && !r.fallbackEvents.length);
    assert.equal(r.index, i);
    assert.equal(r.seed, firstSeed + Math.floor(i / 4));
    assert.deepEqual(
      r.seats,
      Array.from({ length: 4 }, (_, s) => (s === i % 4 ? candidate : baseline)),
    );
    assert.equal(
      r.stats.reduce((n, s) => n + s.net, 0),
      0,
    );
    assert.equal(r.hands, r.wallSeeds.length);
    if (i % 4 === 0) {
      assert.ok(hands < 15000);
      prev = [];
    }
    const common = Math.min(prev.length, r.hands);
    assert.deepEqual(r.wallSeeds.slice(0, common), prev.slice(0, common));
    if (r.hands > prev.length) prev = r.wallSeeds;
    hands += r.hands;
  }
  assert.ok(hands >= 15000);
  assert.equal(hands, summary.hands);
  const computed = summarize(rows),
    c = computed.strategies[candidate],
    b = computed.strategies[baseline];
  assert.equal(c.netTotal, -b.netTotal);
  assert.equal(c.seatHands, hands);
  assert.equal(b.seatHands, hands * 3);
  // Every hand is zero-sum. Thus the seed-cluster contrast vs the three-seat mean is exactly 4/3 of candidate net.
  const arms = {};
  for (const [name, v] of [
    [candidate, c],
    [baseline, b],
  ]) {
    const samples = rows.flatMap((r) => r.stats.filter((_, i) => r.seats[i] === name));
    const sum = (k) => samples.reduce((n, s) => n + (s[k] ?? 0), 0),
      div = (n, d) => (d ? n / d : null);
    arms[name] = {
      netPerSeatHand: v.netPerHand,
      seatHands: v.seatHands,
      p99: v.p99Ms,
      win: v.rates.wins,
      selfDraw: v.rates.selfDraw,
      discharge: v.rates.discharges,
      perWin: v.meanWinIncome,
      perHand: v.winIncome / v.seatHands,
      bigShare: div(sum('bigWins'), v.wins),
      firstStructural: sum('structReady'),
      structuralTurn: v.firstStructuralTurn,
      firstLegal: sum('legalReady'),
      legalTurn: v.firstLegalTurn,
      legalWidth: div(sum('firstLegalUnknown'), sum('legalReady')),
      oneAway: sum('oneAwayHands'),
      converted: sum('oneToLegalHands'),
      censored: sum('oneAwayHands') - sum('oneToLegalHands'),
      drawsToLegal: div(sum('oneToLegalDraws'), sum('oneToLegalHands')),
      ordinaryDiscardPaid: sum('ordinaryDiscardPaid'),
      otherRealTimeNet: sum('otherRealTimeNet'),
      packagePayments: Object.fromEntries(
        ['three-mouth', 'three-pure', 'global'].map((k) => [
          k,
          {
            paid: v.specialLoss[k] ?? 0,
            events: v.specialCount['paid/' + k] ?? 0,
            per10k: (10000 * (v.specialLoss[k] ?? 0)) / v.seatHands,
          },
        ]),
      ),
      sourceIncome: Object.fromEntries(
        Object.entries(v.specialIncome).filter(([k]) => k.startsWith('source/')),
      ),
      patternIncome: v.patternIncome,
    };
    if (name === candidate) {
      arms[name].attack = {
        screened: sum('attackScreened'),
        completed: sum('forecastCount'),
        changed: sum('attackChanged'),
        predictedC: div(sum('forecastC'), sum('forecastCount')),
        effective: sum('forecastEffective'),
        actualLive: sum('forecastConverted'),
        actualC: div(sum('forecastConverted'), sum('forecastEffective')),
        natural: sum('forecastNatural'),
        ended: sum('forecastEnded'),
        meldInterrupted: sum('forecastMeldInterrupted'),
        replacement: sum('forecastReplacement'),
      };
    }
  }
  report[group] = {
    firstSeed,
    lastSeed: rows.at(-1).seed,
    blocks: rows.length / 4,
    matches: rows.length,
    hands,
    seatNetDifference: c.netPerHand - b.netPerHand,
    ci: c.ciHand.map((x) => (x * 4) / 3),
    arms,
  };
}
writeFileSync(root + '/decision.json', JSON.stringify(report, null, 2) + '\n');
console.table(
  Object.fromEntries(
    Object.entries(report).map(([k, { blocks, matches, hands, seatNetDifference, ci }]) => [
      k,
      { blocks, matches, hands, seatNetDifference, ci: ci.join(' .. ') },
    ]),
  ),
);
