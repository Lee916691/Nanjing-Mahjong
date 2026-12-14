import assert from 'node:assert/strict';
import test from 'node:test';
import { auditMatch, candidate, verifyTrace } from './ai-143-match.mjs';
import { analyze, comparePairs } from './ai-143-report.mjs';
import { rng } from './ai-simulation.mjs';

test('the first different action must be the observed three-meld change', () => {
  const discard = (tileId) => JSON.stringify({ type: 'DISCARD_TILE', tileId });
  const a = ['start', discard('a'), 'end'],
    b = ['start', discard('b'), 'draw', 'end'];
  const changes = [{ step: 1, chosen: 'a', old: 'b' }];
  verifyTrace(a, b, changes);
  verifyTrace(a, a, []);
  assert.throws(() => verifyTrace(a, b, []));
  assert.throws(() => verifyTrace(a, b.with(0, 'other'), changes));
  assert.throws(() => verifyTrace(a, b.slice(0, 1), changes));
  assert.throws(() => verifyTrace(a, a.slice(0, 2), []));
});

function fixture() {
  const seed = 1234,
    random = rng(seed);
  const hands = Array.from({ length: 16 }, () => ({
    steps: 100,
    melds: [0, 0, 0, 0],
    accounts: [{ net: -9 }, { net: 4 }, { net: 3 }, { net: 2 }],
  }));
  hands[0].melds = [3, 3, 4, 0];
  return {
    seed,
    rotation: 0,
    seats: ['AI_V1_4_2', candidate, candidate, candidate],
    versions: ['1.4.2', '1.5-dev-M', '1.5-dev-M', '1.5-dev-M'],
    dealerIndex: Math.floor(random() * 4),
    steps: 1600,
    wallSeeds: hands.map(() => Math.floor(random() * 4294967296)),
    hands,
    pairs: [1, 2].map((seat) => ({
      seat,
      hand: 0,
      actual: hands[0].accounts[seat],
      control: hands[0].accounts[seat],
      controlSteps: 100,
      eligible: 0,
      discards: 0,
      changes: [],
      excluded: {},
    })),
  };
}
test('group B counts every candidate independently, including no discard and fourth meld', () => {
  const row = fixture();
  auditMatch(row, row.seed, 'B', 0);
  const { summary } = analyze('B', [row]);
  assert.equal(summary.delta.mean, 12);
  assert.equal(summary.selected, 1);
  assert.equal(summary.all.delta.n, 2);
  assert.equal(summary.noDiscard, 2);
  assert.equal(summary.changed.delta.mean, null);
  assert.equal(summary.changed.delta.ci, null);
  const invalid = fixture();
  invalid.pairs.pop();
  assert.throws(() => auditMatch(invalid, row.seed, 'B', 0));
  invalid.pairs.push(invalid.pairs[0]);
  assert.throws(() => auditMatch(invalid, row.seed, 'B', 0));
  row.hands[0].accounts[0].net = 0;
  assert.throws(() => auditMatch(row, row.seed, 'B', 0));
});
test('new minus old sign and seed clustering survive repeat rotations', () => {
  const row = fixture();
  row.seats = [candidate, 'AI_V1_4_2', 'AI_V1_4_2', 'AI_V1_4_2'];
  row.pairs = [];
  assert.equal(analyze('A', [row]).summary.delta.mean, -12);
  const pair = {
    seed: 1,
    wallSeed: 22,
    dealer: 0,
    seat: 2,
    actual: { net: 10 },
    control: { net: 5 },
  };
  const result = comparePairs([pair, pair, { ...pair, seed: 2, actual: { net: 0 } }]);
  assert.equal(result.delta.seeds, 2);
  assert.equal(result.delta.mean, 5 / 3);
  assert.equal(result.wallSeats, 2);
  assert.equal(result.better, 2);
  assert.equal(result.worse, 1);
  assert.ok(result.delta.ci[0] < 0 && result.delta.ci[1] > 0);
});
