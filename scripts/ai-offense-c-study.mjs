// Offline paired comparison and single-discard replay for the frozen C experiment.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { createAiObservation, evaluateDiscards } from '@nanjing-mahjong/game-core';
import { assignment, rng, simulate, strategies } from './ai-simulation.mjs';
const [mode, phase = 'dev', output] = process.argv.slice(2);
const fullD = phase === 'dev-d123',
  studyD = fullD || phase === 'dev-d',
  root =
    output ?? (studyD ? 'data/ai-benchmark/offense-d-1541' : 'data/ai-benchmark/offense-c-1521'),
  control = studyD ? 'C' : 'A',
  experiment = fullD ? 'D' : studyD ? 'D1' : 'C';
assert.ok(['dev', 'dev-d', 'dev-d123', 'holdout'].includes(phase));
const dev = phase !== 'holdout',
  k = studyD ? 24 : dev ? 32 : 180,
  first = studyD ? 15410000 : dev ? 15210000 : 15220000;
const baseline = 'AI_V1_2',
  arm = (a) => 'AI_OFFENSE_' + a;
const file = (a) =>
    studyD && a !== 'D' ? `${root}/dev-d-${a === 'D1' ? 'D' : a}` : `${root}/${phase}-${a}`,
  read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const journal = (a) =>
  readFileSync(file(a) + '.json.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
const schedule = (a, name = arm(a)) =>
  Array.from({ length: k * 4 }, (_, i) => ({
    seed: first + (i >> 2),
    seats: assignment(name, baseline, i, true),
  }));
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
const valid = (r) => {
  assert.ok(!r.error && !r.illegal, r.error);
  assert.equal(r.fallbackEvents.length, 0);
};
function replay(r) {
  const { seed } = r,
    seats = r.seats.map((name, i) => (r.versions[i] === 'offense-dev-D' ? arm('D1') : name)),
    candidate = arm(experiment),
    seat = seats.indexOf(candidate),
    cases = [];
  const original = simulate({
    seed,
    seats,
    evaluation: true,
    attackEvaluation: true,
    paired: [candidate],
    eachAttackChange: true,
    onAttackChange({ match, random, priorNet, hand, step, attack, seat: actor }) {
      if (cases.length === 4 || cases.at(-1)?.hand === hand) return;
      assert.equal(actor, seat);
      const o = createAiObservation(match.currentHand),
        rows = evaluateDiscards(o),
        old = rows.find((c) => c.tileId === attack.baseline),
        chosen = rows.find((c) => c.tileId === attack.report.chosen);
      assert.ok(fullD ? [1, 2, 3].includes(old.shanten) : old.shanten === 1);
      assert.equal(chosen.shanten, old.shanten);
      assert.ok(chosen.effectiveTileCount >= old.effectiveTileCount && old.effectiveTileCount > 0);
      const futures = [];
      for (let j = 0; j < 4; j++) {
        const wall = [...match.currentHand.wall];
        const shuffleSeed = j
          ? (Math.imul(seed, 0x9e3779b1) ^
              Math.imul(hand + 1, 0x85ebca6b) ^
              Math.imul(step + 1, 0xc2b2ae35) ^
              j) >>>
            0
          : null;
        if (j) {
          const draw = rng(shuffleSeed);
          for (let i = wall.length - 1; i > 0; i--) {
            const z = Math.floor(draw() * (i + 1));
            [wall[i], wall[z]] = [wall[z], wall[i]];
          }
        }
        const state = { ...match, currentHand: { ...match.currentHand, wall } };
        const net = (tile) => {
          const branch = simulate({
            seed,
            seats,
            evaluation: true,
            attackEvaluation: true,
            fork: { match: state, random, tile },
          });
          valid(branch);
          assert.equal(
            branch.outcome.net.reduce((a, b) => a + b, 0),
            0,
          );
          return priorNet[seat] + branch.outcome.net[seat];
        };
        futures.push({
          shuffleSeed,
          [control.toLowerCase()]: net(old.tileId),
          [experiment.toLowerCase()]: net(chosen.tileId),
        });
      }
      cases.push({
        seed,
        seat,
        hand,
        step,
        old: old.tileId,
        chosen: chosen.tileId,
        ...(studyD && { shanten: old.shanten }),
        oldEffective: old.effectiveTileCount,
        newEffective: chosen.effectiveTileCount,
        futures,
      });
    },
  });
  valid(original);
  assert.deepEqual(original.wallSeeds, r.wallSeeds);
  assert.equal(original.dealerIndex, r.dealerIndex);
  assert.equal(original.steps, r.steps);
  assert.deepEqual(
    original.stats.map((s) => s.net),
    r.stats.map((s) => s.net),
  );
  assert.equal(original.stats[seat].attackChanged, r.stats[seat].attackChanged);
  for (const c of cases)
    assert.equal(c.futures[0][experiment.toLowerCase()], original.pairedHands[c.hand][0]);
  return cases;
}
if (mode === 'schedule') {
  mkdirSync(root, { recursive: true });
  for (const a of fullD ? [experiment] : [control, experiment])
    writeFileSync(file(a) + '-schedule.json', JSON.stringify(schedule(a)), { flag: 'wx' });
} else if (mode === 'forks') {
  assert.ok(dev);
  const rows = journal(experiment),
    cases = [];
  for (let i = 0; i < 8; i++) {
    const r = rows[4 * i + (i % 4)];
    assert.equal(r.seed, first + i);
    assert.deepEqual(
      r.seats.map((n, j) => (r.versions[j] === 'offense-dev-D' ? arm('D1') : n)),
      assignment(arm(experiment), baseline, i, true),
    );
    cases.push(...replay(r));
  }
  const futures = cases.flatMap((c) => c.futures),
    gain = (f) => f[experiment.toLowerCase()] - f[control.toLowerCase()],
    gains = futures.map(gain);
  const mean = (ns) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null);
  const summary = {
    seeds: 8,
    represented: new Set(cases.map((c) => c.seed)).size,
    cases: cases.length,
    pairedFutures: gains.length,
    mean: mean(gains),
    originalMean: mean(cases.map((c) => gain(c.futures[0]))),
    better: gains.filter((x) => x > 0).length,
    worse: gains.filter((x) => x < 0).length,
    tied: gains.filter((x) => x === 0).length,
  };
  save(studyD ? `${root}/${phase}-forks.json` : `${root}/forks.json`, { summary, cases });
  process.stdout.write(JSON.stringify(summary) + '\n');
} else if (mode === 'report') {
  const arms = {},
    blocks = {},
    walls = Array.from({ length: k }, () => []),
    dealers = [];
  for (const a of fullD ? [control, 'D1', experiment] : [control, experiment]) {
    const rows = journal(a),
      ref = read(file(a) + '.json'),
      name = a === 'D1' && ref.config.candidate === arm('D') ? arm('D') : arm(a),
      expected = schedule(a, name),
      totals = Array.from({ length: k }, () => ({ net: 0, hands: 0 }));
    const config = read(file(a) + '.json.config.json');
    assert.deepEqual(config, ref.config);
    assert.deepEqual(config.schedule, expected);
    assert.equal(config.candidate, name);
    assert.equal(config.baseline, baseline);
    assert.ok(config.evaluation && config.attackSchedule && config.rotate);
    assert.equal(config.seed, first);
    assert.equal(rows.length, k * 4);
    assert.equal(ref.matches, rows.length);
    const byStage = { one: 0, two: 0, three: 0 };
    let changes = 0,
      oneAway = 0;
    for (const [i, r] of rows.entries()) {
      const b = i >> 2,
        seat = i % 4;
      valid(r);
      assert.equal(r.index, i);
      assert.equal(r.seed, expected[i].seed);
      assert.deepEqual(r.seats, expected[i].seats);
      assert.deepEqual(
        r.versions,
        r.seats.map((s) => strategies.get(s === name ? arm(a) : s).version),
      );
      dealers[b] ??= r.dealerIndex;
      assert.equal(r.dealerIndex, dealers[b]);
      assert.equal(r.wallSeeds.length, r.hands);
      assert.ok(r.hands > 0);
      const n = Math.min(walls[b].length, r.hands);
      assert.deepEqual(r.wallSeeds.slice(0, n), walls[b].slice(0, n));
      if (r.hands > n) walls[b] = r.wallSeeds;
      assert.equal(
        r.stats.reduce((v, s) => v + s.net, 0),
        0,
      );
      assert.ok(r.stats.every((s) => s.hands === r.hands));
      const s = r.stats[seat],
        d = s.attackDetails;
      assert.ok(d);
      changes += s.attackChanged ?? 0;
      oneAway += d['eligible/one'] ?? 0;
      for (const stage of Object.keys(byStage)) byStage[stage] += d['changed/' + stage] ?? 0;
      if (a === 'D')
        assert.equal(
          Object.keys(byStage).reduce((n, stage) => n + (d['changed/' + stage] ?? 0), 0),
          s.attackChanged ?? 0,
        );
      if (a === 'D1' || a === 'C') assert.equal(d['changed/one'] ?? 0, s.attackChanged ?? 0);
      totals[b].net += s.net;
      totals[b].hands += r.hands;
    }
    const hands = totals.reduce((n, s) => n + s.hands, 0),
      net = totals.reduce((n, s) => n + s.net, 0),
      mean = net / hands,
      table = ref.strategies[name],
      control = ref.strategies[baseline];
    assert.equal(table.seatHands, hands);
    assert.equal(control.seatHands, hands * 3);
    assert.equal(table.netTotal, net);
    assert.equal(control.netTotal, -net);
    assert.equal(ref.hands, hands);
    const residuals = totals.map((s) => (s.net - mean * s.hands) / hands);
    blocks[a] = residuals;
    arms[a] = {
      hands,
      net,
      perHand: mean,
      vsV12: (mean * 4) / 3,
      vsV12CI: ci(
        (mean * 4) / 3,
        residuals.map((x) => (x * 4) / 3),
      ),
      changes,
      ...(studyD && { changesByStage: byStage }),
      oneAway,
      winRate: table.rates.wins,
      selfDraw: table.rates.selfDraw,
      discharges: table.rates.discharges,
      p99Ms: table.p99Ms,
    };
  }
  function ci(mean, residuals) {
    const t = studyD ? 2.068658 : dev ? 2.039513 : 1.973305,
      w = t * Math.sqrt((k / (k - 1)) * residuals.reduce((n, x) => n + x * x, 0));
    return [mean - w, mean + w];
  }
  const delta = arms[experiment].perHand - arms[control].perHand,
    interval = ci(
      delta,
      blocks[experiment].map((c, i) => c - blocks[control][i]),
    );
  const result = {
    first,
    seeds: k,
    matchesPerArm: k * 4,
    arms,
    delta,
    interval,
    ...(studyD
      ? {
          comparison: experiment + ' minus C; development only',
          ...(fullD && {
            addedStagesDelta: arms.D.perHand - arms.D1.perHand,
            addedStagesCI: ci(
              arms.D.perHand - arms.D1.perHand,
              blocks.D.map((v, i) => v - blocks.D1[i]),
            ),
          }),
        }
      : {
          pass: dev
            ? delta > 0 && arms.C.changes >= 100
            : interval[0] > 0 && arms.C.vsV12 >= 1 && arms.C.vsV12CI[0] > 0,
        }),
  };
  save(`${root}/${phase}-decision.json`, result);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else throw Error('Expected schedule, forks or report');
