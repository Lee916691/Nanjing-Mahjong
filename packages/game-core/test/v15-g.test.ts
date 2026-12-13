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
import { extend } from '../src/ai/v15/g.js';
import { extend as f } from '../src/ai/v15/f.js';
const previous = f(e(d(c(b(yuque142Turns()))))),
  candidate = extend(previous),
  random = () => 0.5;
function fixture(wall = 4, last = 'wan-9', ready = false, locked = false, wide = false) {
  const g = createGame({ ruleSetId: 'nanjing-open' }),
    pool = [...g.wall];
  function take(face: string) {
    const i = pool.findIndex((t) => t.id.startsWith(face + '-'));
    if (i < 0) throw Error(face);
    const t = pool.splice(i, 1)[0]!;
    if (t.category === 'flower') throw Error(face);
    return t;
  }
  const hand = [...(wide ? '123456' : '123345')]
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
  const keep = (id: string) =>
    Number(/^(wan-1|tiao-3)-/.test(id)) - Number(/^wan-[2345]-/.test(id));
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

describe('G late exposure', () => {
  it('cuts exposure at equal speed without drawing randomness', () => {
    const g = fixture(),
      r = vi.fn(random),
      s = vi.fn(random),
      old = previous.discard(g, r),
      result = candidate.discard(g, s, true);
    expect(result.analysis).toMatchObject({
      reason: 'exposure',
      first: { tileId: 'wan-1-1', shanten: 1, effective: 12, exposure: 15 },
      best: { shanten: 1, effective: 12, exposure: 5 },
    });
    expect(result.action).not.toEqual(old.action);
    expect(result.action).toMatchObject({ tileId: 'tiao-9-1' });
    expect(applyAction(g, result.action).players[0]!.hand).toHaveLength(13);
    expect(s.mock.calls).toEqual(r.mock.calls);
    expect(candidate.discard(g, random).action).toEqual(result.action);
    g.wall.reverse();
    const p = g.players[1]!;
    g.players[1] = { ...p, hand: [...p.hand].reverse() };
    expect(candidate.discard(g, random, true)).toEqual(result);
  });
  it('does not trade away a step with a full rotation left and modest exposure', () => {
    const g = fixture(8);
    expect(candidate.discard(g, random, true).analysis).toMatchObject({
      first: { shanten: 1, exposure: 5 },
      reason: 'retain',
    });
    expect(candidate.discard(g, random).action).toEqual(previous.discard(g, random).action);
  });
  it('keeps a live wait even on the last rotation', () => {
    const g = fixture(3, 'wan-9', true);
    expect(evaluateDiscards(createAiObservation(g))[0]!.legalUnknown).toBeGreaterThan(0);
    expect(candidate.discard(g, random, true).analysis).toMatchObject({ reason: 'ready' });
    expect(candidate.discard(g, random).action).toEqual(previous.discard(g, random).action);
  });
  it('skips third mouth and follow opportunities', () => {
    for (const g of [fixture(8, 'wan-9', false, true), fixture(8, 'wan-1')])
      expect(candidate.discard(g, random, true)).toEqual(previous.discard(g, random, true));
  });
  it('skips early walls and over-budget hands', () => {
    expect(
      candidate.discard(fixture(4, 'wan-9', false, false, true), random, true).analysis,
    ).toMatchObject({ reason: 'budget' });
    expect(candidate.discard(fixture(13), random, true).analysis).toMatchObject({
      reason: 'budget',
    });
  });
  it('never introduces a fourth identical discard', () => {
    const g = fixture(3);
    expect(candidate.discard(g, random, true).analysis).toMatchObject({
      best: { tileId: 'wan-5-1', shanten: 2, exposure: 4 },
    });
    for (const [i, p] of g.players.entries())
      if (i) {
        for (const entry of p.discardPile)
          if (entry.tile.id.startsWith('wan-5-')) {
            const swap = g.players[0]!.discardPile.findIndex(
              (x) => !x.tile.id.startsWith('wan-5-'),
            );
            const other = g.players[0]!.discardPile[swap]!;
            g.players[i] = {
              ...g.players[i]!,
              discardPile: g.players[i]!.discardPile.map((x) => (x === entry ? other : x)),
            };
            g.players[0] = {
              ...g.players[0]!,
              discardPile: g.players[0]!.discardPile.map((x) => (x === other ? entry : x)),
            };
          }
      }
    expect(g.players[0]!.discardPile.filter((x) => x.tile.id.startsWith('wan-5-'))).toHaveLength(3);
    expect(candidate.discard(g, random).action).not.toMatchObject({ tileId: 'wan-5-1' });
  });
});
