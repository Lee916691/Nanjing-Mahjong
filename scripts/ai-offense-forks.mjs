// Post-hoc localization on development walls only. Original and control are never added across stages.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { createAiObservation, evaluateDiscards } from '@nanjing-mahjong/game-core';
import { simulate } from './ai-simulation.mjs';
const root = (process.env.AI_OFFENSE_RESULTS ?? 'data/ai-benchmark/offense-1512') + '/',
  dir = root + 'dev-discard-audit/';
const rows = readFileSync(root + 'dev-a.json.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s))
  .filter((_, i) => i % 4 === Math.floor(i / 4) % 4);
assert.equal(rows.length, 24);
if (process.argv[2] === '--report') {
  const groups = {};
  for (const r of rows) {
    const cases = JSON.parse(readFileSync(dir + r.seed + '.json', 'utf8'));
    for (const c of cases) {
      const k = c.stage + '/' + (c.lost > 0 ? 'narrower' : 'not-narrower'),
        stats = (groups[k] ??= { n: 0, better: 0, worse: 0, net: 0, bySeed: {} });
      stats.n++;
      stats.better += Number(c.gain > 0);
      stats.worse += Number(c.gain < 0);
      stats.net += c.gain;
      const s = (stats.bySeed[r.seed] ??= [0, 0]);
      s[0] += c.gain;
      s[1]++;
    }
  }
  for (const v of Object.values(groups)) {
    v.mean = v.net / v.n;
    const se =
      Math.sqrt(
        (24 / 23) * Object.values(v.bySeed).reduce((n, [s, h]) => n + (s - v.mean * h) ** 2, 0),
      ) / v.n;
    v.seeds = Object.keys(v.bySeed).length;
    v.ci = v.seeds >= 12 ? [v.mean - 2.069 * se, v.mean + 2.069 * se] : null;
    delete v.bySeed;
  }
  console.log(JSON.stringify(groups, null, 2));
} else {
  const shard = Number(process.argv[2] ?? 0),
    shards = Number(process.argv[3] ?? 1);
  assert.ok(
    Number.isInteger(shards) &&
      shards > 0 &&
      Number.isInteger(shard) &&
      shard >= 0 &&
      shard < shards,
  );
  mkdirSync(dir, { recursive: true });
  for (const [i, r] of rows.entries()) {
    if (i % shards !== shard) continue;
    const { seed, seats } = r,
      seat = seats.indexOf('AI_OFFENSE_A'),
      cases = [],
      seen = new Set();
    assert.equal(seat, i % 4);
    assert.equal(seed, 15120000 + i);
    const original = simulate({
      seed,
      seats,
      evaluation: true,
      paired: ['AI_OFFENSE_A'],
      eachAttackChange: true,
      onAttackChange({ match, random, priorNet, hand, step, attack }) {
        const obs = createAiObservation(match.currentHand),
          choices = evaluateDiscards(obs);
        const old = choices.find((c) => c.tileId === attack.baseline),
          next = choices.find((c) => c.tileId === attack.report.chosen);
        assert.equal(old.shanten, next.shanten);
        const stage = old.legalUnknown
          ? 'live'
          : old.shanten === 1
            ? 'one'
            : old.shanten === 0
              ? 'dead'
              : 'early';
        const key = hand + '/' + stage;
        if (seen.has(key)) return;
        seen.add(key);
        const alt = simulate({
          seed,
          seats,
          evaluation: true,
          fork: { match, random, tile: old.tileId },
        });
        assert.ok(!alt.error && !alt.fallbackEvents.length);
        cases.push({
          hand,
          step,
          stage,
          old: old.tileId,
          chosen: next.tileId,
          lost: old.effectiveTileCount - next.effectiveTileCount,
          control: priorNet[seat] + alt.outcome.net[seat],
        });
      },
    });
    assert.ok(!original.error && !original.fallbackEvents.length);
    assert.deepEqual(original.wallSeeds, r.wallSeeds);
    assert.equal(original.steps, r.steps);
    assert.deepEqual(
      original.stats.map((s) => s.net),
      r.stats.map((s) => s.net),
    );
    for (const c of cases) {
      c.actual = original.pairedHands[c.hand][0];
      c.gain = c.actual - c.control;
    }
    writeFileSync(dir + seed + '.json', JSON.stringify(cases));
  }
}
