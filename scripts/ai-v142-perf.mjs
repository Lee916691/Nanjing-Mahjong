// Relative single-thread performance. Each arm/seed gets a fresh process and the same warm-up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { balancedTurns } from '../packages/game-core/dist/ai/balanced-defense.js';
import { offenseTurns, yuque142Turns } from '../packages/game-core/dist/ai/offense.js';
import { simulate } from './ai-simulation.mjs';

const [mode, output = 'data/ai-benchmark/v142-sites', seed] = process.argv.slice(2);
const old = 'AI_V1_3_1',
  current = 'AI_V1_4_2';
function run(name, s) {
  const r = simulate({ seed: s, seats: [old, name, name, name], discardLatency: true });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.fallbackEvents, []);
  assert.equal(
    r.stats.reduce((a, x) => a + x.net, 0),
    0,
  );
  assert.deepEqual(r.versions.slice(1), Array(3).fill(name === old ? '1.3.1' : '1.4.2'));
  const merge = (key) =>
    Object.entries(
      r.stats.slice(1).reduce((h, x) => {
        for (const [us, n] of Object.entries(x[key])) h[us] = (h[us] ?? 0) + n;
        return h;
      }, {}),
    );
  return {
    seed: s,
    hands: r.hands,
    steps: r.steps,
    ms: r.ms,
    all: merge('latencyUs'),
    discard: merge('discardLatencyUs'),
  };
}
function percentile(rows, key) {
  const values = rows.flatMap((x) => x[key]).sort((a, b) => a[0] - b[0]),
    n = values.reduce((s, x) => s + x[1], 0);
  return {
    n,
    ...Object.fromEntries(
      [
        ['p50', 0.5],
        ['p95', 0.95],
        ['p99', 0.99],
        ['max', 1],
      ].map(([k, p]) => {
        let i = 0;
        return [k, Number(values.find((x) => (i += x[1]) >= Math.ceil(n * p))[0]) / 1000];
      }),
    ),
  };
}
if (mode === 'child') {
  run(output, 14267999);
  process.stdout.write(JSON.stringify(run(output, Number(seed))));
} else if (mode === 'node') {
  mkdirSync(output, { recursive: true });
  const runs = { [old]: [], [current]: [] };
  for (let i = 0; i < 4; i++)
    for (const name of i % 2 ? [current, old] : [old, current]) {
      const r = spawnSync(
        process.execPath,
        [fileURLToPath(import.meta.url), 'child', name, String(14268000 + i)],
        { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      );
      assert.equal(r.status, 0, r.stderr);
      runs[name].push(JSON.parse(r.stdout));
    }
  const summary = {};
  for (const [name, rows] of Object.entries(runs)) {
    const hands = rows.reduce((s, r) => s + r.hands, 0),
      ms = rows.reduce((s, r) => s + r.ms, 0);
    summary[name] = {
      hands,
      seconds: ms / 1000,
      handsPerSec: (hands * 1000) / ms,
      all: percentile(rows, 'all'),
      discard: percentile(rows, 'discard'),
    };
  }
  const p99Change = summary[current].all.p99 / summary[old].all.p99 - 1,
    throughputChange = summary[current].handsPerSec / summary[old].handsPerSec - 1;
  const result = {
    node: process.version,
    summary,
    p99Change,
    throughputChange,
    localGate: p99Change <= 0.2 && throughputChange >= -0.1,
  };
  writeFileSync(`${output}/timings.json`, JSON.stringify(runs));
  writeFileSync(`${output}/node.json`, JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else if (mode === 'paired') {
  const turns = [balancedTurns, offenseTurns('C'), yuque142Turns()];
  const samples = turns.map(() => ({ us: [], totalMs: 0 }));
  let n = 0,
    fifth = 0,
    sChanges = 0,
    cChanges = 0,
    fixture;
  const track = simulate({
    seed: 15610136,
    seats: ['AI_OFFENSE_C', old, old, old],
    attackProbe(g, actual, plan, hand) {
      n++;
      const example = hand === 4 && ++fifth === 44;
      if (n % 8 !== 0 && !example) return;
      const order = samples[0].us.length % 3,
        result = [];
      for (let k = 0; k < 3; k++) {
        const j = (order + k) % 3,
          start = performance.now(),
          decision = turns[j].discard(g, () => 0, false, plan),
          elapsed = performance.now() - start;
        assert.ok(!decision.fallback);
        assert.equal(decision.action.type, 'DISCARD_TILE');
        result[j] = decision.action.tileId;
        samples[j].us.push([Math.ceil(elapsed * 1000), 1]);
        samples[j].totalMs += elapsed;
      }
      sChanges += Number(result[1] !== result[2]);
      cChanges += Number(result[0] !== result[1]);
      if (example) {
        fixture = result;
        assert.deepEqual(result, ['tiao-7-4', 'tiao-7-4', 'tiao-4-2']);
      }
    },
  });
  assert.equal(track.error, undefined);
  assert.deepEqual(track.fallbackEvents, []);
  assert.ok(fixture);
  assert.equal(track.steps, 5615);
  assert.deepEqual(
    track.stats.map((x) => x.net),
    [-86, 454, 86, -454],
  );
  const result = {
    discardEvents: n,
    cChanges,
    sChanges,
    fixture,
    versions: Object.fromEntries(
      samples.map((r, i) => [
        ['1.3.1', '1.4.1', '1.4.2'][i],
        { ...percentile([r], 'us'), totalMs: r.totalMs },
      ]),
    ),
  };
  mkdirSync(output, { recursive: true });
  writeFileSync(`${output}/paired.json`, JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else throw Error('Use node|paired [output directory]');
