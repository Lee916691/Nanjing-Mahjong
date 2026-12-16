import { describe, expect, it } from 'vitest';
import { createGame, createAiObservation, getRoomBot } from '../src/index.js';
import { evaluateDiscards } from '../src/ai/discard.js';
import { offenseTurns, yuque142Turns } from '../src/ai/offense.js';
import { yuque151Turns } from '../src/ai/yuque-151.js';
import { minimal } from '../src/ai/v15/b.js';
import { routeCandidates, withinLookaheadBudget } from '../src/ai/offense-143.js';

const original = minimal(yuque142Turns());
const candidate = offenseTurns('routes');
const random = () => {
  throw Error('Unexpected random decision');
};

// Digits are bamboo, letters a–i are characters, E an east wind and x the four of dots.
function fixture(shape = '5537x', groups = '284', hard = 2) {
  const g = createGame({ ruleSetId: 'nanjing-open', dealerIndex: 2 }),
    pool = [...g.wall];
  function take(prefix: string) {
    const i = pool.findIndex((t) => t.id.startsWith(prefix + '-'));
    if (i < 0) throw Error(prefix);
    const tile = pool.splice(i, 1)[0]!;
    if (tile.category === 'flower') throw Error(prefix);
    return tile;
  }
  function tile(c: string) {
    if (c === 'E') return take('wind-east');
    if (c === 'x') return take('tong-4');
    return take(Number(c) ? 'tiao-' + c : 'wan-' + (c.charCodeAt(0) - 96));
  }
  const melds = [...groups].map((r, i) => {
    const tiles = [tile(r), tile(r), tile(r)];
    return {
      id: 'meld-' + (i + 1),
      type: 'peng' as const,
      tiles,
      fromPlayerIndex: [3, 0, 2][i]!,
      claimedTileId: tiles[2]!.id,
    };
  });
  const hand = [...shape].map(tile);
  // Case 13, seed 26143071, hand 10. Only public discards and the acting hand are used.
  const rivers =
    groups === '284'
      ? [
          'wind-east wind-west wan-9 tong-2 wan-1 wind-north tong-9 tong-8',
          'wind-north wind-west wind-south tong-8 tiao-1 wan-1 wind-south wan-7 tong-8 tong-2',
          'wind-north wind-west tong-9 tiao-9 tiao-7 wind-north tiao-9 wan-3 tong-6 wan-9',
          'tiao-9 tong-8 wind-east tiao-6 wan-1 tiao-1 wind-east tong-3 wan-5',
        ]
      : [];
  const piles = rivers.map((r) => r.split(' ').map((prefix) => ({ tile: take(prefix) })));
  const flowers = pool.filter((t) => t.category === 'flower'),
    ordinary = pool.filter((t) => t.category !== 'flower');
  for (const seat of [0, 1, 2, 3]) {
    g.players[seat] = {
      ...g.players[seat]!,
      hand: seat === 1 ? hand : ordinary.splice(0, 13),
      melds: seat === 1 ? melds : [],
      flowers: flowers.splice(0, [3, hard, 8, 2][seat]!),
      discardPile: piles[seat] ?? [],
    };
  }
  g.wall = [...ordinary, ...flowers];
  g.currentPlayerIndex = 1;
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', playerIndex: 1, seat: 'south' };
  g.selfDrawProvenance = { playerIndex: 1, source: 'wall-head', tileId: hand.at(-1)!.id };
  return g;
}
describe('V1.4.3 one-away candidate admission', () => {
  it('prices the sixteen-copy pure route against both 24-copy choices in case 13', () => {
    const g = fixture();
    expect(g.wall).toHaveLength(39);
    expect(original.discard(g, random).action).toMatchObject({ tileId: 'tiao-7-1' });
    const result = candidate.discard(g, random, true);
    expect(yuque151Turns.discard(g, random, true)).toMatchObject({
      action: result.action,
      analysis: { reason: 'route' },
    });
    expect(result.action).toEqual({ type: 'DISCARD_TILE', tileId: 'tong-4-1' });
    expect(result.analysis).toMatchObject({
      initial: 'tiao-3-1',
      baseline: 'tiao-7-1',
      added: ['tong-4-1'],
      scores: expect.objectContaining({
        'tiao-3-1': expect.closeTo(1511.41, 2),
        'tiao-7-1': expect.closeTo(1631.54, 2),
        'tong-4-1': expect.closeTo(2180.89, 2),
      }),
    });
    const o = createAiObservation(g);
    expect(evaluateDiscards(o).map((r) => [r.tileId, r.effectiveTileCount])).toEqual(
      expect.arrayContaining([
        ['tiao-3-1', 24],
        ['tiao-7-1', 24],
        ['tong-4-1', 16],
      ]),
    );
    expect(candidate.discard(g, random).action).toEqual(result.action);
    g.wall.reverse();
    const other = g.players[0]!;
    const hidden = g.wall.filter((t) => t.category !== 'flower');
    g.players[0] = { ...other, hand: hidden.slice(0, 13) };
    g.wall = [...hidden.slice(13), ...other.hand, ...g.wall.filter((t) => t.category === 'flower')];
    expect(candidate.discard(g, random, true)).toEqual(result);
    expect(yuque151Turns.discard(g, random).action).toEqual(result.action);
    const released = getRoomBot('1.5');
    if (!released || !('turns' in released)) throw Error('Missing V1.5 room policy');
    expect(released.turns.discard(g, random, true)).toEqual(result);
    expect(released.turns.reaction).toBe(original.reaction);
    expect(getRoomBot('1.4.3-dev-routes')).toBeUndefined();
  });
  it.each(['97', '9'])(
    'admits one representative for overlapping mixed and all-pung routes with melds %s',
    (groups) => {
      const g = fixture(groups === '97' ? '1122EEef' : '1122EEef444', groups, 4);
      const o = createAiObservation(g),
        rows = evaluateDiscards(o).filter((r) => r.shanten === 1);
      const extra = routeCandidates(o, rows, 16);
      expect(extra).toHaveLength(1);
      expect(extra[0]).toMatchObject({ tileId: 'wan-5-1', effectiveTileCount: 10 });
      const result = candidate.discard(g, random, true);
      expect(result.analysis).toMatchObject({
        added: ['wan-5-1'],
        chosen: 'wan-5-1',
      });
    },
  );
  it('admits an all-pung option but keeps the initial choice below the 5% margin', () => {
    const g = fixture('1122EEef', '9x', 4);
    const r = candidate.discard(g, random, true);
    expect(r.analysis).toMatchObject({
      initial: 'tiao-1-1',
      added: ['wan-5-1'],
      chosen: 'tiao-1-1',
      scores: { 'tiao-1-1': expect.closeTo(784.03, 2), 'wan-5-1': expect.closeTo(822.88, 2) },
    });
  });
  it.each(['11223344aa56bE', '11112233aa56bE'])(
    'compares a seven-pair discard to a single speed candidate: %s',
    (shape) => {
      const g = fixture(shape, '', 4);
      const r = candidate.discard(g, random, true);
      expect(r.analysis).toMatchObject({
        initial: 'wind-east-1',
        added: ['wan-2-1'],
        scores: { 'wan-2-1': expect.any(Number) },
      });
      expect(r.action).toEqual(original.discard(g, random).action);
    },
  );
  it('prefers more live target copies over a wider ordinary shape', () => {
    const o = createAiObservation(fixture('11223344aa56bE', '', 4));
    // Two more fives are public. Cutting the five rather than the two preserves more pair draws.
    const after = { ...o, knownCounts: o.knownCounts.map((n, i) => (i === 13 ? 3 : n)) };
    const rows = evaluateDiscards(after);
    expect(routeCandidates(after, rows, rows[0]!.effectiveTileCount).map((r) => r.tileId)).toEqual([
      'tiao-5-1',
    ]);
  });
  it('excludes dead targets, off-distance choices and ordinary low-width discards', () => {
    const o = createAiObservation(fixture('1122EEef', '97', 4));
    // Exhausting all three pairs still leaves 3-bamboo to form sequences.
    const live = {
      ...o,
      knownCounts: o.knownCounts.map((n, i) => ([9, 10, 27].includes(i) ? 4 : n)),
    };
    expect(routeCandidates(live, evaluateDiscards(live), 16)).toMatchObject([
      { tileId: 'wan-5-1', effectiveFaces: [{ index: 11, unknown: 4 }] },
    ]);
    const dead = {
      ...o,
      knownCounts: o.knownCounts.map((n, i) => ([9, 10, 11, 27].includes(i) ? 4 : n)),
    };
    expect(routeCandidates(dead, evaluateDiscards(dead), 16)).toEqual([]);
    const plain = createAiObservation(fixture('3568d', '9Ea', 4));
    const rows = evaluateDiscards(plain);
    expect(
      rows.some((r) => r.shanten === 1 && r.effectiveTileCount > 0 && r.effectiveTileCount < 40),
    ).toBe(true);
    expect(routeCandidates(plain, rows, 40)).toEqual([]);
  });
  it('checks the original and supplemental batches against the same independent caps', () => {
    const batch = (...widths: number[]) =>
      widths.map((effectiveFaceCount) => ({ effectiveFaceCount }));
    expect(withinLookaheadBudget(batch(9, 9, 9, 9))).toBe(true);
    expect(withinLookaheadBudget(batch(10, 9, 9, 9))).toBe(false);
    expect(withinLookaheadBudget(batch(1, 1, 1, 1, 1))).toBe(false);
  });
  it('honors the eight ordinary tiles boundary and the wind-sequence guard', () => {
    const g = fixture();
    g.wall = g.wall.slice(0, 13);
    expect(candidate.discard(g, random, true).analysis).toMatchObject({ added: ['tong-4-1'] });
    g.wall.pop();
    expect(candidate.discard(g, random, true).analysis).toMatchObject({ added: [], scores: {} });
    const wind = fixture('11223344aa56bE', '', 4);
    wind.specialDiscardTracking = {
      ...wind.specialDiscardTracking,
      windSequences: wind.specialDiscardTracking.windSequences.map((s) =>
        s.playerIndex === 1 ? { ...s, winds: ['south', 'west'] } : s,
      ),
    };
    expect(candidate.discard(wind, random, true).analysis).toMatchObject({
      initial: 'wind-east-1',
      added: [],
      scores: {},
    });
  });
  it('preserves protected, preplanned and ready decisions', () => {
    const protectedGame = fixture();
    protectedGame.globalRacks = {
      0: {
        active: true,
        tile: protectedGame.players[0]!.hand[0]!,
        wait: protectedGame.players[0]!.hand[0]!,
      },
    };
    for (const g of [protectedGame, fixture('1123d', '846', 4)]) {
      expect(candidate.discard(g, random).action).toEqual(original.discard(g, random).action);
    }
    const g = fixture();
    g.selfDrawProvenance = undefined;
    const plan = {
      playerIndex: 1,
      claimedTileId: g.players[1]!.melds[2]!.tiles[2]!.id,
      tileId: g.players[1]!.hand[0]!.id,
    };
    expect(yuque151Turns.discard(g, random, false, plan)).toEqual(
      candidate.discard(g, random, false, plan),
    );
    expect(candidate.discard(g, random, false, plan)).toEqual(
      original.discard(g, random, false, plan),
    );
  });
});
