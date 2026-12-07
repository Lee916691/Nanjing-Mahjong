// Offline diagnostics only. Check the historical trajectory before publishing any branch results.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { createAiObservation } from '@nanjing-mahjong/game-core';
import { assessAttack } from '../packages/game-core/dist/ai/attack.js';
import { simulate } from './ai-simulation.mjs';

const root = 'data/ai-benchmark/v1.4-improvement';
const schedule = JSON.parse(readFileSync(root + '/schedule.json', 'utf8'));
const rows = readFileSync(root + '/development.json.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s));
assert.equal(rows.length, 192);
if (process.argv[2] === '--report') {
  const arms = {};
  const inc = (o, key, n) => (o[key] = (o[key] ?? 0) + n);
  for (const [i, entry] of schedule.entries()) {
    const r = JSON.parse(readFileSync(`${root}/replay/${i}.json`, 'utf8'));
    for (const k of ['seed', 'seat', 'arm']) assert.equal(r[k], entry[k]);
    assert.equal(r.index, i);
    const a = (arms[r.arm] ??= { coverage: {}, forecast: {}, receipts: {}, forks: 0, forkNet: 0 });
    for (const key of ['coverage', 'forecast'])
      for (const [k, v] of Object.entries(r[key])) inc(a[key], k, v);
    for (const x of r.changes) {
      a.forks++;
      a.forkNet += x.actual.net[r.seat] - x.control.net[r.seat];
    }
    // Conditioned on changed sites only; do not interpret these as unconditional win rates.
    for (const d of r.details)
      for (const role of ['old', 'next'])
        for (const b of d[role].branches)
          for (const w of b.waits)
            for (const source of ['self', 'discard']) {
              const ev = w[source];
              if (!ev || !w.unknown) continue;
              const m = b.unknown * w.unknown;
              const s = (a.receipts[role + '/' + source] ??= {
                mass: 0,
                points: 0,
                fourHard: 0,
                exempt: 0,
                patterns: {},
              });
              s.mass += m;
              s.points +=
                m *
                (source === 'self'
                  ? w.selfIncome
                  : w.payers.reduce((n, x) => n + x.amount, 0) / w.payers.length);
              if (ev.hardFlowerCount >= 4) s.fourHard += m;
              else s.exempt += m;
              for (const p of ev.patterns) inc(s.patterns, p, m);
            }
  }
  for (const a of Object.values(arms))
    for (const s of Object.values(a.receipts)) {
      s.mean = s.mass ? s.points / s.mass : null;
      s.patternShares = Object.fromEntries(
        Object.entries(s.patterns).map(([p, m]) => [p, m / s.mass]),
      );
    }
  writeFileSync(root + '/replay-summary.json', JSON.stringify(arms, null, 2) + '\n');
  process.exit(0);
}
const shard = Number(process.argv[2] ?? 0),
  shards = Number(process.argv[3] ?? 1);
assert.ok(
  Number.isInteger(shards) && shards > 0 && Number.isInteger(shard) && shard >= 0 && shard < shards,
);
mkdirSync(root + '/replay', { recursive: true });
for (const [index, { seed, seat, arm, seats }] of schedule.entries()) {
  if (index % shards !== shard) continue;
  const lambda = arm.endsWith('_M') ? 0.5 : 0;
  const changes = [],
    details = [],
    coverage = {
      discards: 0,
      ordinary: 0,
      common: 0,
      changed: 0,
      shapeOpportunity: 0,
      realized: 0,
      offMs: 0,
      onMs: 0,
    };
  const file = `${root}/replay/${index}.json`;
  const verify = (r) => {
    if (r.error || r.fallbackEvents.length) {
      writeFileSync(file + '.failure', JSON.stringify(r));
      throw Error(r.error ?? 'Unexpected fallback');
    }
  };
  const run = simulate({
    seed,
    seats,
    paired: [arm],
    evaluation: true,
    attackEvaluation: true,
    attackProbe(game, chosen, plan, hand, step, attack) {
      if (game.currentPlayerIndex !== seat) return;
      coverage.discards++;
      if (['wall-head', 'initial-dealer'].includes(game.selfDrawProvenance?.source))
        coverage.ordinary++;
      if (!attack) return;
      const { baseline, report } = attack;
      const o = createAiObservation(game);
      // Separate, equally cold decision-local caches for cost comparisons; do not affect RNG.
      const time = (l, k) => {
        const start = performance.now(),
          r = assessAttack(o, baseline)(0, { lambda: l });
        coverage[k] += performance.now() - start;
        return r;
      };
      const off = time(0, 'offMs'),
        on = time(0.5, 'onMs');
      assert.equal((lambda ? on : off).chosen, chosen);
      if (!off.reason && !on.reason) {
        coverage.common++;
        if (on.chosen !== off.chosen) coverage.changed++;
        if (on.candidates.some((c) => c.M > 0)) coverage.shapeOpportunity++;
      }
      if (chosen !== baseline) {
        coverage.realized++;
        const d = assessAttack(o, baseline)(0, { details: true, lambda });
        assert.equal(d.chosen, chosen);
        const pick = (id) => {
          const c = d.candidates.find((x) => x.tileId === id);
          return {
            ...c,
            Qstar: report.n < 8 ? c.Qdiscard : c.Q,
            Cstar: report.n < 8 ? c.Cdiscard : c.C,
          };
        };
        details.push({ hand, step, baseline, chosen, old: pick(baseline), next: pick(chosen) });
      }
    },
    onAttackChange({ hand, step, match, random, attack, priorNet }) {
      const branch = (tile) => {
        const r = simulate({
          seed,
          seats,
          evaluation: true,
          fork: { match, random, tile, attackDiagnostics: true },
        });
        verify(r);
        return {
          outcome: r.outcome,
          payments: r.attackTransfers,
          net: r.outcome.net.map((x, i) => x + priorNet[i]),
        };
      };
      changes.push({
        hand,
        step,
        seat,
        actual: branch(attack.report.chosen),
        control: branch(attack.baseline),
      });
    },
  });
  verify(run);
  const old = rows[index];
  assert.equal(old.seed, seed);
  assert.deepEqual(old.seats, seats);
  assert.equal(run.steps, old.steps);
  assert.deepEqual(run.wallSeeds, old.wallSeeds);
  assert.deepEqual(
    run.stats.map((s) => s.net),
    old.stats.map((s) => s.net),
  );
  for (const r of changes) assert.equal(r.actual.net[seat], run.pairedHands[r.hand][0]);
  writeFileSync(
    file,
    JSON.stringify({
      index,
      seed,
      seat,
      arm,
      coverage,
      details,
      changes,
      forecast: Object.fromEntries(
        Object.entries(run.stats[seat]).filter(
          ([k]) => k.startsWith('forecast') || k.startsWith('improvement'),
        ),
      ),
    }),
  );
}
