import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { assignment, simulate, strategies } from './ai-simulation.mjs';
import { allSeatAssignments, summarize, attackBatchSize } from './ai-benchmark.mjs';
import { yuque151Turns } from '../packages/game-core/dist/ai/yuque-151.js';
import {
  practiceStrategy,
  getRoomBot,
  defaultRoomBotVersion,
  roomBotOptions,
} from '@nanjing-mahjong/game-core';

test('the production strategy and headless seats use the same policy; seat cycle is balanced', () => {
  assert.equal(strategies.get('AI_V1_0_1'), practiceStrategy);
  assert.equal(strategies.get('AI_V1_1').version, '1.1');
  assert.equal(getRoomBot('1.1'), undefined);
  assert.equal(strategies.get('AI_V1_1').choose, practiceStrategy.choose);
  for (let i = 0; i < 8; i++)
    assert.equal(assignment('candidate', 'old', i, true).indexOf('candidate'), i % 4);
});
test('Tingfeng is offline only and replays a complete match with or without diagnostics', () => {
  const name = 'TINGFENG_V1_0';
  assert.equal(strategies.get(name).version, 'tingfeng-1.0');
  assert.equal(getRoomBot('tingfeng-1.0'), undefined);
  const options = { seed: 12120001, seats: assignment(name, 'AI_V1_0_1', 0, true) };
  const run = (debug) => {
    const actions = [];
    const result = simulate({
      ...options,
      debug,
      auditStep: (_hand, action) => actions.push(action),
    });
    assert.equal(result.error, undefined);
    assert.ok(result.hands >= 16);
    assert.ok(actions.length > 0);
    for (const action of actions.filter((a) => a.playerIndex === 0)) {
      if (action.type === 'SUBMIT_REACTION') assert.notEqual(action.responseType, 'peng');
      if (action.type === 'SUBMIT_DI_HU_DECISION') assert.equal(action.decision, 'pass');
    }
    assert.equal(
      result.stats.reduce((sum, s) => sum + s.net, 0),
      0,
    );
    assert.equal(summarize([result]).fallbacks, 0);
    return { actions, net: result.stats.map((s) => s.net) };
  };
  assert.deepEqual(run(true), run(false));
});
test('Tingfeng V1.1 is isolated and its simulator uses the multi-step policy', () => {
  const name = 'TINGFENG_V1_1';
  assert.equal(strategies.get(name).version, 'tingfeng-1.1');
  assert.equal(getRoomBot('tingfeng-1.1'), undefined);
  let checked = 0;
  const result = simulate({
    seed: 12121001,
    seats: assignment(name, 'TINGFENG_V1_0', 0, true),
    debug: true,
    onTrace({ seat, action, analysis }) {
      if (seat !== 0 || action.type !== 'DISCARD_TILE') return;
      assert.equal(analysis.strategy, name);
      assert.equal(analysis.candidates[0].tileId, action.tileId);
      if (analysis.candidates[0].lookahead) checked++;
    },
  });
  assert.equal(result.error, undefined);
  assert.ok(checked > 0);
  assert.equal(result.stats[0].peng, 0);
  assert.equal(summarize([result]).fallbacks, 0);
  assert.equal(
    result.stats.reduce((total, s) => total + s.net, 0),
    0,
  );
});
for (const version of ['1.2', '1.2.1', '1.3']) {
  test(`Tingfeng V${version} searches offline and replays identical physical tiles`, () => {
    const name = 'TINGFENG_V' + version.replaceAll('.', '_');
    assert.equal(strategies.get(name).version, 'tingfeng-' + version);
    assert.equal(getRoomBot('tingfeng-' + version), undefined);
    let scored = 0,
      estimated = 0;
    const run = (debug) => {
      const actions = [];
      const result = simulate({
        seed: 12122900,
        seats: assignment(name, 'TINGFENG_V1_0', 0, true),
        debug,
        auditStep: (_hand, action) => actions.push(action),
        onTrace({ seat, action, analysis }) {
          if (seat !== 0 || action.type !== 'DISCARD_TILE') return;
          assert.equal(analysis.strategy, name);
          assert.equal(analysis.chosen, analysis.candidates[0].tileId);
          assert.equal(action.tileId, analysis.chosen);
          if (version !== '1.2') {
            const rows = analysis.candidates;
            assert.equal(rows[0].shanten, Math.min(...rows.map((r) => r.shanten)));
            assert.ok(rows.every((r) => !r.retreat));
            if (version === '1.3' && rows.some((r) => r.expectation)) {
              assert.equal(rows[0].shanten, 1);
              assert.equal(
                rows[0].expectation.total,
                Math.min(...rows.map((r) => r.expectation?.total ?? Infinity)),
              );
              estimated++;
            }
          }
          if (analysis.candidates[0].searchScore > 0) scored++;
        },
      });
      assert.equal(result.error, undefined);
      assert.equal(result.stats[0].peng, 0);
      assert.equal(summarize([result]).fallbacks, 0);
      assert.equal(
        result.stats.reduce((sum, s) => sum + s.net, 0),
        0,
      );
      return actions;
    };
    assert.deepEqual(run(true), run(false));
    assert.ok(scored > 0);
    if (version === '1.3') assert.ok(estimated > 0);
  });
}
test('V1.4 A/B/C are distinct offline arms, never restored as room bots', () => {
  for (const arm of ['A', 'B', 'C']) {
    const p = strategies.get('AI_V1_4_' + arm);
    assert.equal(p.version, '1.4-dev-' + arm);
    assert.equal(getRoomBot(p.version), undefined);
  }
  assert.equal(getRoomBot('1.4'), undefined);
});
test('complete seeded matches reproduce hand counts, decisions and score metrics', () => {
  const options = { seed: 777, seats: assignment('AI_V1_0_1', 'LegacyAI', 2, true) };
  const events = [];
  const run = () =>
    simulate({ ...options, debug: true, onTrace: (e) => events.push([e.step, e.action]) });
  const a = run(),
    cut = events.length,
    b = run();
  assert.equal(a.error, undefined);
  assert.equal(b.error, undefined);
  assert.deepEqual(events.slice(0, cut), events.slice(cut));
  assert(a.hands >= 16);
  assert.equal(a.hands, b.hands);
  assert.equal(a.steps, b.steps);
  assert.equal(
    a.stats.reduce((sum, s) => sum + s.net, 0),
    0,
  );
  for (let i = 0; i < 4; i++) {
    assert.equal(a.stats[i].hands, a.hands);
    assert.equal(a.stats[i].net, b.stats[i].net);
  }
  const summary = summarize([a, b]);
  const focal = summary.strategies.AI_V1_0_1;
  assert.equal(focal.netPerHand, a.stats[2].net / a.hands);
  assert.equal(focal.ciHand, null);
  assert.equal(focal.netPerMatch, a.stats[2].net);
  assert.equal(summary.fallbacks, 0);
  assert.equal(summary.exceptions.length, 0);
});
test('an action limit writes a replay snapshot and excludes the failed match from scoring', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'mahjong-ai-')), 'summary.json');
  const result = spawnSync(
    process.execPath,
    ['scripts/ai-benchmark.mjs', '--matches', '1', '--step-limit', '1', '--out', out],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(readFileSync(out)),
    fault = JSON.parse(readFileSync(out + '.error-0.json'));
  assert.equal(report.hands, 0);
  assert.equal(report.exceptions.length, 1);
  assert.equal(fault.seed, 12345);
  assert(fault.state.currentHand);
  assert(fault.history.length);
  assert.match(fault.error, /action limit/);
});

