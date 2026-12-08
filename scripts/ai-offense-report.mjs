// Reconcile the preregistered 1-vs-3 contrast from journals, not rounded summaries.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { assignment, simulate } from './ai-simulation.mjs';
import { summarize } from './ai-benchmark.mjs';
const root = (process.env.AI_OFFENSE_RESULTS ?? 'data/ai-benchmark/offense-1512') + '/';
function audit(label, arm, first, formal = false) {
  const base = root + label + '.json',
    expected = JSON.parse(readFileSync(base, 'utf8'));
  const rows = readFileSync(base + '.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((r) => JSON.parse(r));
  const candidate = 'AI_OFFENSE_' + arm,
    baseline = 'AI_V1_3_1';
  assert.equal(expected.config.candidate, candidate);
  assert.equal(expected.config.baseline, baseline);
  assert.equal(rows.length % 4, 0);
  if (!formal) assert.equal(rows.length, 96);
  let hands = 0,
    walls = [],
    dealer;
  const stages = {};
  for (const [i, r] of rows.entries()) {
    assert.ok(!r.error && !r.illegal && !r.fallbackEvents.length);
    assert.equal(i, r.index);
    assert.equal(r.seed, first + Math.floor(i / 4));
    assert.deepEqual(r.seats, assignment(candidate, baseline, i, true));
    assert.equal(
      r.stats.reduce((a, v) => a + v.net, 0),
      0,
    );
    assert.equal(r.hands, r.wallSeeds.length);
    if (i % 4 === 0) {
      if (formal) assert.ok(hands < 16000);
      walls = [];
      dealer = r.dealerIndex;
    }
    assert.equal(r.dealerIndex, dealer);
    const n = Math.min(walls.length, r.hands);
    assert.deepEqual(r.wallSeeds.slice(0, n), walls.slice(0, n));
    if (r.hands > walls.length) walls = r.wallSeeds;
    hands += r.hands;
    for (const [k, v] of Object.entries(r.stats[i % 4].attackDetails ?? {}))
      stages[k] = (stages[k] ?? 0) + v;
  }
  if (formal) {
    const countStage = (prefix) =>
      ['live', 'one', 'other'].reduce((n, stage) => n + (stages[prefix + '/' + stage] ?? 0), 0);
    const total = (key) => rows.reduce((n, r, i) => n + (r.stats[i % 4][key] ?? 0), 0);
    assert.equal(countStage('eligible'), total('attackScreened'));
    assert.equal(countStage('changed'), total('attackChanged'));
    assert.ok(countStage('changed') > 0 && countStage('eligible') >= countStage('changed'));
    assert.ok(hands >= 16000 && hands <= 20000);
    assert.ok(expected.config.attackHoldout);
  }
  const s = summarize(rows),
    c = s.strategies[candidate],
    b = s.strategies[baseline];
  assert.equal(s.hands, expected.hands);
  assert.equal(c.seatHands, hands);
  assert.equal(b.seatHands, 3 * hands);
  assert.equal(c.netTotal, -b.netTotal);
  assert.equal(c.netTotal, expected.strategies[candidate].netTotal);
  const delta = c.netPerHand - b.netPerHand,
    ci = c.ciHand.map((n) => (n * 4) / 3);
  const stats = (v) => ({
    perHand: v.netPerHand,
    wins: v.rates.wins,
    discharge: v.rates.discharges,
    firstLegalTurn: v.firstLegalTurn,
    sevenPairsShare: v.patternShares['seven-pairs'],
    selfDraw: v.rates.selfDraw,
    perWin: v.meanWinIncome,
    p99: v.p99Ms,
  });
  return {
    arm,
    first,
    last: rows.at(-1).seed,
    blocks: rows.length / 4,
    hands,
    net: c.netTotal,
    delta,
    ci,
    candidate: stats(c),
    baseline: stats(b),
    stages,
    accepted: formal && delta >= 1 && ci[0] > 0,
  };
}
const a = audit('dev-a', 'A', 15120000),
  b = audit('dev-b', 'B', 15120000),
  selected = a.delta >= b.delta ? 'A' : 'B';
if (process.argv[2] === '--selected') console.log(selected);
else if (process.argv[2] === '--replay') {
  // Only the first development block; the observed choice in every fork must replay its real net.
  const journal = readFileSync(root + 'dev-' + selected.toLowerCase() + '.json.jsonl', 'utf8')
    .trim()
    .split('\n');
  const arm = 'AI_OFFENSE_' + selected,
    result = [];
  for (let seat = 0; seat < 4; seat++) {
    const seed = 15120000,
      seats = assignment(arm, 'AI_V1_3_1', seat, true),
      changes = [];
    const run = simulate({
      seed,
      seats,
      evaluation: true,
      paired: [arm],
      onAttackChange({ match, random, priorNet, hand, step, attack }) {
        const branch = (tile) => {
          const r = simulate({ seed, seats, evaluation: true, fork: { match, random, tile } });
          assert.ok(!r.error && !r.fallbackEvents.length);
          return r.outcome.net[seat] + priorNet[seat];
        };
        changes.push({
          hand,
          step,
          old: attack.baseline,
          chosen: attack.report.chosen,
          actual: branch(attack.report.chosen),
          control: branch(attack.baseline),
        });
      },
    });
    assert.ok(!run.error && !run.fallbackEvents.length);
    const old = JSON.parse(journal[seat]);
    assert.deepEqual(run.wallSeeds, old.wallSeeds);
    assert.equal(run.steps, old.steps);
    assert.deepEqual(
      run.stats.map((s) => s.net),
      old.stats.map((s) => s.net),
    );
    for (const r of changes) assert.equal(r.actual, run.pairedHands[r.hand][0]);
    result.push({ seed, seat, hands: run.hands, changes });
  }
  console.log(JSON.stringify(result));
} else
  console.log(
    JSON.stringify(
      {
        a,
        b,
        selected,
        ...(process.argv[2] === '--formal'
          ? { formal: audit('holdout', selected, 15130000, true) }
          : {}),
      },
      null,
      2,
    ),
  );
