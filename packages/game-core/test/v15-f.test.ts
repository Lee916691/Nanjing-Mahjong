import { describe, expect, it, vi } from 'vitest';
import { applyAction, createGame, ordinaryTileFace } from '../src/index.js';
import { evaluateDiscards } from '../src/ai/discard.js';
import { createAiObservation } from '../src/ai/observation.js';
import { publicMouth } from '../src/ai/peng.js';
import { yuque142Turns } from '../src/ai/offense.js';
import { extend as b } from '../src/ai/v15/b.js';
import { extend as c } from '../src/ai/v15/c.js';
import { extend as d } from '../src/ai/v15/d.js';
import { extend as e } from '../src/ai/v15/e.js';
import { extend } from '../src/ai/v15/f.js';
const previous = e(d(c(b(yuque142Turns())))),
  f = extend(previous),
  random = () => 0.5;
function fixture(wall = 16, last = 'wan-1', ready = false, locked = false) {
  const g = createGame({ ruleSetId: 'nanjing-open' }),
    pool = [...g.wall];
  function take(face: string) {
    const i = pool.findIndex((t) => t.id.startsWith(face + '-'));
    if (i < 0) throw Error(face);
    const t = pool.splice(i, 1)[0]!;
    if (t.category === 'flower') throw Error(face);
    return t;
  }
  const hand = [...'123456']
    .map((r) => take('tong-' + r))
    .concat(
      [...'45688'].map((r) => take('wan-' + r)),
      take('tiao-3'),
      take(ready ? 'tiao-4' : 'wan-1'),
      take('tiao-9'),
    );
  if (locked) {
    const melds = ['tong-7', 'tong-8'].map((id) => {
      const tiles = [take(id), take(id), take(id)],
        p = g.players[0]!;
      g.players[0] = {
        ...p,
        discardPile: [...p.discardPile, { tile: tiles[0]!, claimedByMeldId: id }],
      };
      return { type: 'peng' as const, id, tiles, fromPlayerIndex: 0, claimedTileId: tiles[0]!.id };
    });
    g.players[1] = { ...g.players[1]!, melds };
    g.threeMouthState = g.threeMouthState.map((m, i) =>
      i === 1 ? publicMouth({ melds, playerIndex: i }) : m,
    );
  }
  const tile = take(last),
    flowers = pool.filter((t) => t.category === 'flower'),
    ordinary = pool.filter((t) => t.category !== 'flower');
  const keep = (id: string) => Number(/^(wan-1|tiao-9|tiao-3)-/.test(id));
  ordinary.sort(
    (a, b) =>
      keep(a.id) - keep(b.id) ||
      a.id.slice(-1).localeCompare(b.id.slice(-1)) ||
      a.id.localeCompare(b.id),
  );
  for (const [i, p] of g.players.entries())
    g.players[i] = {
      ...p,
      hand: i ? ordinary.splice(-13 + 3 * p.melds.length) : hand,
      flowers: flowers.splice(0, 4),
    };
  ordinary.splice(0, ordinary.length - wall).forEach((t, i) => {
    const p = g.players[i % 4]!;
    g.players[i % 4] = { ...p, discardPile: [...p.discardPile, { tile: t }] };
  });
  const up = g.players[3]!;
  g.players[3] = { ...up, discardPile: [...up.discardPile, { tile }] };
  g.wall = [...ordinary, ...flowers];
  g.currentPlayerIndex = 0;
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: g.players[0]!.seat };
  g.selfDrawProvenance = { source: 'wall-head', playerIndex: 0, tileId: hand.at(-1)!.id };
  g.specialDiscardTracking = {
    ...g.specialDiscardTracking,
    followDiscard: {
      initiatorPlayerIndex: 3,
      expectedPlayerIndex: 0,
      followerCount: 0,
      tileFace: ordinaryTileFace(tile),
    },
  };
  return g;
}
describe('F recent pass before tenpai', () => {
  it('selects the upstream face without extra randomness', () => {
    const g = fixture(),
      r = vi.fn(random),
      s = vi.fn(random),
      old = previous.discard(g, r),
      result = f.discard(g, s, true);
    expect(old.action).toMatchObject({ tileId: 'tiao-9-1' });
    expect(result.action).toEqual({ type: 'DISCARD_TILE', tileId: 'wan-1-1' });
    expect(s.mock.calls).toEqual(r.mock.calls);
    expect(f.discard(g, random).action).toEqual(result.action);
    expect(applyAction(g, result.action).players[0]!.hand).toHaveLength(13);
    expect(result.analysis).toMatchObject({
      reason: 'recent-pass',
      first: { shanten: 1, effective: 15 },
      next: { shanten: 1, effective: 14 },
    });
  });
  it('leaves locked third-mouth defense intact', () => {
    const g = fixture(16, 'wan-1', false, true);
    expect(f.discard(g, random, true)).toEqual(previous.discard(g, random, true));
  });
  it('distinguishes an ordinary rotation from the final three draws', () => {
    for (const wall of [3, 4])
      expect(f.discard(fixture(wall, 'tong-2'), random, true).analysis).toMatchObject({
        reason: wall === 3 ? 'recent-pass' : 'retain',
        first: { shanten: 1 },
        next: { shanten: 2 },
      });
  });
  it('ignores hidden order', () => {
    const g = fixture(),
      before = f.discard(g, random, true);
    g.wall.reverse();
    const p = g.players[2]!;
    g.players[2] = { ...p, hand: [...p.hand].reverse() };
    expect(f.discard(g, random, true)).toEqual(before);
  });
  it('does not dismantle a live wait', () => {
    const g = fixture(3, 'tong-2', true);
    const best = evaluateDiscards(createAiObservation(g))[0]!;
    expect(best.legalUnknown).toBeGreaterThan(0);
    expect(f.discard(g, random, true).analysis).toMatchObject({
      first: { shanten: 0 },
      reason: 'retain',
    });
    expect(f.discard(g, random).action).toEqual(previous.discard(g, random).action);
  });
  it('keeps the earlier attack and rejects a broken group', () => {
    for (const g of [fixture(25), fixture(16, 'tong-2')])
      expect(f.discard(g, random).action).toEqual(previous.discard(g, random).action);
  });
  it('respects the follow settlement boundary', () => {
    const g = fixture();
    g.specialDiscardTracking = {
      ...g.specialDiscardTracking,
      followDiscard: {
        ...g.specialDiscardTracking.followDiscard!,
        initiatorPlayerIndex: 1,
        followerCount: 2,
      },
    };
    expect(f.discard(g, random, true)).toEqual(previous.discard(g, random, true));
  });
});
