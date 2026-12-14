import test from 'node:test';
import { settlementLedger, shadowTurns } from './ai-v15-probe.mjs';
import assert from 'node:assert/strict';
import { getRoomBot } from '@nanjing-mahjong/game-core';
import { yuque142Turns } from '../packages/game-core/dist/ai/offense.js';
import { assignment, registerV15, rng, strategies } from './ai-simulation.mjs';

import { simulatorTurns } from './ai-v15-register.mjs';
import { auditRows, compare, planFor, passedBoth, freeze } from './ai-v15-audit.mjs';
import {
  mkdirSync,
  mkdtempSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('V1.5 arms are opt-in only and cannot replace a room or simulator strategy', () => {
  const before = strategies.get('AI_V1_4_2');
  const released = getRoomBot('1.5');
  assert.ok(released);
  assert.equal(strategies.has('AI_V1_5_M'), false);
  assert.throws(() => registerV15('A', yuque142Turns()));
  assert.throws(() => registerV15('M', {}));
  const name = registerV15('M', yuque142Turns());
  assert.equal(name, 'AI_V1_5_M');
  assert.equal(strategies.get(name).version, '1.5-dev-M');
  assert.equal(getRoomBot('1.5-dev-M'), undefined);
  assert.equal(getRoomBot('1.5'), released);
  assert.throws(() => registerV15('M', yuque142Turns()));
  assert.equal(strategies.get('AI_V1_4_2'), before);
});

function sample(plan) {
  return Array.from({ length: 4 * plan.blocks }, (_, index) => {
    const seed = plan.seed + Math.floor(index / 4);
    const hands = seed % 2 === 0 ? 16 : 24;
    const seats = assignment(plan.single, plan.triple, index, true);
    const random = rng(seed);
    const dealerIndex = Math.floor(random() * 4);
    return {
      index,
      seed,
      hands,
      seats,
      dealerIndex,
      steps: 4000,
      ms: 5000,
      elapsedMs: 1000 * (index + 1),
      versions: seats.map((s) => (s === 'AI_V1_4_2' ? '1.4.2' : `1.5-dev-${plan.arm}`)),
      wallSeeds: Array.from({ length: hands }, () => Math.floor(random() * 4294967296)),
      fallbackEvents: [],
      stats: seats.map((s) => ({
        hands,
        net: (s === plan.single ? 3 : -1) * (plan.three ? -1 : 1) * 20,
        fallbacks: 0,
        calls: 1,
        latencyUs: { 20: 1 },
        ms: 0.02,
        maxMs: 0.02,
        wins: 4,
        winIncome: 90,
        discharges: 3,
        selfDraw: 1,
        stages: {},
        effectiveByStage: {},
        pengDetails: {},
        patterns: {},
        specialLoss: {},
        specialIncome: {},
        specialCount: {},
        patternIncome: {},
      })),
    };
  });
}

test('fixed disjoint schedules and minority sign: aggregate points per seat-hand before differencing', () => {
  const a = planFor('formal', 'E', false),
    b = planFor('formal', 'E', true);
  assert.deepEqual([a.seed, a.blocks, b.seed, b.blocks], [26157000, 180, 26158000, 180]);
  assert.equal(planFor('dev', 'M', false).blocks, 8);
  assert.equal(planFor('calibrate', 'E', true).blocks, 24);
  assert.throws(() => planFor('formal', 'C', false));
  assert.throws(() => planFor('dev', 'G', true));
  const groups = [a, b].map((p) => compare(sample(p), p));
  for (const g of groups) {
    assert.equal(g.matches, 720);
    assert.equal(g.hands, 14400);
    assert.equal(g.diff, 4);
    assert.ok(g.ci[0] > 0 && g.ci[0] < g.diff && g.ci[1] > g.diff);
  }
  assert.deepEqual(groups[0].ci, groups[1].ci);
  assert.equal(passedBoth(groups), true);
  assert.equal(passedBoth([groups[0], groups[0]]), false);
  assert.equal(passedBoth([groups[0], { ...groups[1], ci: [0, 2] }]), false);
  assert.equal(passedBoth([groups[0], { ...groups[1], diff: 0.999 }]), false);
  assert.equal(passedBoth([groups[0], { ...groups[1], diff: 1, ci: [0.001, 2] }]), true);
});
test('a three-new tie survives a JSON checkpoint and never counts as an advantage', () => {
  const plan = planFor('formal', 'E', true);
  const rows = sample(plan);
  for (const row of rows) for (const s of row.stats) s.net = 0;
  const tie = compare(rows, plan);
  assert.deepEqual(tie, JSON.parse(JSON.stringify(tie)));
  assert.deepEqual(tie.ci, [0, 0]);
  const one = planFor('formal', 'E', false);
  assert.equal(passedBoth([compare(sample(one), one), tie]), false);
});
test('the same journal is admissible only as a contiguous, clean prefix; reject corrupted evidence', () => {
  const plan = planFor('dev', 'E', false);
  const rows = sample(plan);
  auditRows(rows.slice(0, 3), plan, true);
  assert.throws(() => compare(rows.slice(0, 3), plan));
  for (const corrupt of [
    (r) => r.index++,
    (r) => r.seed++,
    (r) => r.dealerIndex++,
    (r) => r.wallSeeds[0]++,
    (r) => r.seats.reverse(),
    (r) => (r.versions[0] = 'bad'),
    (r) => r.stats[1].net++,
    (r) => r.stats[2].hands--,
    (r) => r.stats[0].fallbacks++,
    (r) => r.fallbackEvents.push('bad'),
    (r) => (r.illegal = true),
    (r) => (r.error = 'failed'),
  ]) {
    const bad = sample(plan);
    corrupt(bad[0]);
    assert.throws(() => auditRows(bad, plan, true));
  }
});
test('a run manifest can resume only the identical rules, inputs and schedule', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'v15-frozen-')), 'manifest.json');
  const pre = { sha256: 'one', groups: [planFor('formal', 'E', true)] };
  freeze(file, pre);
  freeze(file, pre);
  assert.throws(() => freeze(file, { ...pre, sha256: 'two' }));
  assert.throws(() => freeze(file, { ...pre, groups: [] }));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), pre);
});

