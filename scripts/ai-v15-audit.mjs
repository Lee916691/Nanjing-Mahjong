import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { summarize } from './ai-benchmark.mjs';
import { assignment, rng } from './ai-simulation.mjs';

export const baseline = 'AI_V1_4_2';
const schedules = {
  dev: [26151000, null, 8],
  calibrate: [26153000, 26154000, 24],
  formal: [26157000, 26158000, 180],
};
export function planFor(mode, arm, three) {
  assert.ok(Object.hasOwn(schedules, mode));
  assert.ok((mode === 'dev' ? /^[MBCDEFG]$/ : /^[EFG]$/).test(arm));
  const [first, second, blocks] = schedules[mode];
  const seed = three ? second : first;
  assert.ok(Number.isInteger(seed));
  const name = `AI_V1_5_${arm}`;
  return {
    mode,
    arm,
    three,
    seed,
    blocks,
    jobs: 8,
    single: three ? baseline : name,
    triple: three ? name : baseline,
  };
}

export function freeze(file, manifest) {
  if (!existsSync(file))
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), manifest, 'Frozen manifest changed');
}

export function auditRows(rows, plan, partial = false) {
  const { single, triple, seed, blocks, arm } = plan;
  assert.deepEqual(plan, planFor(plan.mode, arm, plan.three));
  assert.ok(
    partial ? rows.length <= blocks * 4 : rows.length === blocks * 4,
    'Incomplete or extra rotations',
  );
  for (const [index, row] of rows.entries()) {
    assert.equal(row.index, index);
    assert.equal(row.seed, seed + Math.floor(index / 4));
    assert.deepEqual(row.seats, assignment(single, triple, index, true));
    assert.deepEqual(
      row.versions,
      row.seats.map((name) => (name === baseline ? '1.4.2' : `1.5-dev-${arm}`)),
    );
    assert.ok(!row.error && !row.illegal, `Bad match at ${index}`);
    assert.deepEqual(row.fallbackEvents, []);
    assert.ok(Number.isInteger(row.hands) && row.hands >= 16 && row.hands <= 512);
    assert.ok(Number.isSafeInteger(row.steps) && row.steps > 0);
    // Recreate the match-level RNG stream, not the concealed tiles.
    const random = rng(row.seed);
    assert.equal(row.dealerIndex, Math.floor(random() * 4));
    assert.deepEqual(
      row.wallSeeds,
      Array.from({ length: row.hands }, () => Math.floor(random() * 4294967296)),
    );
    assert.equal(row.stats.length, 4);
    for (const s of row.stats) {
      assert.equal(s.hands, row.hands);
      assert.equal(s.fallbacks, 0);
      assert.ok(Number.isSafeInteger(s.net));
      assert.ok(Number.isSafeInteger(s.calls) && s.calls > 0);
      assert.equal(
        Object.values(s.latencyUs).reduce((a, b) => a + b, 0),
        s.calls,
      );
    }
    assert.equal(
      row.stats.reduce((n, s) => n + s.net, 0),
      0,
      'Nonzero net',
    );
  }
}

function describe(s) {
  return {
    seatHands: s.seatHands,
    net: s.netTotal,
    netPerHand: s.netPerHand,
    winRate: s.rates.wins,
    selfDrawRate: s.rates.selfDraw,
    dischargeRate: s.rates.discharges,
    meanWinIncome: s.meanWinIncome,
    patterns: s.patternCounts,
    specialIncome: s.specialIncome,
    specialLoss: s.specialLoss,
    specialCount: s.specialCount,
    p50Ms: s.p50Ms,
    p95Ms: s.p95Ms,
    p99Ms: s.p99Ms,
    maxMs: s.maxMs,
  };
}
export function compare(rows, plan) {
  auditRows(rows, plan);
  const report = summarize(rows);
  assert.equal(report.netTotal, 0);
  assert.equal(report.seeds, plan.blocks);
  const single = report.strategies[plan.single],
    triple = report.strategies[plan.triple];
  assert.equal(single.seatHands, report.hands);
  assert.equal(triple.seatHands, 3 * report.hands);
  const candidate = plan.three ? triple : single,
    old = plan.three ? single : triple;
  const diff = candidate.netPerHand - old.netPerHand;
  // All transfers sum to zero. If the single seat is old, reverse BOTH interval endpoints.
  const scale = (plan.three ? -4 : 4) / 3;
  const ci = single.ciHand.map((x) => (x === 0 ? 0 : x * scale)).sort((a, b) => a - b);
  assert.ok([diff, ...ci].every(Number.isFinite));
  assert.ok(Math.abs(diff - single.netPerHand * scale) < 1e-9);
  return {
    plan,
    matches: report.matches,
    hands: report.hands,
    diff,
    ci,
    candidate: describe(candidate),
    baseline: describe(old),
    performanceRisk: candidate.p99Ms > old.p99Ms * 1.2,
    wallSeconds: report.wallSeconds,
    handsPerSecond: report.wallHandsPerSecond,
    illegal: report.illegal,
    exceptions: report.exceptions.length,
    fallbacks: report.fallbacks,
  };
}
export function passedBoth(groups) {
  return (
    groups.length === 2 &&
    groups[0].plan.arm === groups[1].plan.arm &&
    groups.every(
      (g, i) =>
        g.plan.mode === 'formal' &&
        g.plan.three === Boolean(i) &&
        g.matches === 720 &&
        g.diff >= 1 &&
        g.ci[0] > 0 &&
        g.illegal === 0 &&
        g.exceptions === 0 &&
        g.fallbacks === 0,
    )
  );
}
