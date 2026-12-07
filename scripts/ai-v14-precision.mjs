// Replay the two arms where non-binary score arithmetic could affect a mathematical tie.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { simulate } from './ai-simulation.mjs';
const shard = Number(process.argv[2] ?? 0),
  shards = Number(process.argv[3] ?? 1);
assert.ok(Number.isInteger(shards) && Number.isInteger(shard) && 0 <= shard && shard < shards);
for (const [folder, arm] of [
  ['eq', 'AI_V1_4_C'],
  ['improvement', 'AI_V1_4_A_M'],
]) {
  const root = `data/ai-benchmark/v1.4-${folder}`;
  const journal = readFileSync(root + '/development.json.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  const matches = [];
  let decisions = 0;
  for (const [i, old] of journal.filter((r) => r.seats.includes(arm)).entries()) {
    if (i % shards !== shard) continue;
    const result = simulate({
      seed: old.seed,
      seats: old.seats,
      evaluation: true,
      attackEvaluation: true,
      attackProbe(game, chosen, plan, hand, step, attack) {
        if (!attack?.report.candidates) return;
        const { candidates: rows, n } = attack.report;
        decisions++;
        const q = (r) => (n < 8 ? r.Qdiscard : r.Q),
          c = (r) => (n < 8 ? r.Cdiscard : r.C);
        const cmp = (a, b) => b.E - a.E || q(b) - q(a) || a.rank - b.rank;
        const ref = [...rows].sort(cmp)[0],
          k = n < 8 ? 2 : 1,
          lambda = arm.endsWith('_M') && n > 8 ? 0.5 : 0;
        const score = (r) => q(r) - k * (ref.E - r.E) + lambda * k * r.M;
        const floating =
          ref.E && rows.some((r) => q(r) > 0)
            ? rows
                .filter((r) => r.E === ref.E || (c(r) >= c(ref) && q(r) > q(ref)))
                .sort((a, b) => score(b) - score(a) || b.E - a.E || a.rank - b.rank)[0].tileId
            : attack.baseline;
        assert.equal(chosen, floating, `Tie changes action at ${old.seed}/${hand}/${step}`);
      },
    });
    if (result.error || result.fallbackEvents.length) {
      writeFileSync(`${root}/precision-${shard}.failure.json`, JSON.stringify(result));
      throw Error(result.error ?? 'Unexpected fallback');
    }
    assert.equal(result.steps, old.steps);
    assert.deepEqual(result.wallSeeds, old.wallSeeds);
    assert.deepEqual(
      result.stats.map((s) => s.net),
      old.stats.map((s) => s.net),
    );
    matches.push(old.index);
  }
  writeFileSync(`${root}/precision-${shard}.json`, JSON.stringify({ matches, decisions }));
}