test('resume preserves completed seat assignments after a partial journal write', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'mahjong-ai-batch-')), 'summary.json');
  const run = (args) =>
    spawnSync(
      process.execPath,
      [
        'scripts/ai-benchmark.mjs',
        '--out',
        out,
        '--seed',
        '99',
        '--candidate',
        'LegacyAI',
        '--rotate-seats',
        ...args,
      ],
      { encoding: 'utf8' },
    );
  const first = run(['--matches', '1']);
  assert.equal(first.status, 0, first.stderr);
  const journal = readFileSync(out + '.jsonl', 'utf8');
  appendFileSync(out + '.jsonl', '{"seed":');
  const next = run(['--resume', '--matches', '2']);
  assert.equal(next.status, 0, next.stderr);
  const saved = readFileSync(out + '.jsonl', 'utf8');
  assert(saved.startsWith(journal));
  assert.deepEqual(
    saved
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s).index),
    [0, 1],
  );
  assert.equal(JSON.parse(readFileSync(out)).matches, 2);
});

test('evaluation instrumentation preserves a seeded match and reconciles accepted pengs', () => {
  const options = { seed: 776, seats: assignment('AI_V1_1', 'AI_V1_0_1', 0, true) };
  const original = simulate(options);
  const observed = simulate({ ...options, evaluation: true });
  assert.equal(original.error, undefined);
  assert.equal(observed.error, undefined);
  assert.equal(observed.steps, original.steps);
  assert.equal(observed.hands, original.hands);
  assert.deepEqual(
    original.stats.map((s) => s.net),
    observed.stats.map((s) => s.net),
  );
  assert.deepEqual(
    original.stats.map((s) => s.netSquares),
    observed.stats.map((s) => s.netSquares),
  );
  const details = observed.stats[0].pengDetails;
  assert(details['total:accepted'] > 0);
  assert.equal(
    details['total:requested'],
    details['total:accepted'] + (details['total:overridden'] ?? 0),
  );
  assert.equal(
    details['plan:matched'],
    details['total:accepted'] - (details['mechanism:three-pure-settled'] ?? 0),
  );
  assert.equal(observed.wallSeeds.length, observed.hands);
});