test('isolated tournament: no premature promotion, duplicate results or trusted verdicts', (t) => {
  const scratch = mkdtempDisposableSync(join(tmpdir(), 'v15-tournament-'));
  t.after(() => scratch.remove());
  const cwd = scratch.path,
    local = (f) => join(cwd, f),
    results = (f) => local('data/ai-benchmark/v15/' + f);
  const script = fileURLToPath(new URL('./ai-v15-eval.mjs', import.meta.url));
  const run = (mode) =>
    spawnSync(process.execPath, [script, mode, 'E'], { cwd, encoding: 'utf8', timeout: 30000 });
  mkdirSync(local('scripts'));
  mkdirSync(local('docs'));
  writeFileSync(
    local('scripts/ai-v15-probe.mjs'),
    `process.stdout.write(JSON.stringify({arm:process.argv[2],seed:26151000,hands:16,forks:0,cases:[]}))`,
  );
  writeFileSync(local('docs/implementation-status.md'), '# Fixture\n');
  writeFileSync(
    local('scripts/ai-v15-register.mjs'),
    '// Stand-in only for the generated fixture data.\n',
  );
  // Only the producer is stubbed. Run the real orchestration, audit, and reporting code.
  writeFileSync(
    local('scripts/ai-benchmark.mjs'),
    `
 import {readFileSync,writeFileSync} from 'node:fs';
 const arg=k=>process.argv[process.argv.indexOf('--'+k)+1];
 const seed=Number(arg('seed')),out=arg('out');
 const rows=JSON.parse(readFileSync(seed+'-'+process.env.YUQUE_V15_ARM+'.json'));
 const config={schema:1,seed,start:0,candidate:arg('candidate'),baseline:arg('baseline'),rotate:true,stepLimit:3000,debug:false,evaluation:true,minimum:0,jobs:Number(arg('jobs'))};
 writeFileSync(out+'.config.json',JSON.stringify(config));
 writeFileSync(out+'.jsonl',rows.map(x=>JSON.stringify(x)).join('\\n')+'\\n');
 writeFileSync(out,JSON.stringify({config,matches:rows.length,hands:rows.reduce((s,r)=>s+r.hands,0),fallbacks:0,illegal:0,exceptions:[]}));`,
  );
  for (const plan of [
    ...[...'MBCDE'].map((arm) => planFor('dev', arm, false)),
    ...['calibrate', 'formal'].flatMap((mode) =>
      [false, true].map((three) => planFor(mode, 'E', three)),
    ),
  ]) {
    const rows = sample(plan);
    if (plan.mode === 'formal' && plan.three)
      for (const row of rows) for (const s of row.stats) s.net = -s.net;
    writeFileSync(local(`${plan.seed}-${plan.arm}.json`), JSON.stringify(rows));
  }
  assert.equal(run('formal').status, 1);
  assert.equal(existsSync(results('report.json')), false);
  for (const phase of ['dev', 'calibrate', 'formal', 'formal']) {
    const r = run(phase);
    assert.equal(r.status, 0, r.stderr);
  }
  const report = JSON.parse(readFileSync(results('report.json'), 'utf8'));
  assert.equal(JSON.parse(readFileSync(results('dev-E.json'), 'utf8')).replays.length, 5);
  assert.equal(report.passed, false);
  assert.equal(report.groups[0].diff, 4);
  assert.equal(report.groups[1].diff, -4);
  assert.equal(
    readFileSync(local('docs/implementation-status.md'), 'utf8').split('<!-- yuque-v15:').length,
    2,
  );
  writeFileSync(results('formal-E.json'), JSON.stringify({ ...report, passed: true }));
  assert.equal(run('formal').status, 1);
  assert.equal(JSON.parse(readFileSync(results('report.json'), 'utf8')).passed, false);
});

