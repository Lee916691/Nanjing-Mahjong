import { describe, expect, it } from 'vitest';
import {
  createAiObservation,
  createGame,
  createNanjingMahjongDeck,
  evaluateDiscards,
} from '../src/index.js';
import { assessAttack, improvement, selectAttack } from '../src/ai/attack.js';
import type { OrdinaryHandTile } from '../src/index.js';
import { attackExclusions, attackTurns } from '../src/ai/attack-turns.js';
import { balancedTurns } from '../src/ai/balanced-defense.js';
import { standingShape } from '../src/ai/discard.js';
import { projectOrdinaryDraw } from '../src/ai/peng.js';
import { faceIndex } from '../src/ai/shanten.js';

function observation(pattern: string) {
  const g = createGame();
  const deck = createNanjingMahjongDeck();
  const hand: OrdinaryHandTile[] = [];
  for (const [i, group] of pattern.split('/').entries())
    for (const r of group) {
      const face =
        i === 3 ? 'wind-' + (r === '1' ? 'east' : 'north') : ['wan', 'tiao', 'tong'][i] + '-' + r;
      hand.push(
        deck.find(
          (t) => t.id.startsWith(face + '-') && !hand.includes(t as OrdinaryHandTile),
        ) as OrdinaryHandTile,
      );
    }
  g.players[0] = { ...g.players[0]!, hand };
  return { ...createAiObservation(g), legalDiscards: hand };
}
const metric = (rank: number, E: number, Q: number, M = 0) => ({
  rank,
  E,
  Q,
  Qdiscard: Q,
  C: 1,
  Cdiscard: 1,
  M,
});
describe('V1.4 offline ordinary attack', () => {
  it('uses strict exchanges, source-specific coverage, windows and the original order', () => {
    const a = metric(0, 24, 3),
      b = metric(1, 22, 7);
    for (const [n, w, winner] of [
      [4, 2, 0],
      [5, 2, 0],
      [7, 2, 0],
      [8, 2, 1],
      [9, 0, 0],
    ])
      expect(selectAttack([b, a], n!, w!)).toBe(winner);
    for (const loss of [0, 2, 3, 4, 5])
      expect(selectAttack([a, metric(1, 24 - loss, 10)], 10, 4)).toBe(loss <= 4 ? 1 : 0);
    expect(selectAttack([a, { ...b, C: 0.9 }], 9, 2)).toBe(0);
    expect(selectAttack([a, { ...b, Qdiscard: 9, Cdiscard: 0.9 }], 7, 2)).toBe(0);
    expect(selectAttack([a, { ...b, Qdiscard: 9 }], 7, 2)).toBe(1);
    expect(selectAttack([metric(2, 0, 0)], 10, 4)).toBe(0);
    expect(selectAttack([metric(2, 12, 0)], 10, 4)).toBe(0);
    expect(selectAttack([metric(0, 24, 1 / 3), metric(1, 21, 10 / 3)], 10, 4)).toBe(0);
    const pair = [metric(0, 10, 4.1), metric(1, 10, 4, 0.4)];
    expect(selectAttack(pair, 9, 0, 0.5)).toBe(1);
    expect(selectAttack(pair, 8, 0, 0.5)).toBe(0);
    expect(selectAttack(pair, 9, 0, 0)).toBe(0);
  });
  it('reproduces dealer nine bamboo / north including conditional income; caps never truncate', () => {
    const o = observation('123567/5889/456/4');
    const ranked = evaluateDiscards(o);
    expect(ranked[0]!.tileId).toBe('tiao-9-1');
    const run = assessAttack(o, ranked[0]!.tileId);
    const a = run(0, { details: true });
    expect(a.chosen).toBe('wind-north-1');
    for (const [tileId, Q, income] of [
      ['tiao-9-1', 5.25, 304.19],
      ['wind-north-1', 5.58, 302.87],
    ] as const) {
      const c = a.candidates!.find((v) => v.tileId === tileId)!;
      expect(c.standard).toBe(1);
      expect(c.E).toBe(24);
      const waits = c.branches!.flatMap((b) => b.waits).filter((w) => w.discard && w.unknown);
      expect(waits.length).toBeGreaterThan(0);
      expect(
        waits.every(
          (w) => w.payers.length === 3 && w.payers.every((p) => p.seat !== o.playerIndex),
        ),
      ).toBe(true);
      expect(c.C).toBe(1);
      expect(c.Q).toBeCloseTo(Q, 2);
      expect(c.selfIncome).toBeCloseTo(income, 2);
    }
    expect(run(0, { maxFaces: 1 })).toMatchObject({ chosen: 'tiao-9-1', reason: 'face-budget' });
    expect(run(0, { maxBranches: 1 })).toMatchObject({ chosen: 'tiao-9-1', reason: 'eq-budget' });
    expect(run(0, { lambda: 0, maxImprovement: 0 }).chosen).toBe(a.chosen);
    expect(run(0, { lambda: 0.5, maxImprovement: 0 }).reason).toBe('improvement-budget');
    expect(
      assessAttack(o, ranked[0]!.tileId)(0, { reverse: true, reuseProfiles: false }).chosen,
    ).toBe(a.chosen);
  });
  it('counts three dots as a future gain of four, not immediate progress', () => {
    const o = observation('123789/1255/46/1');
    const index = faceIndex(o.hand.find((t) => t.id === 'tong-4-1')!) - 1;
    const r = improvement(o, new Set([11, 22]));
    expect(r.branches.find((b) => b.index === index)).toMatchObject({ unknown: 4, gain: 4 });
    expect(r.U).toBe(124 - 13);
  });
});