test('evaluation hands target honors the minimum complete seed count in parallel', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'mahjong-ai-eval-')), 'summary.json');
  const result = spawnSync(
    process.execPath,
    [
      'scripts/ai-benchmark.mjs',
      '--hands',
      '1',
      '--min-seeds',
      '2',
      '--evaluation',
      '--jobs',
      '4',
      '--rotate-seats',
      '--seed',
      '800',
      '--candidate',
      'LegacyAI',
      '--baseline',
      'AI_V1_0_1',
      '--out',
      out,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(readFileSync(out));
  assert.equal(summary.matches, 8);
  assert.equal(summary.seeds, 2);
  assert.deepEqual(summary.seedRange, [800, 801]);
  assert.equal(summary.netTotal, 0);
  const rows = readFileSync(out + '.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse);
  for (const window of [rows.slice(0, 4), rows.slice(4)]) {
    assert.deepEqual(
      window.map((r) => r.seats.indexOf('LegacyAI')),
      [0, 1, 2, 3],
    );
    assert(
      window.every(
        (r) => r.dealerIndex === window[0].dealerIndex && r.wallSeeds[0] === window[0].wallSeeds[0],
      ),
    );
  }
});

test('an internal V1.2 seat submits the concrete action it selected through a seeded match', () => {
  assert.equal(strategies.get('AI_V1_2').version, '1.2');
  assert.equal(strategies.get('AI_V1_2').peng, strategies.get('AI_V1_1').peng);
  assert.equal(getRoomBot('1.2'), undefined);
  const trace = [];
  const result = simulate({
    seed: 12345,
    seats: ['AI_V1_2', 'AI_V1_1', 'AI_V1_0_1', 'AI_V1_0_1'],
    debug: true,
    onTrace: (e) => trace.push(e),
  });
  assert.equal(result.error, undefined);
  assert(result.hands >= 16);
  assert.equal(result.fallbackEvents.length, 0);
  assert.equal(
    result.stats.reduce((sum, s) => sum + s.net, 0),
    0,
  );
  const choices = trace.filter(
    (e) => e.seat === 0 && e.analysis?.strategy === 'AI_V1_2' && e.analysis.kong,
  );
  assert(choices.some((e) => e.action.type === 'DECLARE_AN_GANG'));
  for (const { analysis, action } of choices) {
    if (action.type === 'SUBMIT_REACTION') assert.equal(analysis.chosen, action.responseType);
    else assert.deepEqual(analysis.chosen, action);
  }
  assert.equal(
    choices.filter((e) => e.action.type === 'DECLARE_AN_GANG').length,
    result.stats[0].anGang,
  );
});

test('mixed evaluation enumerates 12 unique seat configurations and all relative offsets', () => {
  const configs = allSeatAssignments(['AI_V1_2', 'AI_V1_1', 'AI_V1_0_1', 'AI_V1_0_1']);
  assert.equal(new Set(configs.map((r) => r.join(','))).size, 12);
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(
      configs
        .filter((r) => r.indexOf('AI_V1_2') === i)
        .map((r) => (r.indexOf('AI_V1_1') - i + 4) % 4)
        .sort(),
      [1, 2, 3],
    );
  }
});

