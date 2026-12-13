import { describe, it, expect, vi } from 'vitest';
import {
  createGame,
  applyAction,
  getAvailableBuGangs,
  type GameState,
  type OrdinaryHandTile,
} from '../src/index.js';
import { publicMouth } from '../src/ai/peng.js';
import { yuque142Turns } from '../src/ai/offense.js';
import { extend as b } from '../src/ai/v15/b.js';
import { extend as c } from '../src/ai/v15/c.js';
import { extend, evaluateClaims } from '../src/ai/v15/d.js';
import { createAiObservation } from '../src/ai/observation.js';
import { projectedPengObservation } from '../src/ai/kong.js';
const old = c(b(yuque142Turns())),
  d = extend(old),
  rng = () => 0.5;
function table(
  shape: string,
  groups = '84',
  sources = [1, 2, 3],
  incoming = '',
  rob = false,
  threat = false,
) {
  const g = createGame({ ruleSetId: 'nanjing-open' }),
    pool = [...g.wall];
  function take(r: string) {
    const prefix =
      r === 'x'
        ? 'wan-5'
        : r === 'w'
          ? 'wan-6'
          : r === 'y'
            ? 'wan-9'
            : r.length > 1
              ? r
              : `tong-${r}`;
    const i = pool.findIndex((t) => t.id.startsWith(prefix + '-'));
    const t = pool.splice(i, 1)[0]!;
    if (i < 0 || t.category === 'flower') throw Error(prefix);
    return t;
  }
  function put(i: number, tile: OrdinaryHandTile, claimedByMeldId?: string) {
    const p = g.players[i]!;
    g.players[i] = { ...p, discardPile: [...p.discardPile, { tile, claimedByMeldId }] };
  }
  const melds = [...groups].map((r, i) => {
    const tiles = [take(r), take(r), take(r)],
      id = `meld-${i + 1}`,
      fromPlayerIndex = sources[i]!;
    put(fromPlayerIndex, tiles[2]!, id);
    return { id, type: 'peng' as const, tiles, fromPlayerIndex, claimedTileId: tiles[2]!.id };
  });
  const hand = [...shape].map(take),
    last = hand.at(-1)!,
    flowers = pool.filter((t) => t.category === 'flower');
  g.players[0] = {
    ...g.players[0]!,
    hand,
    melds,
    flowers: flowers.splice(0, 4),
    buGangDrawProvenance: melds
      .filter((m) => m.tiles[0]!.id.slice(0, -1) === last.id.slice(0, -1))
      .map((m) => ({ targetMeldId: m.id, tileId: last.id })),
  };
  g.threeMouthState = g.threeMouthState.map((m, i) =>
    i === 0 ? publicMouth({ playerIndex: 0, melds }) : m,
  );
  const claim = incoming ? take(incoming) : undefined;
  if (shape.startsWith('1123')) put(1, take('1'));
  const top = shape === '112366x' ? ['wind-east', 'wind-west', 'wind-north', 'w'].map(take) : [];
  const waiting = rob
    ? [
        '2',
        '3',
        'wan-1',
        'wan-2',
        'wan-3',
        'wan-4',
        'wan-5',
        'wan-6',
        'tiao-1',
        'tiao-2',
        'tiao-3',
        'wind-east',
        'wind-east',
      ].map(take)
    : [];
  if (threat) {
    const exposed = ['7', '9'].map((r, i) => {
      const tiles = [take(r), take(r), take(r)],
        id = `meld-${melds.length + i + 1}`;
      put(0, tiles[2]!, id);
      return { id, type: 'peng' as const, tiles, fromPlayerIndex: 0, claimedTileId: tiles[2]!.id };
    });
    g.players[1] = { ...g.players[1]!, melds: exposed };
    g.threeMouthState = g.threeMouthState.map((m, i) =>
      i === 1 ? publicMouth({ playerIndex: 1, melds: exposed }) : m,
    );
  }
  const rest = pool
    .filter((t) => t.category !== 'flower')
    .sort((a, b) => Number(a.id.startsWith('tiao')) - Number(b.id.startsWith('tiao')));
  for (const i of [1, 2, 3])
    g.players[i] = {
      ...g.players[i]!,
      hand: [
        ...(rob && i === 1 ? waiting : rest.splice(0, 13 - 3 * g.players[i]!.melds.length)),
        ...(claim && i === 3 ? [claim] : []),
      ],
      flowers: flowers.splice(0, i === 3 ? 4 : 3),
    };
  g.wall = [...top, ...rest.splice(0, 32), ...flowers];
  rest.forEach((t, i) => put(i % 4, t));
  const playerIndex = claim ? 3 : 0;
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.currentPlayerIndex = playerIndex;
  g.pendingAction = { type: 'discard', playerIndex, seat: g.players[playerIndex]!.seat };
  g.selfDrawProvenance = { playerIndex, tileId: (claim ?? last).id, source: 'wall-head' };
  const state = { ...g, nextMeldSequence: melds.length + g.players[1]!.melds.length + 1 };
  return claim ? applyAction(state, { type: 'DISCARD_TILE', tileId: claim.id }) : state;
}
function resolve(g: GameState, choice: 'peng' | 'hu' | 'pass' = 'pass', seat = 0) {
  for (const { playerIndex } of g.reactionWindow!.responderOrder)
    g = applyAction(g, {
      type: 'SUBMIT_REACTION',
      playerIndex,
      responseType: playerIndex === seat ? choice : 'pass',
    });
  return applyAction(g, { type: 'RESOLVE_REACTION_WINDOW' });
}
const offer = (shape: string, sources = [1, 2]) => table(shape, '84', sources, '6');
describe('D public claim comparison', () => {
  it('binds only the awarded third peng; continues on next draw', () => {
    let g = offer('112366x');
    const pick = d.reaction(g, 0, rng, true);
    expect(pick.plan).toEqual({ playerIndex: 0, claimedTileId: 'tong-6-3', tileId: 'wan-5-1' });
    const passed = applyAction(resolve(g), { type: 'DRAW_TILE' });
    expect(d.discard(passed, rng, true, pick.plan).analysis).not.toMatchObject({
      matchesPlan: true,
    });
    g = resolve(g, 'peng');
    expect(
      d.discard(g, rng, true, { ...pick.plan!, claimedTileId: 'tong-6-2' }).analysis,
    ).not.toMatchObject({ matchesPlan: true });
    const first = d.discard(g, rng, true, pick.plan);
    expect(first.analysis).toMatchObject({ matchesPlan: true });
    g = resolve(applyAction(g, first.action));
    for (const wind of ['east', 'west', 'north'])
      g = resolve(
        applyAction(applyAction(g, { type: 'DRAW_TILE' }), {
          type: 'DISCARD_TILE',
          tileId: `wind-${wind}-1`,
        }),
      );
    expect(d.discard(applyAction(g, { type: 'DRAW_TILE' }), rng).action).toMatchObject({
      tileId: 'wan-6-1',
    });
  });
  it.each([
    [3, 'active'],
    [1, 'invalid'],
  ] as const)('quotes third source %i', (source, status) => {
    const g = offer('225w66x', [source, source]);
    const after = projectedPengObservation(g, 0);
    expect(publicMouth(after).status).toBe(status);
    expect(d.reaction(g, 0, rng, true).analysis).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({
          mouth: status,
          value: expect.any(Number),
          waits: expect.arrayContaining([
            expect.objectContaining({
              index: 19,
              unknown: 2,
              sources: expect.arrayContaining([
                expect.objectContaining({
                  kind: status === 'active' ? 'mouth-special' : 'pure-special',
                  income: status === 'active' ? 600 : 830,
                }),
              ]),
            }),
          ]),
        }),
      ]),
    });
  });
  it('protects special hu instead of a fourth meld', () => {
    const g = table('222w', '846', [1, 2, 3], '2');
    const pick = d.reaction(g, 0, rng);
    expect(pick.action).toMatchObject({ responseType: 'hu' });
    expect(pick.plan).toBeUndefined();
    const won = resolve(g, 'hu');
    expect(won.result).toBeDefined();
    expect(won.wall).toEqual(g.wall);
    expect(won.players[0]!.melds).toHaveLength(3);
    expect(won.pendingScoringEvents.some((e) => e.type === 'ming-gang-created')).toBe(false);
  });
  it('retains no-op and budget boundaries', () => {
    const g = offer('112366x');
    const short = { ...g, wall: g.wall.slice(0, 10) };
    expect(d.reaction(short, 0, rng)).toEqual(old.reaction(short, 0, rng));
    const o = createAiObservation(table('111123456789xw', '', []));
    expect(
      evaluateClaims(o, {
        baseline: 'an-gang',
        kong: { kind: 'an-gang', index: 18, forecast: { net: 30, wins: 0 } },
      }).reason,
    ).toBe('budget');
  });
  it('compares ming with peng and pass and accounts for an-gang', () => {
    const g = offer('1123666');
    expect(d.reaction(g, 0, rng, true).analysis).toMatchObject({
      rows: expect.arrayContaining([expect.objectContaining({ kind: 'ming-gang' })]),
    });
    const a = table('11236666', '84', [1, 1]);
    expect(d.discard(a, rng, true).analysis).toMatchObject({
      rows: expect.arrayContaining([expect.objectContaining({ kind: 'an-gang', mouth: 'active' })]),
    });
  });
  it('models successful upgrade and a mutually exclusive robbery', () => {
    const g = table('12355678994', '4', [2], '', true);
    expect(getAvailableBuGangs(g, 0)).toHaveLength(1);
    expect(old.discard(g, rng).action.type).toBe('DECLARE_BU_GANG');
    expect(d.discard(g, rng).action).toEqual({ type: 'DISCARD_TILE', tileId: 'tong-5-1' });
    expect(d.discard(g, rng, true).analysis).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({
          kind: 'bu-gang',
          closed: true,
          rob: 0.12,
          mouth: 'tracking',
        }),
      ]),
    });
    const declared = applyAction(g, { type: 'DECLARE_BU_GANG', meldId: 'meld-1', playerIndex: 0 });
    const won = resolve(declared, 'hu', 1);
    expect(won.result?.type).toBe('win');
    expect(won.players[0]!.melds[0]!.type).toBe('peng');
    expect(won.wall).toEqual(g.wall);
    expect(won.pendingScoringEvents.some((e) => e.type === 'bu-gang-created')).toBe(false);
    const success = resolve(declared);
    expect(success.players[0]!.melds[0]!.type).toBe('bu-gang');
    expect(success.players[0]!.flowers.length).toBeGreaterThan(4);
    expect(success.threeMouthState[0]).toEqual(g.threeMouthState[0]);
    expect(success.pendingScoringEvents.filter((e) => e.type === 'bu-gang-created')).toHaveLength(
      1,
    );
    expect(success.wall.length).toBe(g.wall.length - 7);
    const tail = d.discard(success, rng, true);
    expect(tail.fallback).toBeUndefined();
    expect(applyAction(success, tail.action)).not.toBe(success);
  });
  it('revalues actual tail and flower discard without consuming random or hidden information', () => {
    const g = table('1123w', '846');
    const random = vi.fn(rng);
    for (const source of ['an-gang-tail', 'flower-replacement'] as const) {
      g.selfDrawProvenance = {
        source,
        formedFlowerKongDuringReplacement: false,
        playerIndex: 0,
        tileId: 'wan-6-1',
      };
      expect(old.discard(g, rng).action).toMatchObject({ tileId: 'tong-1-1' });
      const pick = d.discard(g, random, true);
      expect(pick.action).toMatchObject({ tileId: 'wan-6-1' });
      expect(d.discard({ ...g, wall: [...g.wall].reverse() }, random).action).toEqual(pick.action);
    }
    expect(random).not.toHaveBeenCalled();
  });
  it('passes to keep a live two-sided wait instead of calling', () => {
    const g = offer('123x66w');
    expect(old.reaction(g, 0, rng).action).toMatchObject({ responseType: 'peng' });
    const pick = d.reaction(g, 0, rng, true);
    expect(pick.action).toMatchObject({ responseType: 'pass' });
    expect(pick.plan).toBeUndefined();
    expect(pick.analysis).toMatchObject({
      baseline: 'peng',
      chosen: 'pass',
      reason: 'claim-receipts',
    });
  });
  it('changes the third peng plan and uses the exact new legal entity', () => {
    const g = offer('113566x');
    expect(old.reaction(g, 0, rng).plan?.tileId).toBe('tong-5-1');
    const pick = d.reaction(g, 0, rng);
    expect(pick.plan?.tileId).toBe('wan-5-1');
    const next = resolve(g, 'peng');
    expect(d.discard(next, rng, true, pick.plan)).toMatchObject({
      action: { tileId: 'wan-5-1' },
      analysis: { matchesPlan: true },
    });
  });
  it('switches ming to peng, not on an intact anchor; ignores private permutations', () => {
    const g = offer('2235666');
    expect(old.reaction(g, 0, rng).action).toMatchObject({ responseType: 'ming-gang' });
    const random = vi.fn(rng),
      debug = d.reaction(g, 0, random, true);
    expect(debug.action).toMatchObject({ responseType: 'peng' });
    expect(debug.plan?.tileId).toBe('tong-3-1');
    const changed = {
      ...g,
      wall: [...g.wall].reverse(),
      players: g.players.map((p, i) => (i ? { ...p, hand: [...p.hand].reverse() } : p)),
    };
    const [first, second] = [changed.players[1]!, changed.players[2]!];
    changed.players[1] = { ...first, hand: second.hand };
    changed.players[2] = { ...second, hand: first.hand };
    const pick = d.reaction(changed, 0, random);
    expect(pick.action).toEqual(debug.action);
    expect(pick.plan).toEqual(debug.plan);
    expect(random).not.toHaveBeenCalled();
    expect(d.discard(resolve(g, 'peng'), rng, true, pick.plan).analysis).toMatchObject({
      matchesPlan: true,
    });
    expect(d.reaction(offer('1123666'), 0, rng).action).toMatchObject({
      responseType: 'ming-gang',
    });
  });
  it('keeps a profitable upgrade and does not replace self draw', () => {
    expect(d.discard(table('11199924'), rng).action).toMatchObject({ type: 'DECLARE_BU_GANG' });
    expect(d.discard(table('11235674'), rng).action.type).toBe('DECLARE_SELF_DRAW_HU');
  });
  it('does not partially compare a broad replacement hand', () => {
    const g = table('111123456789xw', '', []);
    g.selfDrawProvenance = {
      playerIndex: 0,
      tileId: 'wan-6-1',
      source: 'flower-replacement',
      formedFlowerKongDuringReplacement: false,
    };
    const before = old.discard(g, rng);
    expect(d.discard(g, rng).action).toEqual(before.action);
    expect(d.discard(g, rng, true).analysis).toMatchObject({ reason: 'budget' });
  });
  it('preserves the public package defense', () => {
    const g = table('123x66w', '84', [1, 2], '6', false, true);
    expect(d.reaction(g, 0, rng)).toEqual(old.reaction(g, 0, rng));
  });
});
