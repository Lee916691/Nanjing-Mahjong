import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { assignment, simulate, strategies } from './ai-simulation.mjs';
import { summarize } from './ai-benchmark.mjs';
import { practiceStrategy } from '@nanjing-mahjong/game-core';

test('the production strategy and headless seats use the same policy; seat cycle is balanced', () => {
  assert.equal(strategies.get('AI_V1_0_1'), practiceStrategy);
  for (let i = 0; i < 8; i++)
    assert.equal(assignment('candidate', 'old', i, true).indexOf('candidate'), i % 4);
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