test('kong and paired observers do not change play and reconcile the same-hand ledger', () => {
  const seats = ['AI_V1_2', 'AI_V1_1', 'AI_V1_0_1', 'AI_V1_0_1'];
  const input = { seed: 3141592600, seats, evaluation: true };
  const observed = simulate({ ...input, kongMetrics: true, paired: seats.slice(0, 2) });
  const plain = simulate(input);
  assert.equal(observed.error, undefined);
  assert.equal(plain.error, undefined);
  assert.equal(observed.steps, plain.steps);
  assert.equal(observed.hands, plain.hands);
  assert.deepEqual(
    observed.stats.map((s) => s.netSquares),
    plain.stats.map((s) => s.netSquares),
  );
  assert.deepEqual(
    observed.stats.map((s) => s.net),
    plain.stats.map((s) => s.net),
  );
  assert.equal(observed.pairedHands.length, observed.hands);
  const pair = summarize([observed]).paired.all;
  assert.equal(pair.delta, (plain.stats[0].net - plain.stats[1].net) / plain.hands);
  assert.equal(pair.ci, null);
  const keys = ['ming', 'an', 'bu'];
  for (const s of observed.stats)
    for (const [i, key] of keys.entries())
      assert.equal(s.kongDetails[`${key}/applied`] ?? 0, [s.mingGang, s.anGang, s.buGang][i]);
});

