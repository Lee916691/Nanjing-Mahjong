import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createAiObservation } from '@nanjing-mahjong/game-core';
import { diagnoseDiscard } from '../packages/game-core/dist/ai/diagnostic-a.js';
import { attackExclusions } from '../packages/game-core/dist/ai/attack-turns.js';
import { quoteCases, replayTwoTurns } from './ai-diagnostic-a-cases.mjs';
import { simulate } from './ai-simulation.mjs';

const seed = 26121300;
const seats = Array(4).fill('AI_V1_4_2');

export function diagnose(game, chosen, plan, attack) {
  const o = createAiObservation(game);
  const exclusions = attackExclusions(game, !!plan);
  if (o.melds.length >= 3) exclusions.push('three-melds');
  if (game.gangPackage.status === 'active') exclusions.push('gang-package');
  assert.equal(!!attack, exclusions.length === 0, 'offense entry mismatch');
  return diagnoseDiscard(o, chosen, exclusions);
}

// Only the audit harness sees hidden tiles. Swap ordinary copies across hands and
// the wall; preserve public hand sizes, flowers and all actual discard choices.
function permuteHidden(game) {
  const others = game.players.filter((_, i) => i !== game.currentPlayerIndex);
  const pool = [
    ...others.flatMap((p) => p.hand),
    ...game.wall.filter((t) => t.category !== 'flower'),
  ];
  let cursor = pool.length;
  const take = () => pool[--cursor];
  const players = game.players.map((p, i) =>
    i === game.currentPlayerIndex ? p : { ...p, hand: p.hand.map(take) },
  );
  const wall = game.wall.map((t) => (t.category === 'flower' ? t : take()));
  assert.equal(cursor, 0);
  return { ...game, players, wall };
}

export function compareTrace(expected) {
  let cursor = 0;
  return {
    check(...fields) {
      if (JSON.stringify(fields) !== expected[cursor])
        throw Error(`Trace mismatch at step ${cursor + 1}`);
      cursor++;
    },
    finish() {
      assert.equal(cursor, expected.length, 'Trace length mismatch');
    },
  };
}

function timing(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const q = (p) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { count: samples.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}

function runPair(location, lines) {
  const samples = [],
    trace = [],
    reasons = {},
    plans = { generated: 0, applied: 0 };
  const digest = createHash('sha256');
  function run(enabled) {
    location.phase = enabled ? 'diagnostic' : 'baseline';
    const replay = compareTrace(trace);
    const capture = (...fields) => {
      if (enabled) return replay.check(...fields);
      const line = JSON.stringify(fields);
      trace.push(line);
      digest.update(line + '\n');
    };
    const result = simulate({
      seed,
      seats,
      evaluation: true,
      auditPlan(kind, hand, step, plan) {
        if (enabled) plans[kind]++;
        capture('plan', kind, hand, step, plan);
      },
      auditStep(...fields) {
        capture('action', ...fields);
      },
      attackProbe: enabled
        ? (game, chosen, plan, hand, step, attack) => {
            Object.assign(location, { hand, step });
            const begin = performance.now();
            const report = diagnose(game, chosen, plan, attack);
            samples.push(Math.ceil(1000 * (performance.now() - begin)));
            assert.deepEqual(
              diagnose(permuteHidden(game), chosen, plan, attack),
              report,
              'hidden permutation affected diagnostics',
            );
            for (const reason of report.exclusions) reasons[reason] = (reasons[reason] ?? 0) + 1;
            lines.push(
              JSON.stringify(
                { hand, step, seat: game.currentPlayerIndex, plan, ...report },
                (key, value) => {
                  if (typeof value === 'number' && !Number.isFinite(value))
                    throw Error('Non-finite diagnostic: ' + key);
                  return value;
                },
              ),
            );
          }
        : undefined,
    });
    if (result.error) throw Error(result.error.split('\n')[0]);
    assert.equal(result.fallbackEvents.length, 0);
    assert.deepEqual(result.versions, Array(4).fill('1.4.2'));
    assert.equal(
      result.stats.reduce((n, p) => n + p.net, 0),
      0,
    );
    if (enabled) replay.finish();
    return {
      dealerIndex: result.dealerIndex,
      wallSeeds: result.wallSeeds,
      hands: result.hands,
      steps: result.steps,
      net: result.stats.map((p) => p.net),
    };
  }
  const baseline = run(false),
    observed = run(true);
  assert.deepEqual(observed, baseline);
  assert.ok(lines.length && plans.generated && plans.applied, 'insufficient trial coverage');
  return {
    ...observed,
    plans,
    exclusions: reasons,
    traceSha256: digest.digest('hex'),
    diagnosticMicroseconds: timing(samples),
    hiddenChecks: lines.length,
  };
}

export function collect(location) {
  location.phase = 'synthetic';
  const synthetic = replayTwoTurns(diagnose),
    quotes = quoteCases(),
    lines = [];
  const match = runPair(location, lines);
  return { seed, synthetic, quotes, match, decisions: lines.join('\n') + '\n' };
}
