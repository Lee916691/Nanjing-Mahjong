// V1.4.2: fixed dev ablations against a common table, aligned by seed and rotated seat.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { createAiObservation, evaluateDiscards } from '@nanjing-mahjong/game-core';
import { offenseTurns, yuque142Turns } from '../packages/game-core/dist/ai/offense.js';
import { twoDrawAdvances } from '../packages/game-core/dist/ai/offense-142.js';
import { assignment, simulate, strategies } from './ai-simulation.mjs';

const [mode, root = 'data/ai-benchmark/v142-dev'] = process.argv.slice(2);
const arms = { C: 'AI_OFFENSE_C', T: 'AI_V1_4_2_T', S: 'AI_V1_4_2_S' };
const base = 'AI_V1_3_1',
  k = 16,
  first = 14261000;
const schedule = (name) =>
  Array.from({ length: k * 4 }, (_, i) => ({
    seed: first + (i >> 2),
    seats: assignment(name, base, i, true),
  }));
const save = (name, data) =>
  writeFileSync(`${root}/${name}.json`, JSON.stringify(data, null, 2) + '\n');
const read = (name) => JSON.parse(readFileSync(`${root}/${name}.json`, 'utf8'));
const valid = (r) => {
  assert.ok(!r.error && !r.illegal, r.error);
  assert.equal(r.fallbackEvents.length, 0);
};
if (mode === 'schedule') {
  mkdirSync(root, { recursive: true });
  for (const [arm, name] of Object.entries(arms))
    writeFileSync(`${root}/${arm}-schedule.json`, JSON.stringify(schedule(name)), { flag: 'wx' });
} else if (mode === 'examples') {
  const expected = new Map([
    [8, 'wind-south-1'],
    [10, 'tong-9-4'],
    [25, 'wan-8-1'],
    [36, 'tong-7-3'],
    [44, 'tiao-7-4'],
  ]);
  let n = 0;
  const examples = [];
  const original = simulate({
    seed: 15610136,
    seats: [arms.C, base, base, base],
    evaluation: true,
    attackProbe(g, actual, plan, hand, step) {
      if (hand !== 4 || !expected.has(++n)) return;
      const o = createAiObservation(g),
        variants = Object.fromEntries(
          ['C', 'T', 'S', 'TS'].map((a) => [
            a,
            offenseTurns(a).discard(g, () => 0, true, plan).action.tileId,
          ]),
        );
      assert.equal(yuque142Turns().discard(g, () => 0, true, plan).action.tileId, variants.S);
      assert.equal(variants.C, expected.get(n));
      assert.equal(variants.T, n === 25 ? 'wan-1-4' : variants.C);
      assert.equal(variants.S, n === 44 ? 'tiao-4-2' : variants.C);
      assert.equal(variants.TS, n === 44 ? variants.S : variants.T);
      const rows = evaluateDiscards(o),
        c = rows.find((x) => x.tileId === variants.C);
      const near = [25, 36].includes(n)
        ? rows
            .filter((x) => x.shanten === 2 && x.effectiveTileCount >= c.effectiveTileCount - 1)
            .map((x) => ({
              tile: x.tileId,
              E: x.effectiveTileCount,
              score: twoDrawAdvances(
                o,
                o.hand.find((t) => t.id === x.tileId),
                x,
              ),
            }))
        : [];
      examples.push({
        n,
        actor: o.playerIndex,
        step,
        actual,
        arms: variants,
        near,
        unknown: o.knownCounts.reduce((sum, k) => sum + 4 - k, 0),
      });
    },
  });
  valid(original);
  // Frozen historical match: seed 15610136, fifth hand (zero-based index 4).
  assert.equal(original.steps, 5615);
  assert.equal(
    createHash('sha256').update(JSON.stringify(original.wallSeeds)).digest('hex'),
    'ea9a9f07bd1dcca151711e1d51c2356fc01b4fb58157bd4d15deb7098a7b8b51',
  );
  assert.deepEqual(
    original.stats.map((s) => s.net),
    [-86, 454, 86, -454],
  );
  assert.equal(examples.length, 5);
  save('five-final', examples);
} else if (mode === 'report') {
  const armsReport = {},
    residual = {},
    walls = new Map();
  for (const [arm, name] of Object.entries(arms)) {
    const file = arm === 'T' ? 'T-all' : arm;
    const summary = read(file),
      expected = schedule(name),
      rows = readFileSync(`${root}/${file}.json.jsonl`, 'utf8')
        .trimEnd()
        .split('\n')
        .map(JSON.parse);
    assert.deepEqual(summary.config, read(`${file}.json.config`));
    assert.deepEqual(summary.config.schedule, expected);
    assert.ok(summary.config.evaluation && summary.config.rotate && summary.config.attackSchedule);
    assert.equal(summary.attempted, k * 4);
    assert.equal(summary.matches, k * 4);
    assert.equal(rows.length, k * 4);
    const blocks = Array.from({ length: k }, () => ({ net: 0, hands: 0 }));
    let changes = 0;
    for (const [i, r] of rows.entries()) {
      valid(r);
      assert.equal(r.index, i);
      assert.equal(r.seed, expected[i].seed);
      assert.deepEqual(r.seats, expected[i].seats);
      assert.deepEqual(
        r.versions,
        r.seats.map((n) => strategies.get(n).version),
      );
      assert.equal(r.wallSeeds.length, r.hands);
      assert.ok(r.hands > 0 && r.stats.every((s) => s.hands === r.hands));
      assert.equal(
        r.stats.reduce((a, s) => a + s.net, 0),
        0,
      );
      const w = walls.get(r.seed);
      if (w) {
        assert.equal(w.dealerIndex, r.dealerIndex);
        const common = Math.min(r.hands, w.hands);
        assert.deepEqual(r.wallSeeds.slice(0, common), w.wallSeeds.slice(0, common));
      }
      if (!w || r.hands > w.hands) walls.set(r.seed, r);
      const seat = i % 4;
      blocks[i >> 2].net += r.stats[seat].net;
      blocks[i >> 2].hands += r.hands;
      changes += r.stats[seat].attackChanged ?? 0;
    }
    const table = summary.strategies[name];
    assert.equal(
      table.netTotal,
      blocks.reduce((a, b) => a + b.net, 0),
    );
    assert.equal(
      summary.hands,
      blocks.reduce((a, b) => a + b.hands, 0),
    );
    assert.equal(table.seatHands, summary.hands);
    residual[arm] = blocks.map((b) => (b.net - table.netPerHand * b.hands) / summary.hands);
    const report = {
      hands: summary.hands,
      net: table.netTotal,
      perHand: table.netPerHand,
      p99Ms: table.p99Ms,
      meanMs: table.meanMs,
      hu: table.rates.wins,
      discharge: table.rates.discharges,
    };
    armsReport[arm] = report;
    if (arm === 'C') continue;
    const forks = [];
    for (let j = 0; j < 8; j++) {
      const seat = j % 4,
        r = rows[j * 4 + seat];
      let last = -1,
        used = 0;
      const track = simulate({
        seed: r.seed,
        seats: r.seats,
        attackEvaluation: true,
        evaluation: true,
        paired: [name],
        eachAttackChange: true,
        onAttackChange({ match, random, priorNet, hand, step, attack, seat: actor }) {
          if (actor !== seat || last === hand || used >= 4) return;
          last = hand;
          used++;
          const scores = [attack.baseline, attack.report.chosen].map((tile) => {
            const sub = simulate({
              seed: r.seed,
              seats: r.seats,
              evaluation: true,
              attackEvaluation: true,
              fork: { match, random, tile },
            });
            valid(sub);
            assert.equal(
              sub.outcome.net.reduce((a, b) => a + b, 0),
              0,
            );
            return priorNet[seat] + sub.outcome.net[seat];
          });
          forks.push({
            seed: r.seed,
            seat,
            hand,
            step,
            from: attack.baseline,
            to: attack.report.chosen,
            control: scores[0],
            candidate: scores[1],
          });
        },
      });
      valid(track);
      assert.equal(track.steps, r.steps);
      assert.deepEqual(track.wallSeeds, r.wallSeeds);
      assert.deepEqual(
        track.stats.map((s) => s.net),
        r.stats.map((s) => s.net),
      );
      for (const f of forks.filter((f) => f.seed === r.seed))
        assert.equal(track.pairedHands[f.hand][0], f.candidate);
    }
    save(`${arm}-forks`, forks);
    const delta = table.netPerHand - armsReport.C.perHand,
      w =
        2.13145 *
        Math.sqrt(
          (k / (k - 1)) * residual[arm].reduce((sum, x, i) => sum + (x - residual.C[i]) ** 2, 0),
        );
    const forkMean = forks.length
      ? forks.reduce((n, x) => n + x.candidate - x.control, 0) / forks.length
      : null;
    Object.assign(report, {
      changes,
      delta,
      ci: [delta - w, delta + w],
      forks: forks.length,
      forkMean,
      pass: delta > 0 && changes >= 8 && forkMean !== null && forkMean >= 0,
    });
  }
  const result = {
    seed: first,
    seeds: k,
    arms: armsReport,
    holdout: armsReport.T.pass && armsReport.S.pass,
  };
  save('decision', result);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else throw Error('Expected schedule, examples or report');