for (const [seed, seats] of [
  [13131, ['AI_V1_3_1', 'AI_V1_3', 'AI_V1_2', 'AI_V1_3_1']],
  [13031, ['AI_V1_3', 'AI_V1_2', 'AI_V1_0_1', 'AI_V1_0_1']],
  [13032, ['AI_V1_0_1', 'AI_V1_3', 'AI_V1_0_1', 'AI_V1_3']],
]) {
  const policy = seats.includes('AI_V1_3_1') ? 'AI_V1_3_1' : 'AI_V1_3';
  test(`${policy} internal mixed seats complete seed ${seed} with exact discard entities`, (t) => {
    const version = policy.slice(4).replaceAll('_', '.');
    assert.equal(strategies.get(policy).version, version);
    assert.equal(getRoomBot(version)?.name, version === '1.3.1' ? '雨雀V1.3.1' : undefined);
    let defended = 0,
      changed = 0,
      plans = 0;
    const result = simulate({
      seed,
      seats,
      evaluation: true,
      debug: true,
      onTrace: ({ seat, analysis, action }) => {
        if (seats[seat] !== policy || action.type !== 'DISCARD_TILE') return;
        assert.equal(action.tileId, analysis.chosen);
        if (analysis.risk) {
          defended++;
          if (analysis.baseline !== action.tileId) changed++;
        }
        if (analysis.matchesPlan) plans++;
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.fallbackEvents.length, 0);
    assert(result.hands >= 16);
    assert.equal(
      result.stats.reduce((n, s) => n + s.net, 0),
      0,
    );
    assert(defended > 0);
    assert(plans > 0);
    t.diagnostic(JSON.stringify({ seed, hands: result.hands, defended, changed, plans }));
  });
}

test('four generations cover every seat and defense logging preserves each settled hand', () => {
  const seats = ['AI_V1_3', 'AI_V1_2', 'AI_V1_1', 'AI_V1_0_1'];
  const layouts = allSeatAssignments(seats);
  assert.equal(new Set(layouts.map(String)).size, 24);
  for (const v of seats)
    for (let i = 0; i < 4; i++) assert.equal(layouts.filter((s) => s[i] === v).length, 6);
  const input = { seed: 13031, seats, evaluation: true, paired: seats };
  const a = simulate(input),
    b = simulate({ ...input, defenseMetrics: true });
  assert.equal(b.error, undefined);
  assert.equal(b.steps, a.steps);
  assert.deepEqual(b.pairedHands, a.pairedHands);
  assert.deepEqual(b.wallSeeds, a.wallSeeds);
  assert(b.changes.length);
  for (const c of b.changes) assert.deepEqual(c.net, b.pairedHands[c.hand]);
});

test('held-out waves cannot run a block beyond the first crossing', () => {
  for (const [remaining, jobs, count] of [
    [1, 16, 4],
    [2048, 16, 4],
    [2049, 16, 8],
    [15000, 8, 8],
    [0, 8, 0],
  ])
    assert.equal(attackBatchSize(remaining, jobs), count);
  for (const completed of [1, 2, 3]) assert.equal(attackBatchSize(-5, 8, completed), 4 - completed);
});

test('offense-only experiment arms are offline and released room strategies remain registered', () => {
  for (const name of [
    'AI_OFFENSE_A',
    'AI_OFFENSE_B',
    'AI_OFFENSE_C',
    'AI_OFFENSE_D',
    'AI_OFFENSE_D1',
    'AI_V1_4_2_T',
    'AI_V1_4_2_S',
    'AI_V1_4_2_TS',
    'AI_V1_4_3_ROUTES',
  ]) {
    assert.equal(getRoomBot(strategies.get(name).version), undefined);
  }
  assert.ok(getRoomBot('1.0.1'));
  assert.ok(getRoomBot('1.3.1'));
  assert.ok(getRoomBot('1.4.2'));
  assert.equal(strategies.get('AI_V1_5').version, '1.5');
  assert.ok(getRoomBot('1.5'));
});

test('released 1.4.2 replays frozen S actions and settlement', () => {
  assert.equal(strategies.get('AI_V1_4_2').version, '1.4.2');
  const run = (name) => {
    const hash = createHash('sha256');
    const r = simulate({
      seed: 14261005,
      seats: ['AI_V1_3_1', name, 'AI_V1_3_1', 'AI_V1_3_1'],
      auditStep: (hand, action) => hash.update(JSON.stringify([hand, action]) + '\n'),
    });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.fallbackEvents, []);
    return [hash.digest('hex'), r.steps, r.stats.map((s) => s.net)];
  };
  assert.deepEqual(run('AI_V1_4_2'), run('AI_V1_4_2_S'));
});

test('Tingfeng V1.4 makes and executes offline peng plans deterministically', () => {
  const name = 'TINGFENG_V1_4';
  assert.equal(strategies.get(name).version, 'tingfeng-1.4');
  assert.equal(getRoomBot('tingfeng-1.4'), undefined);
  let plans = 0;
  const play = (debug) => {
    const actions = [];
    const result = simulate({
      seed: 12140001,
      seats: [name, name, name, name],
      debug,
      evaluation: true,
      auditStep: (_hand, a) => actions.push(a),
      onTrace({ action, analysis }) {
        if (action.type !== 'DISCARD_TILE') return;
        if (analysis.matchesPlan) plans++;
        else assert.equal(analysis.candidates[0].tileId, action.tileId);
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.fallbackEvents.length, 0);
    assert.equal(
      result.stats.reduce((n, s) => n + s.net, 0),
      0,
    );
    return actions;
  };
  assert.deepEqual(play(true), play(false));
  assert.ok(plans > 0);
});

test('Tingfeng V1.4.1 uses separate draw and peng estimates offline', () => {
  const name = 'TINGFENG_V1_4_1';
  assert.equal(strategies.get(name).version, 'tingfeng-1.4.1');
  assert.equal(getRoomBot('tingfeng-1.4.1'), undefined);
  let rated = 0,
    plans = 0;
  const result = simulate({
    seed: 12142001,
    seats: assignment(name, 'TINGFENG_V1_0', 0, true),
    debug: true,
    evaluation: true,
    onTrace({ seat, action, analysis }) {
      if (seat !== 0 || action.type !== 'DISCARD_TILE') return;
      if (analysis.matchesPlan) {
        plans++;
        return;
      }
      const best = analysis.candidates[0];
      assert.equal(best.tileId, action.tileId);
      if (best.pace?.total > 0) rated++;
    },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.fallbackEvents.length, 0);
  assert.equal(
    result.stats.reduce((n, s) => n + s.net, 0),
    0,
  );
  assert.ok(rated > 0 && plans > 0);
});

test('first-hand evaluation settles exactly the first wall and cannot be confused with a match', () => {
  const seats = assignment('TINGFENG_PLAIN', 'AI_V1_5', 0, true);
  assert.equal(strategies.get(seats[0]).version, 'tingfeng-plain');
  assert.equal(getRoomBot('tingfeng-plain'), undefined);
  const options = { seed: 12160001, seats, evaluation: true };
  const first = simulate({ ...options, firstHandOnly: true });
  assert.equal(first.error, undefined);
  assert.equal(first.hands, 1);
  assert.equal(first.wallSeeds.length, 1);
  assert.deepEqual(first.fallbackEvents, []);
  let firstNet;
  const full = simulate({
    ...options,
    handAudit: {
      start() {},
      end(_end, net) {
        firstNet ??= net;
      },
    },
  });
  assert.equal(full.error, undefined);
  assert.ok(full.hands >= 16);
  assert.equal(first.wallSeeds[0], full.wallSeeds[0]);
  assert.equal(first.dealerIndex, full.dealerIndex);
  assert.deepEqual(
    first.stats.map((s) => s.net),
    firstNet,
  );
  const rejected = spawnSync(
    process.execPath,
    ['scripts/ai-benchmark.mjs', '--first-hand', '--matches', '4'],
    { encoding: 'utf8' },
  );
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /--first-hand requires/);
});

test('Yuque 2.0 shares the tested candidate policy in rooms and matches its replay', () => {
  const candidate = 'AI_V1_5_1';
  const release = 'AI_V2_0';
  assert.equal(strategies.get(candidate).version, '1.5.1-dev');
  assert.equal(strategies.get(release)?.version, '2.0');
  assert.equal(defaultRoomBotVersion, '2.0');
  assert.deepEqual(roomBotOptions(), [{ version: '2.0', name: '雨雀' }]);
  assert.strictEqual(getRoomBot('2.0')?.turns, yuque151Turns);
  assert.notStrictEqual(getRoomBot('1.5')?.turns, yuque151Turns);
  assert.equal(getRoomBot('1.5.1-dev'), undefined);
  assert.equal(getRoomBot('1.5.1'), undefined);
  assert.ok(getRoomBot('1.5'));
  const play = (name, debug) => {
    const actions = [];
    const r = simulate({
      seed: 12160003,
      seats: assignment('TINGFENG_PLAIN', name, 1, true),
      evaluation: true,
      firstHandOnly: true,
      debug,
      auditStep: (_i, action) => actions.push(action),
    });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.fallbackEvents, []);
    assert.equal(
      r.stats.reduce((n, s) => n + s.net, 0),
      0,
    );
    return { actions, net: r.stats.map((s) => s.net) };
  };
  assert.deepEqual(play(candidate, true), play(candidate, false));
  assert.deepEqual(play(release, true), play(candidate, false));
});