it('replaces only an ordinary attack in the full offline turn adapter', () => {
  const g = createGame(),
    o = observation('123567/5889/456/4');
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: 'east' };
  g.players[0] = { ...g.players[0]!, hand: [...o.hand] };
  const policy = attackTurns(0);
  expect(policy.reaction).toBe(balancedTurns.reaction);
  for (const source of [
    'initial-dealer',
    'wall-head',
    'an-gang-tail',
    'ming-gang-tail',
    'bu-gang-tail',
    'flower-replacement',
  ] as const) {
    g.selfDrawProvenance =
      source === 'flower-replacement'
        ? {
            source,
            playerIndex: 0,
            tileId: 'wind-north-1',
            formedFlowerKongDuringReplacement: false,
          }
        : { source, playerIndex: 0, tileId: 'wind-north-1' };
    const decision = policy.discard(g);
    if (source === 'initial-dealer' || source === 'wall-head')
      expect(decision.action).toEqual({ type: 'DISCARD_TILE', tileId: 'wind-north-1' });
    else expect(decision).toEqual(balancedTurns.discard(g));
  }
  g.selfDrawProvenance = undefined;
  expect(policy.discard(g)).toEqual(balancedTurns.discard(g));
});

it('counts the live union once and consumes the last unknown entity on a projection', () => {
  const o = observation('12355/456/78/');
  const tiles = observation('///111').hand;
  const meld = {
    type: 'peng' as const,
    id: 'east',
    fromPlayerIndex: 1,
    claimedTileId: tiles[0]!.id,
    tiles,
  };
  const flowers = createNanjingMahjongDeck().filter((t) => t.category === 'flower');
  const knownCounts = [...o.knownCounts];
  knownCounts[27] = 3;
  const open = { ...o, knownCounts, melds: [meld], allMelds: [meld], flowers: flowers.slice(0, 3) };
  expect(standingShape(open)).toMatchObject({ shanten: 0, legalUnknown: 0 });
  const live = standingShape({ ...open, flowers: flowers.slice(0, 4) });
  expect(live.legalUnknown).toBe(8);
  for (const waits of [live.legalWaits, live.discardWaits])
    expect(waits.map((w) => w.unknown)).toEqual([4, 4]);
  knownCounts[23] = 3;
  const projected = projectOrdinaryDraw(open, 23);
  expect(projected.knownCounts[23]).toBe(4);
  expect(open.knownCounts[23]).toBe(3);
  const after = standingShape({
    ...open,
    knownCounts: projected.knownCounts,
    flowers: flowers.slice(0, 4),
  });
  expect(after.legalUnknown).toBe(4);
  expect(after.legalWaits.find((w) => w.index === 23)?.unknown).toBe(0);
});

it('weights same-distance gains by all unknown ordinary entities, not just opportunity mass', () => {
  const o = observation('123789/1255/46/1');
  // Only three dots can improve on this distribution. Shift two copies to a dead improvement route.
  const known = Array<number>(31).fill(4);
  known[20] = 0;
  known[19] = 0;
  known[11] = 0;
  known[22] = 0;
  known[30] = 3;
  const effective = new Set([11, 22]);
  const a = improvement({ ...o, knownCounts: known }, effective);
  const half = [...known];
  half[20] = 2;
  half[30] = 1;
  const b = improvement({ ...o, knownCounts: half }, effective);
  expect(b.U).toBe(a.U);
  expect(a.M).toBeGreaterThan(0);
  expect(b.M).toBeCloseTo(a.M / 2);
  expect(improvement({ ...o, knownCounts: Array(31).fill(4) }, effective)).toMatchObject({
    U: 0,
    M: 0,
    conditionalGain: null,
  });
});

it('keeps the actual baseline entity for a public threat, and ignores hidden wall order', () => {
  const g = createGame();
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: 'east' };
  const hand = observation('123567/5889/456/4').hand;
  g.players[0] = { ...g.players[0]!, hand: [...hand] };
  g.selfDrawProvenance = { playerIndex: 0, tileId: 'wind-north-1', source: 'wall-head' };
  const take = () => attackTurns(2).discard(g, () => 0, true);
  const originally = take();
  g.wall = [...g.wall].reverse();
  expect(take()).toEqual(originally);
  expect(attackExclusions(g, true)).toEqual(['peng-plan']);
  const melds = ['111', '444'].map((p, i) => {
    const tiles = observation('///' + p).hand;
    return {
      id: 'mouth-' + i,
      type: 'peng' as const,
      tiles,
      fromPlayerIndex: 0,
      claimedTileId: tiles[0]!.id,
    };
  });
  // North is held locally: represent the opponent's public pung with the other three entities.
  const north = melds[1]!;
  const copies = createNanjingMahjongDeck().filter(
    (t): t is OrdinaryHandTile => t.category === 'wind' && t.wind === 'north' && t.copy !== 1,
  );
  melds[1] = { ...north, tiles: copies, claimedTileId: copies[0]!.id };
  g.players[1] = { ...g.players[1]!, melds };
  expect(attackExclusions(g, false)).toContain('defense');
  expect(take()).toEqual(balancedTurns.discard(g, () => 0, true));
  g.diHuDeclarations = {
    status: 'closed',
    declarations: [{ playerIndex: 0, winningTileFaces: [] }],
  };
  expect(attackExclusions(g, false)).toEqual(['di-hu', 'defense']);
  g.players[1] = { ...g.players[1]!, melds: [] };
  expect(take().action).toEqual({ type: 'DISCARD_TILE', tileId: 'wind-north-1' });
  expect(take()).toEqual(balancedTurns.discard(g, () => 0, true));
});
