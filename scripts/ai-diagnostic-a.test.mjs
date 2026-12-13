import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replayTwoTurns, quoteCases } from './ai-diagnostic-a-cases.mjs';
import { compareTrace, diagnose } from './ai-diagnostic-a.mjs';

test('real V1.4.2 peng plan is executed once, then the draw bypasses offense C', () => {
  const { plan, afterPeng, afterDraw, directC } = replayTwoTurns(diagnose);
  assert.equal(plan.tileId, 'wan-5-1');
  assert.equal(afterPeng.selectedTileId, plan.tileId);
  assert.ok(afterPeng.exclusions.includes('peng-plan'));
  assert.deepEqual(afterDraw.exclusions, ['three-melds']);
  assert.match(afterDraw.selectedTileId, /^tong-1-/);
  assert.equal(directC, 'wan-6-1');
  assert.equal(afterDraw.threePure, 'tong');
  assert.equal(afterDraw.mouth.status, 'invalid');
  assert.equal(afterDraw.candidates.find((c) => c.tileId === directC).legalUnknown, 2);
  assert.equal(afterDraw.candidates.find((c) => c.tileId.startsWith('tong-1-')).legalUnknown, 3);
});

test('quote matrix separates actual payers, unavailable draws and blocked claims', () => {
  const rows = quoteCases();
  assert.equal(rows.length, 29);
  assert.deepEqual(
    rows.slice(0, 24).map((r) => r.income),
    [
      135,
      45,
      45,
      45,
      360,
      830,
      830,
      830,
      360,
      350,
      350,
      350,
      360,
      830,
      830,
      830,
      360,
      360,
      360,
      360,
      null,
      830,
      830,
      830,
    ],
  );
  assert.deepEqual(
    rows.slice(24, 27).map((r) => [r.source, r.payers, r.income]),
    [
      [1, [1], 600],
      [2, [1], 300],
      [3, [1], 300],
    ],
  );
  assert.deepEqual(
    rows.slice(-2).map((r) => r.reason),
    ['pass-hu', 'exhausted'],
  );
});

test('audit rejects a changed plan, RNG, settlement, action or truncated run', () => {
  const event = [
    'action',
    0,
    { type: 'DRAW_TILE' },
    [1, 2, 3, 4],
    [{ amount: 45 }],
    { type: 'win' },
  ];
  const plan = ['plan', 1, { claimedTileId: 'tong-6-3', tileId: 'wan-5-1' }];
  for (const index of [2, 3, 4, 5]) {
    const changed = event.with(index, null);
    assert.throws(() => compareTrace([JSON.stringify(event)]).check(...changed), /step 1/);
  }
  const replay = compareTrace([JSON.stringify(event), JSON.stringify(plan)]);
  replay.check(...event);
  assert.throws(() => replay.finish(), /length/);
  assert.throws(() => replay.check(...plan.with(2, null)), /step 2/);
});

for (const phase of ['build', 'diagnostic']) {
  test(`the command fails closed on ${phase} error, replacing a previous pass`, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'yuque-a-failure-'));
    const output = join(cwd, 'data/ai-benchmark/v15-a');
    mkdirSync(output, { recursive: true });
    const report = join(output, 'report.json'),
      log = join(output, 'decisions.jsonl');
    writeFileSync(report, '{"status":"passed"}');
    writeFileSync(log, 'old decisions');
    const driver = new URL('./ai-diagnostic-a-run.mjs', import.meta.url);
    const code = `import {runDiagnostic} from ${JSON.stringify(driver.href)};
      import {compareTrace} from ${JSON.stringify(new URL('./ai-diagnostic-a.mjs', import.meta.url).href)};
      await runDiagnostic(()=>{if('${phase}'==='build')throw Error('Build rejected')},()=>compareTrace(['[1]']).check(2));`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd,
      encoding: 'utf8',
    });
    assert.equal(child.status, 1);
    const saved = JSON.parse(readFileSync(report, 'utf8'));
    assert.equal(saved.status, 'failed');
    assert.equal(saved.location.phase, phase);
    assert.match(saved.error, phase === 'build' ? /Build rejected/ : /Trace mismatch at step 1/);
    assert.equal(readFileSync(log, 'utf8'), '');
  });
}
