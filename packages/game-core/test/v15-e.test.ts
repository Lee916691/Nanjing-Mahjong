import { describe, expect, it, vi } from 'vitest';
import { applyAction, createGame } from '../src/index.js';
import { publicThreats } from '../src/ai/defense.js';
import { yuque142Turns } from '../src/ai/offense.js';
import { publicMouth } from '../src/ai/peng.js';
import { extend as b } from '../src/ai/v15/b.js';
import { extend as c } from '../src/ai/v15/c.js';
import { extend as d } from '../src/ai/v15/d.js';
import { extend } from '../src/ai/v15/e.js';

const previous = d(c(b(yuque142Turns()))),
  e = extend(previous),
  random = () => 0.5;
function fixture(threat = 'hi', wall = 28, shape = '1123f', locked = false) {
  const g = createGame({ ruleSetId: 'nanjing-open' }),
    pool = [...g.wall];
  function take(r: string) {
    const prefix =
      r === 'E' ? 'wind-east' : Number(r) ? `tong-${r}` : `wan-${r.charCodeAt(0) - 96}`;
    const i = pool.findIndex((t) => t.id.startsWith(prefix + '-'));
    if (i < 0) throw Error(prefix);
    const tile = pool.splice(i, 1)[0]!;
    if (tile.category === 'flower') throw Error(prefix);
    return tile;
  }
  let seq = 1;
  function expose(seat: number, ranks: string, sources: number[]) {
    const melds = [...ranks].map((r, i) => {
      const tiles = [take(r), take(r), take(r)],
        id = `meld-${seq++}`,
        fromPlayerIndex = sources[i]!,
        p = g.players[fromPlayerIndex]!;
      g.players[fromPlayerIndex] = {
        ...p,
        discardPile: [...p.discardPile, { tile: tiles[0]!, claimedByMeldId: id }],
      };
      return { type: 'peng' as const, tiles, id, fromPlayerIndex, claimedTileId: tiles[0]!.id };
    });
    g.players[seat] = { ...g.players[seat]!, melds };
    g.threeMouthState = g.threeMouthState.map((s, i) =>
      i === seat ? publicMouth({ melds, playerIndex: i }) : s,
    );
  }
  expose(0, shape.length === 5 ? '846' : shape.length === 8 ? '97' : '', [1, 2, 3]);
  expose(1, threat, locked ? [0, 0, 0] : [2, 3, 0, 2]);
  const hand = [...shape].map(take);
  if (shape === '1123f')
    g.players[2] = {
      ...g.players[2]!,
      discardPile: [...g.players[2]!.discardPile, { tile: take('1') }],
    };
  const flowers = pool.filter((t) => t.category === 'flower'),
    ordinary = pool.filter((t) => t.category !== 'flower');
  g.players[0] = { ...g.players[0]!, hand, flowers: flowers.splice(0, 4) };
  for (const i of [1, 2, 3]) {
    const p = g.players[i]!;
    g.players[i] = {
      ...p,
      hand: ordinary.splice(0, 13 - 3 * p.melds.length),
      flowers: flowers.splice(0, 3),
    };
  }
  ordinary.sort(
    (a, b) => Number(/^(tong-[14]|wan-6)/.test(a.id)) - Number(/^(tong-[14]|wan-6)/.test(b.id)),
  );
  ordinary.splice(0, Math.max(0, ordinary.length - wall)).forEach((tile, i) => {
    const p = g.players[i % 4]!;
    g.players[i % 4] = { ...p, discardPile: [...p.discardPile, { tile }] };
  });
  g.wall = [...ordinary, ...flowers];
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.currentPlayerIndex = 0;
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: g.players[0]!.seat };
  g.selfDrawProvenance = { source: 'wall-head', tileId: hand.at(-1)!.id, playerIndex: 0 };
  return { ...g, nextMeldSequence: seq };
}
const discard = (tileId: string) => ({ type: 'DISCARD_TILE', tileId });
describe('E public pressure', () => {
  it('restores the valuable live wait against ordinary flush pressure', () => {
    const g = fixture();
    expect(previous.discard(g, random).action).toEqual(discard('tong-1-1'));
    const result = e.discard(g, random, true);
    expect(result.action).toEqual(discard('wan-6-1'));
    expect(result.analysis).toMatchObject({
      stage: 'B',
      reason: 'balance',
      baseline: 'tong-1-1',
      chosen: 'wan-6-1',
      delta: expect.any(Number),
    });
    expect(applyAction(g, result.action).players[0]!.hand).toHaveLength(4);
  });
  it('charges enough late pressure to retain the defensive discard', () => {
    const g = fixture('hi', 15);
    expect(e.discard(g, random, true)).toMatchObject({
      action: discard('tong-1-1'),
      analysis: { reason: 'retain', penalty: 240 },
    });
  });
  it('keeps route development available before tenpai', () => {
    const g = fixture('35', 55, '1122EEef');
    expect(previous.discard(g, random).action).toEqual(discard('tong-1-1'));
    expect(e.discard(g, random, true)).toMatchObject({
      action: discard('wan-5-1'),
      analysis: { stage: 'C', reason: 'balance' },
    });
  });
  it.each([
    ['hi', true, 'lockedThird'],
    ['ghi', false, 'pure'],
    ['hi5', true, 'fourth'],
  ] as const)('preserves %s %s %s defense', (r, locked, key) => {
    const g = fixture(r, 28, '1123f', locked);
    expect(publicThreats(g, 0)[0]?.[key]).toBeTruthy();
    expect(e.discard(g, random, true)).toEqual(previous.discard(g, random, true));
  });
  it('still attacks late when the opposing melds do not signal a flush', () => {
    const g = fixture('h5', 15);
    expect(e.discard(g, random, true)).toMatchObject({
      action: discard('wan-6-1'),
      analysis: { reason: 'balance', penalty: 240 },
    });
  });
  it('does not reopen an active global rack or consult its private wait', () => {
    const g = fixture('hi57');
    const tile = g.players[1]!.discardPile.find((x) => !x.claimedByMeldId)!.tile;

    g.globalRacks = {
      1: {
        active: true,
        tile,
        get wait(): never {
          throw Error('private wait');
        },
      },
    };
    expect(publicThreats(g, 0)[0]?.rack).toBeTruthy();
    expect(e.discard(g, random, true)).toEqual(previous.discard(g, random, true));
  });
  it('preserves an actual self draw and the unthreatened D decision', () => {
    const win = fixture('hi', 28, '11231');
    const original = previous.discard(win, random);
    expect(original.action.type).toBe('DECLARE_SELF_DRAW_HU');
    expect(e.discard(win, random)).toEqual(original);
    const quiet = fixture('');
    expect(e.discard(quiet, random, true)).toEqual(previous.discard(quiet, random, true));
  });
  it('skips the entire comparison at both budget boundaries', () => {
    for (const g of [fixture('hi', 7), fixture('hi', 50, '123456789abcde')]) {
      expect(e.discard(g, random, true)).toMatchObject({
        action: previous.discard(g, random).action,
        analysis: { reason: 'budget' },
      });
    }
  });
  it('uses one original decision and is invariant to debug and hidden permutations', () => {
    const g = fixture(),
      old = vi.fn(previous.discard),
      turn = extend({ ...previous, discard: old }),
      rng = vi.fn(random),
      control = vi.fn(random);
    previous.discard(g, control);
    const first = turn.discard(g, rng, true);
    expect(old).toHaveBeenCalledTimes(1);
    expect(rng.mock.calls).toEqual(control.mock.calls);
    g.wall.reverse();
    for (const i of [1, 2, 3]) {
      const p = g.players[i]!;
      g.players[i] = { ...p, hand: [...p.hand].reverse() };
    }
    expect(turn.discard(g, random).action).toEqual(first.action);
    expect(turn.discard(g, random, true).analysis).toEqual(first.analysis);
    expect(turn.reaction).toBe(previous.reaction);
  });
});
