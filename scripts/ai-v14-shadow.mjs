// Phase 1: the probe cannot submit an action. All four labels observe one baseline trajectory.
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
} from 'node:fs';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { createAiObservation } from '@nanjing-mahjong/game-core';
import { assessAttack } from '../packages/game-core/dist/ai/attack.js';
import { attackExclusions } from '../packages/game-core/dist/ai/attack-turns.js';
import { simulate } from './ai-simulation.mjs';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { out: { type: 'string' }, details: { type: 'boolean' } },
});
if (positionals.length > 1) throw Error('Expected at most one seed');
const root = values.out ?? 'data/ai-benchmark/v1.4-shadow';
mkdirSync(root, { recursive: true });
const seeds = Array.from({ length: 8 }, (_, i) => 14070000 + i);
const requested = positionals[0];
if (requested && !seeds.includes(Number(requested)))
  throw Error('Expected a registered stage-one seed');
const files = [
  'scripts/ai-simulation.mjs',
  'scripts/ai-v14-shadow.mjs',
  ...readdirSync('packages/game-core/dist', { recursive: true })
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => 'packages/game-core/dist/' + f),
];
const sha = (v) => createHash('sha256').update(v).digest('hex');
const fingerprint = Object.fromEntries(files.map((f) => [f, sha(readFileSync(f))]));
const inc = (map, key, n = 1) => {
  map[key] = (map[key] ?? 0) + n;
};
for (const seed of requested ? [Number(requested)] : seeds) {
  const file = `${root}/${seed}`;
  const counts = {},
    first = {},
    hits = {},
    windows = {},
    times = {},
    ledger = [],
    actionHash = createHash('sha256');
  const detailed = values.details ?? false;
  if (
    existsSync(file + '.json') ||
    existsSync(file + '.branches.jsonl') ||
    existsSync(file + '.failure.json')
  )
    throw Error('Use --out with a fresh output directory');
  if (detailed) writeFileSync(file + '.branches.jsonl', '');
  let step = 0;
  const sample = (key, fn) => {
    const start = performance.now();
    const result = fn();
    (times[key] ??= []).push(performance.now() - start);
    return result;
  };
  function probe(game, baseline, plan, hand, turn) {
    inc(counts, 'discards');
    const seat = game.currentPlayerIndex,
      source = game.selfDrawProvenance?.source ?? 'no-draw';
    const ordinary = source === 'wall-head' || source === 'initial-dealer';
    if (ordinary) inc(counts, 'ordinary');
    const exclude = attackExclusions(game, !!plan);
    for (const reason of exclude) inc(hits, reason);
    if (exclude.length) {
      inc(first, exclude[0]);
      return;
    }
    const o = createAiObservation(game);
    const run = sample('screen', () => assessAttack(o, baseline));
    const cached = new Set(),
      improved = new Set();
    const common = [];
    for (const window of [0, 2, 4]) {
      const stats = (windows[window] ??= {});
      const eq = sample('incremental-eq-' + window, () => run(window, { details: detailed }));
      inc(stats, eq.reason ?? 'complete');
      if (eq.reason && !eq.reason.includes('budget')) continue;
      inc(stats, 'opportunities');
      for (const cap of [3, 4, 6]) if (eq.faces <= cap && eq.eq <= 96) inc(stats, 'fits-' + cap);
      if (eq.reason) continue;
      common.push([window, eq.chosen]);
      const elapsed = times['incremental-eq-' + window].at(-1);
      for (const cap of [3, 4, 6])
        if (eq.faces <= cap) (times[`triggered-eq-${window}-fits-${cap}`] ??= []).push(elapsed);
      for (const c of eq.candidates) {
        inc(stats, 'eqQueries');
        if (cached.has(c.rank)) inc(stats, 'eqHits');
        cached.add(c.rank);
      }
      inc(stats, 'faces', eq.faces);
      inc(stats, 'branches', eq.eq);
      if (baseline !== eq.chosen) {
        if (baseline.slice(0, -2) === eq.chosen.slice(0, -2))
          throw Error('Unexpected same-face entity change');
        inc(stats, 'change');
      }
      const alt = sample('incremental-improvement-' + window, () =>
        run(window, { lambda: 0.5, details: detailed }),
      );
      inc(stats, 'M-' + (alt.reason ?? 'complete'));
      if (!alt.reason && eq.n > 8) {
        for (const c of alt.candidates) {
          inc(stats, 'mQueries');
          if (improved.has(c.rank)) inc(stats, 'mHits');
          improved.add(c.rank);
        }
        inc(stats, 'M-branches', eq.m);
        if (alt.candidates.some((c) => c.M > 0)) inc(stats, 'M-positive');
      }
      if (alt.chosen !== eq.chosen && !alt.reason) inc(stats, 'M-change');
      if (detailed)
        appendFileSync(
          file + '.branches.jsonl',
          JSON.stringify({ seed, hand, turn, seat, window, baseline, eq, alt }) + '\n',
        );
    }
    if (common.length === 3)
      for (const [w, chosen] of common) {
        inc(windows[w], 'common');
        if (chosen !== baseline) inc(windows[w], 'commonChange');
      }
  }
  const simulateRun = (shadow) => {
    const result = simulate({
      seed,
      seats: Array(4).fill('AI_V1_3_1'),
      evaluation: true,
      attackProbe: shadow ? probe : undefined,
      auditStep(...fields) {
        const row = JSON.stringify(fields);
        if (!shadow) {
          ledger.push(row);
          actionHash.update(row + '\n');
        } else if (row !== ledger[step++]) throw Error('Trace mismatch at step ' + step);
      },
    });
    if (result.error || result.fallbackEvents.length) {
      writeFileSync(file + '.failure.json', JSON.stringify(result));
      throw Error(result.error ?? 'AI fallback');
    }
    return result;
  };
  const base = simulateRun(false),
    observed = simulateRun(true);
  try {
    for (const [a, b] of [
      [step, ledger.length],
      [base.wallSeeds, observed.wallSeeds],
      [base.hands, observed.hands],
      [base.stats.map((s) => s.net), observed.stats.map((s) => s.net)],
    ])
      assert.deepEqual(a, b);
  } catch (error) {
    writeFileSync(
      file + '.failure.json',
      JSON.stringify({ seed, step, base, observed, error: String(error) }),
    );
    throw error;
  }
  counts.actions = base.stats.reduce((s, p) => s + p.calls, 0);
  const timing = Object.fromEntries(
    Object.entries(times).map(([key, v]) => {
      v.sort((a, b) => a - b);
      const q = (p) => v[Math.ceil(v.length * p) - 1];
      return [
        key,
        {
          calls: v.length,
          totalMs: v.reduce((s, x) => s + x, 0),
          p50: q(0.5),
          p95: q(0.95),
          p99: q(0.99),
          max: q(1),
        },
      ];
    }),
  );
  const report = {
    seed,
    hands: base.hands,
    steps: step,
    digest: actionHash.digest('hex'),
    fingerprint,
    wallSeeds: base.wallSeeds,
    net: base.stats.map((p) => p.net),
    baselineMs: base.ms,
    shadowMs: observed.ms,
    counts,
    first,
    hits,
    windows,
    timing,
  };
  writeFileSync(file + '.json', JSON.stringify(report, null, 2) + '\n');
  console.log(seed, base.hands, counts.ordinary, windows[2]);
}