test('shadow replay never consumes real RNG or changes a submitted action; skip copies and plans', () => {
  const a = { id: 'wan-1-1', category: 'number', suit: 'wan', rank: 1 };
  const b = { ...a, id: 'wan-1-2' };
  const c = { ...a, id: 'wan-2-1', rank: 2 };
  const game = { currentPlayerIndex: 0, players: [{ hand: [a, b, c] }] };
  const pick = (t) => ({ action: { type: 'DISCARD_TILE', tileId: t.id } });
  let calls = 0,
    choice = b;
  const random = () => ++calls;
  const result = pick(a);
  const base = {
    discard: (_, rng) => {
      assert.notEqual(rng, random);
      return pick(choice);
    },
    reaction: () => ({ action: { responseType: 'pass' } }),
  };
  const actual = {
    discard: (_, rng) => {
      rng();
      return result;
    },
    reaction: () => ({ action: { responseType: 'peng' }, plan: { tileId: 'wan-2-1' } }),
  };
  const { turns, counts } = shadowTurns(actual, base);
  assert.equal(turns.discard(game, random).attack, undefined);
  choice = c;
  assert.equal(turns.discard(game, random, false, { tileId: a.id }).attack, undefined);
  const changed = turns.discard(game, random);
  assert.equal(changed.attack.baseline, c.id);
  assert.equal(changed.action, result.action);
  assert.equal(result.attack, undefined);
  assert.equal(turns.reaction(game, 0, random).action.responseType, 'peng');
  assert.equal(calls, 3);
  assert.equal(counts.changedDiscards, 1);
  assert.equal(counts.plans, 1);
  assert.equal(counts.changedReactions, 1);
});

