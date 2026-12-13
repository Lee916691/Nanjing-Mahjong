import { describe, it, expect, vi } from 'vitest';
import { createGame, applyAction } from '../src/index.js';
import type { GameState, OrdinaryHandTile } from '../src/state.js';
import { createAiObservation } from '../src/ai/observation.js';
import { publicMouth } from '../src/ai/peng.js';
import { yuque142Turns } from '../src/ai/offense.js';
import { extend, minimal, compare } from '../src/ai/v15/b.js';
import { quote } from '../src/ai/v15/b-quote.js';
import { faceIndex } from '../src/ai/shanten.js';

const old = yuque142Turns(),
  b = extend(old),
  m = minimal(old);
const random = () => 0.5;
function fixture(shape = '1123w', locked = false, replay = false) {
  const g = createGame({ ruleSetId: 'nanjing-open' });
  const pool = [...g.wall];
  function take(id: string) {
    const i = pool.findIndex((t) => t.id === id);
    const t = pool.splice(i, 1)[0]!;
    if (i < 0 || t.category === 'flower') throw Error(id);
    return t;
  }
  const put = (seat: number, tile: OrdinaryHandTile, claimedByMeldId?: string) => {
    const p = g.players[seat]!;
    g.players[seat] = { ...p, discardPile: [...p.discardPile, { tile, claimedByMeldId }] };
  };
  const melds = (replay ? [8, 4] : [8, 4, 6]).map((r, i) => {
    const tiles = [1, 2, 3].map((c) => take(`tong-${r}-${c}`)),
      id = `meld-${i + 1}`,
      fromPlayerIndex = locked ? 1 : i + 1;
    put(fromPlayerIndex, tiles[2]!, id);
    return { type: 'peng' as const, tiles, id, fromPlayerIndex, claimedTileId: tiles[2]!.id };
  });
  const hand = [...shape].map((r, i) =>
    take(
      r === 'y'
        ? 'wan-9-1'
        : r === 'w'
          ? 'wan-6-1'
          : r === 'x'
            ? 'wan-5-1'
            : `tong-${r}-${shape.slice(0, i).split(r).length}`,
    ),
  );
  const flowers = pool.filter((t) => t.category === 'flower');
  g.players[0] = { ...g.players[0]!, melds, hand, flowers: flowers.splice(0, 4) };
  g.threeMouthState = g.threeMouthState.map((s, i) =>
    i === 0 ? publicMouth({ melds, playerIndex: 0 }) : s,
  );
  if (shape.startsWith('1123')) put(1, take('tong-1-3'));
  const top = replay ? ['wind-east-1', 'wind-west-1', 'wind-north-1', 'wan-6-1'].map(take) : [];
  const incoming = replay ? take('tong-6-3') : undefined;
  const ordinary = pool.filter((t) => t.category !== 'flower');
  const reserve = ordinary.filter((t) => /^(tong-[1249]|wan-6)-/.test(t.id));
  const rest = ordinary.filter((t) => !reserve.includes(t));
  for (const i of [1, 2, 3])
    g.players[i] = {
      ...g.players[i]!,
      hand: rest.splice(0, 13),
      flowers: flowers.splice(0, i === 3 ? 4 : 3),
    };
  if (incoming) g.players[3] = { ...g.players[3]!, hand: [...g.players[3]!.hand, incoming] };
  g.wall = [...top, ...reserve, ...rest.splice(0, 28 - reserve.length), ...flowers];
  rest.forEach((t, i) => put(i % 4, t));
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.currentPlayerIndex = replay ? 3 : 0;
  g.pendingAction = {
    type: 'discard',
    playerIndex: g.currentPlayerIndex,
    seat: g.players[g.currentPlayerIndex]!.seat,
  };
  if (!replay)
    g.selfDrawProvenance = { source: 'wall-head', tileId: hand.at(-1)!.id, playerIndex: 0 };
  return { ...g, nextMeldSequence: melds.length + 1 };
}
function resolve(g: GameState, peng = false) {
  for (const { playerIndex } of g.reactionWindow!.responderOrder)
    g = applyAction(g, {
      type: 'SUBMIT_REACTION',
      playerIndex,
      responseType: peng && playerIndex === 0 ? 'peng' : 'pass',
    });
  return applyAction(g, { type: 'RESOLVE_REACTION_WINDOW' });
}
describe('B final receipts', () => {
  it.each<[string, number, number | null, number]>([
    ['123w', 5, 135, 45],
    ['1123', 18, 360, 830],
    ['1123', 21, 360, 350],
    ['1223', 19, 360, 830],
    ['1239', 26, 360, 360],
    ['225w', 19, null, 830],
  ])('%s / %i', (shape, index, self, ron) => {
    const o = createAiObservation(fixture(shape));
    expect(quote(o, index).map((x) => x?.income ?? null)).toEqual([self, ron, ron, ron]);
  });
  it('locks one payer, blocks before own discard, clears after, skips dead faces', () => {
    const o = createAiObservation(fixture('225w', true));
    expect(quote(o, 19).slice(1)).toMatchObject(
      [600, 300, 300].map((income) => ({ income, payers: [1] })),
    );
    expect(quote({ ...o, wallCount: 0 }, 19)[0]).toBeNull();
    expect(quote({ ...o, passHu: true }, 19)).toEqual([null, null, null, null]);
    expect(
      quote({ ...o, knownCounts: o.knownCounts.map((n, i) => (i === 19 ? 4 : n)) }, 19),
    ).toEqual([null, null, null, null]);
    const g = fixture();
    g.players[0] = { ...g.players[0]!, passHu: true };
    expect(b.discard(g, random, true).analysis).toMatchObject({
      chosen: 'wan-6-1',
      rows: expect.arrayContaining([
        expect.objectContaining({
          tileId: 'wan-6-1',
          waits: expect.arrayContaining([
            expect.objectContaining({
              index: 18,
              sources: expect.arrayContaining([expect.objectContaining({ income: 830 })]),
            }),
          ]),
        }),
      ]),
    });
  });
  it('executes third peng then keeps two live pure outs', () => {
    let g = applyAction(fixture('112366x', false, true), {
      type: 'DISCARD_TILE',
      tileId: 'tong-6-3',
    });
    const { action, plan } = b.reaction(g, 0, random);
    expect(action).toMatchObject({ responseType: 'peng' });
    expect(plan).toEqual({ playerIndex: 0, claimedTileId: 'tong-6-3', tileId: 'wan-5-1' });
    g = resolve(g, true);
    const planned = b.discard(g, random, false, plan);
    expect(planned.action).toEqual({ type: 'DISCARD_TILE', tileId: 'wan-5-1' });
    g = resolve(applyAction(g, planned.action));
    for (const wind of ['east', 'west', 'north'] as const) {
      g = applyAction(g, { type: 'DRAW_TILE' });
      g = resolve(applyAction(g, { type: 'DISCARD_TILE', tileId: `wind-${wind}-1` }));
    }
    g = applyAction(g, { type: 'DRAW_TILE' });
    expect(g.wall.length).toBe(34);
    expect(old.discard(g, random).action).toMatchObject({
      tileId: expect.stringMatching(/^tong-1-/),
    });
    for (const turns of [m, b]) {
      const pick = turns.discard(g, random);
      expect(pick.action).toEqual({ type: 'DISCARD_TILE', tileId: 'wan-6-1' });
      expect(applyAction(g, pick.action)).not.toBe(g);
    }
  });
  it('takes wider small win against a single low-offer pure out', () => {
    const g = fixture('1239w');
    const p = g.players[1]!;
    const extra = g.wall.filter(
      (t): t is OrdinaryHandTile => t.id === 'tong-9-2' || t.id === 'tong-9-3',
    );
    g.wall = g.wall.filter((t) => !extra.some((x) => x.id === t.id));
    g.players[1] = { ...p, discardPile: [...p.discardPile, ...extra.map((tile) => ({ tile }))] };
    expect(m.discard(g, random).action).toMatchObject({ tileId: 'wan-6-1' });
    expect(b.discard(g, random).action).toMatchObject({ tileId: 'tong-9-1' });
  });
  it('uses one original call, is order and hidden invariant, skips budgets', () => {
    const g = fixture(),
      discard = vi.fn(old.discard),
      wrapped = extend({ ...old, discard });
    const pick = wrapped.discard(g, random);
    expect(discard).toHaveBeenCalledTimes(1);
    g.wall.reverse();
    g.players[2] = { ...g.players[2]!, hand: [...g.players[2]!.hand].reverse() };
    expect(b.discard(g, random, true).action).toEqual(pick.action);
    const o = createAiObservation(g),
      id = o.hand.find((t) => faceIndex(t) === 18)!.id;
    expect(compare({ ...o, legalDiscards: [...o.legalDiscards].reverse() }, id).chosen).toBe(
      'wan-6-1',
    );
    expect(compare({ ...o, wallCount: 0 }, id)).toMatchObject({ chosen: id, reason: 'wall' });
    const many = createGame()
      .wall.filter((t) => t.category !== 'flower')
      .filter((t, i, a) => a.findIndex((x) => faceIndex(x) === faceIndex(t)) === i);
    const all = many.slice(12, 26);
    expect(compare({ ...o, melds: [], hand: all, legalDiscards: all }, all[0]!.id).reason).toBe(
      'budget',
    );
  });
  it('quotes locked concealed fourth and retains self draw during pass-hu', () => {
    const o = createAiObservation(fixture('222w', true));
    expect(quote({ ...o, wallCount: 0 }, 19)[0]).toBeNull();
    expect(quote({ ...o, passHu: true }, 19)).toEqual([
      expect.objectContaining({ kind: 'mouth-special', payers: [1] }),
      null,
      null,
      null,
    ]);
    const natural = createAiObservation(fixture('222w'));
    expect(quote(natural, 5)[1]).toMatchObject({ kind: 'natural', payers: [1] });
  });
  it('includes ordinary closed ready hands, but not a forced single discard', () => {
    const o = createAiObservation(fixture());
    const hand = [...o.hand, ...o.melds.flatMap((m) => m.tiles)];
    const closed = { ...o, hand, legalDiscards: hand, melds: [], allMelds: [] };
    expect(compare(closed, 'tong-1-1')).toMatchObject({ chosen: 'wan-6-1', reason: 'receipts' });
    expect(compare({ ...closed, legalDiscards: [hand[1]!] }, hand[1]!.id)).toMatchObject({
      chosen: hand[1]!.id,
      reason: 'single',
    });
  });
  it('cannot inspect hidden tiles, and leaves an active package decision unchanged', () => {
    const g = fixture(),
      base = old.discard(g, random);
    const guarded = extend({ ...old, discard: () => base });
    function guard<T>(items: T[]) {
      return new Proxy(items, {
        get(target, key) {
          if (key !== 'length') throw Error('hidden');
          return target.length;
        },
      });
    }
    g.wall = guard(g.wall);
    for (const i of [1, 2, 3]) {
      const p = g.players[i]!;
      g.players[i] = { ...p, hand: guard([...p.hand]) };
    }
    expect(guarded.discard(g, random).action).toMatchObject({ tileId: 'wan-6-1' });
    g.gangPackage = {
      status: 'active',
      payerPlayerIndex: 1,
      beneficiaryPlayerIndex: 0,
      source: 'ming-gang',
      establishedByMeldId: 'meld-1',
    };
    expect(guarded.discard(g, random)).toBe(base);
  });
  it('compares a special-only pair even without natural tenpai and stops at exhaustion', () => {
    const o = createAiObservation(fixture('225wy'));
    const baseline = 'tong-2-1';
    const live = compare(o, baseline);
    expect(live.chosen).not.toMatch(/^tong-2-/);
    expect(live).toMatchObject({
      reason: 'receipts',
      rows: expect.arrayContaining([
        expect.objectContaining({
          natural: false,
          waits: expect.arrayContaining([expect.objectContaining({ index: 19, unknown: 2 })]),
        }),
      ]),
    });
    const dead = { ...o, knownCounts: o.knownCounts.map((n, i) => (i === 19 ? 4 : n)) };
    expect(compare(dead, baseline).chosen).toBe(baseline);
  });
  it('does not replace a legal win or a public defense', () => {
    const win = fixture('12232');
    for (const turns of [b, m])
      expect(turns.discard(win, random).action.type).toBe('DECLARE_SELF_DRAW_HU');
    const g = fixture();
    const base = old.discard(g, random);
    const defender = extend({ ...old, discard: () => base });
    const other = g.players[1]!;
    const melds = [0, 4, 8].map((start) => {
      const tiles = other.hand.slice(start, start + 3);
      expect(new Set(tiles.map(faceIndex)).size).toBe(1);
      return {
        type: 'peng' as const,
        id: `opponent-${start}`,
        tiles,
        fromPlayerIndex: 0,
        claimedTileId: tiles[0]!.id,
      };
    });
    g.players[1] = {
      ...other,
      melds,
      hand: other.hand.filter((t) => !melds.some((m) => m.tiles.includes(t))),
    };
    expect(defender.discard(g, random)).toBe(base);
  });
});