test('fork settlements distinguish the source, payer, and winner; check the prefix exactly once', () => {
  const { auditStep, read } = settlementLedger(0);
  const transfer = (fromPlayerIndex, toPlayerIndex, amount) => ({
    fromPlayerIndex,
    toPlayerIndex,
    amount,
  });
  const hu = (source, winnerPlayerIndex, ...transfers) => ({
    type: 'hu-resolved',
    source,
    winnerPlayerIndex,
    transfers,
  });
  const push = (hand, events, result) => auditStep(hand, {}, [], events, result);
  push(0, [{ type: 'bu-gang-created', transfers: [transfer(1, 0, 10)] }]);
  assert.equal(read(0, 10).otherNet, 10);
  push(0, [hu('discard', 1, transfer(0, 1, 30)), hu('discard', 2, transfer(0, 2, 40))], {
    triggerPlayerIndex: 0,
  });
  assert.equal(read(0, -60).discharges, 1);
  assert.equal(read(0, -60).huPaid, 70);
  assert.throws(() => read(0, -70));
  const alt = settlementLedger(0);
  alt.auditStep(
    0,
    {},
    [],
    [hu('self-draw', 0, transfer(1, 0, 30), transfer(2, 0, 30), transfer(3, 0, 30))],
  );
  const win = alt.read(0, 100, 10);
  assert.deepEqual([win.wins, win.selfDraw, win.huIncome, win.otherNet], [1, 1, 90, 10]);
  assert.throws(() => alt.read(0, 100, 20));
  push(1, [hu('rob-bu-gang', 1, transfer(0, 1, 90))], { payerPlayerIndex: 0 });
  assert.equal(read(1, -90).discharges, 0);
  push(2, [{ ...hu('discard', 1, transfer(2, 1, 90)), packageKind: 'three-pure' }], {
    triggerPlayerIndex: 0,
    payerPlayerIndex: 2,
  });
  const other = read(2, 0);
  assert.equal(other.discharges, 1);
  assert.equal(other.huPaid, 0);
  assert.deepEqual(other.packages, [
    { kind: 'three-pure', winner: 1, trigger: 0, payers: [2], amount: 90 },
  ]);
  push(3, [
    {
      type: 'package-resolved',
      result: { kind: 'three-mouth', winnerPlayerIndex: 0 },
      transfers: [transfer(2, 0, 55)],
    },
  ]);
  const direct = read(3, 55);
  assert.equal(direct.packages[0].trigger, null);
  assert.equal(direct.wins, 1);
  assert.equal(direct.huIncome, 55);
  assert.equal(direct.otherNet, 0);
});

test('keep D row diagnostics separate from legacy peng quotes without changing play', () => {
  const action = { type: 'SUBMIT_REACTION', responseType: 'peng' },
    plan = { playerIndex: 0, tileId: 'wan-2-1' };
  let calls = 0;
  const rng = () => ++calls;
  const legacy = { pengValue: 70, pass: { value: 40 } };
  const details = { strategy: 'D', chosen: 'peng', rows: [{ kind: 'pass', value: 32 }] };
  const discard = () => ({});
  const raw = {
    discard,
    reaction(analysis, seat, random, debug) {
      assert.equal(seat, 0);
      assert.equal(debug, true);
      assert.equal(random, rng);
      random();
      if (analysis === 'illegal') throw Error('Invalid D peng plan');
      return { action, plan, analysis };
    },
  };
  const turns = simulatorTurns(raw);
  const d = turns.reaction(details, 0, rng, true);
  assert.equal(d.action, action);
  assert.equal(d.plan, plan);
  assert.equal(d.analysis, undefined);
  assert.equal(d.v15Analysis, details);
  assert.equal(turns.discard, discard);
  assert.equal(turns.reaction(legacy, 0, rng, true).analysis, legacy);
  assert.equal(turns.reaction(undefined, 0, rng, true).analysis, undefined);
  assert.throws(() => turns.reaction('illegal', 0, rng, true), /Invalid D peng plan/);
  assert.equal(calls, 4);
});
