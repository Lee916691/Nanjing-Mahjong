import { describe, expect, it } from 'vitest';
import { createAiObservation, createGame, createNanjingMahjongDeck } from '../src/index.js';
import type { OrdinaryHandTile } from '../src/index.js';
import { choose142, twoDrawAdvances } from '../src/ai/offense-142.js';
import { projectOrdinaryDraw } from '../src/ai/peng.js';
import { improvement } from '../src/ai/attack.js';
import { balancedTurns } from '../src/ai/balanced-defense.js';
import { offenseDiscard, offenseTurns } from '../src/ai/offense.js';
import { targetMass } from '../src/ai/offense-mass.js';
import { countFaces, faceIndex } from '../src/ai/shanten.js';
import { evaluateDiscards } from '../src/ai/discard.js';

function game(pattern: string) {
  const g = createGame();
  const deck = createNanjingMahjongDeck(),
    hand: OrdinaryHandTile[] = [];
  for (const [i, ranks] of pattern.split('/').entries())
    for (const rank of ranks) {
      const prefix =
        i === 3
          ? 'wind-' + ['east', 'south', 'west', 'north'][+rank - 1]
          : ['wan', 'tiao', 'tong'][i] + '-' + rank;
      hand.push(
        deck.find(
          (t): t is OrdinaryHandTile =>
            t.category !== 'flower' && t.id.startsWith(prefix + '-') && !hand.includes(t),
        )!,
      );
    }
  g.players[0] = { ...g.players[0]!, hand };
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: 'east' };
  g.selfDrawProvenance = { playerIndex: 0, tileId: hand.at(-1)!.id, source: 'wall-head' };
  return g;
}

describe('offline attack only', () => {
  it('uses only reachable ordinary completions, including two pairs in four copies', () => {
    const o = createAiObservation(game('112233/4455/667/'));
    const counts = countFaces(o.hand),
      known = Array<number>(31).fill(4);
    const i = faceIndex(o.hand.at(-1)!);
    const f = (n: number) => {
      known[i] = n;
      return targetMass(counts, known, 0, 0.1);
    };
    expect(f(4)).toBe(0);
    expect(f(1)).toBeGreaterThan(f(2));
    const k = countFaces(createAiObservation(game('111122/3344/556/')).hand);
    expect(
      targetMass(
        k,
        known.map((_, j) => (j === 23 ? 3 : 4)),
        0,
        0.1,
      ),
    ).toBeGreaterThan(0);
  });
  it.each(['A', 'B', 'C', 'D'] as const)(
    'never breaks a live wait; returns an actual legal entity (%s)',
    (arm) => {
      const o = createAiObservation(game('123456/234/5567/1'));
      const rows = evaluateDiscards(o),
        choice = offenseDiscard(o, [], arm);
      expect(rows.find((r) => r.tileId === choice)?.legalUnknown).toBeGreaterThan(0);
      expect(o.legalDiscards.some((t) => t.id === choice)).toBe(true);
    },
  );
  it.each(['A', 'B', 'C', 'D', 'T', 'S', 'TS'] as const)(
    'keeps reaction and excluded discard paths identical (%s)',
    (arm) => {
      const g = game('123567/5889/456/4'),
        turns = offenseTurns(arm);
      expect(turns.reaction).toBe(balancedTurns.reaction);
      g.globalRacks = {
        1: { active: true, tile: g.players[0]!.hand[0]!, wait: g.players[0]!.hand[0]! },
      };
      expect(turns.discard(g, () => 0, true)).toEqual(balancedTurns.discard(g, () => 0, true));
      g.globalRacks = undefined;
      g.selfDrawProvenance = undefined;
      expect(turns.discard(g, () => 0, true)).toEqual(balancedTurns.discard(g, () => 0, true));
    },
  );
});

it('trades one unseen copy for a legal seven-pairs wait in development seed 15120000', () => {
  const g = game('33445//233334466/');
  const deck = createNanjingMahjongDeck();
  const o = {
    ...createAiObservation(g),
    dealerIndex: 2,
    flowers: deck.filter((t) => t.category === 'flower').slice(0, 4),
    visibleFlowers: 20,
    wallCount: 21,
    knownCounts: [
      1, 2, 2, 2, 3, 0, 1, 1, 3, 2, 3, 2, 2, 3, 1, 1, 3, 2, 0, 2, 4, 3, 2, 4, 2, 0, 3, 0, 4, 4, 2,
    ],
  };
  const rows = evaluateDiscards(o),
    old = rows[0]!;
  expect(old.tileId).toMatch(/^tong-4-/);
  expect(old.legalUnknown).toBe(3);
  for (const arm of ['A', 'B', 'C', 'D'] as const) {
    const next = rows.find((c) => c.tileId === offenseDiscard(o, [], arm))!;
    expect(next.tileId).toMatch(/^wan-5-/);
    expect(next.legalUnknown).toBe(2);
    expect(next.discardWaits.filter((w) => w.unknown)).toMatchObject([
      { index: 19, unknown: 2, patterns: expect.arrayContaining(['men-qing', 'seven-pairs']) },
    ]);
  }
});
it('keeps the V1.3.1 entity for an existing peng plan, not its own fresh ranking', () => {
  const g = game('123567/5889/4/'),
    meldTiles = game('///111').players[0]!.hand;
  g.players[0] = {
    ...g.players[0]!,
    melds: [
      {
        id: 'p',
        type: 'peng',
        tiles: meldTiles,
        claimedTileId: meldTiles[0]!.id,
        fromPlayerIndex: 2,
      },
    ],
  };
  g.selfDrawProvenance = undefined;
  const plan = {
    playerIndex: 0,
    claimedTileId: meldTiles[0]!.id,
    tileId: g.players[0]!.hand.at(-1)!.id,
  };
  const old = balancedTurns.discard(g, () => 0, true, plan);
  expect(old.action).toEqual({ type: 'DISCARD_TILE', tileId: plan.tileId });
  for (const arm of ['A', 'C', 'D1', 'D'] as const)
    expect(offenseTurns(arm).discard(g, () => 0, true, plan)).toEqual(old);
});
it.each(['A', 'B', 'C', 'D'] as const)(
  'does not depend on hidden tile order or consume randomness (%s)',
  (arm) => {
    const g = game('123567/5889/456/4');
    const own = new Set(g.players[0]!.hand.map((t) => t.id));
    const others = createNanjingMahjongDeck().filter(
      (t): t is OrdinaryHandTile => t.category !== 'flower' && !own.has(t.id),
    );
    for (let i = 1; i < 4; i++) g.players[i] = { ...g.players[i]!, hand: others.splice(0, 13) };
    g.wall = others;
    const pick = () =>
      offenseTurns(arm).discard(
        g,
        () => {
          throw Error('unexpected random draw');
        },
        true,
      );
    const original = pick();
    expect(original.attack).toBeDefined();
    const swap = g.players[1]!.hand[0]!;
    g.players[1] = { ...g.players[1]!, hand: [others.at(-1)!, ...g.players[1]!.hand.slice(1)] };
    g.wall[g.wall.length - 1] = swap;
    g.wall.reverse();
    expect(pick()).toEqual(original);
  },
);

it('keeps the A choice at a short wall or when not one away', () => {
  for (const [pattern, ordinary] of [
    ['123567/5889/456/4', 7],
    ['123456/234/5567/1', 48],
    ['147/147/147/11234', 48],
  ] as const) {
    const o = {
      ...createAiObservation(game(pattern)),
      visibleFlowers: 5,
      wallCount: ordinary + 15,
    };
    expect(offenseDiscard(o, [], 'C')).toBe(offenseDiscard(o, [], 'A'));
  }
});

function fourFlowers(pattern: string) {
  const g = game(pattern);
  const flowers = createNanjingMahjongDeck()
    .filter((t) => t.category === 'flower')
    .slice(0, 4);
  g.players[0] = { ...g.players[0]!, flowers };
  g.wall = createNanjingMahjongDeck()
    .filter(
      (t) => !g.players[0]!.hand.some((h) => h.id === t.id) && !flowers.some((f) => f.id === t.id),
    )
    .slice(0, 56);
  return g;
}
it('keeps the baseline when rounded receipts no longer clear the one-away margin', () => {
  const o = createAiObservation(fourFlowers('12345667/6/1238/1'));
  expect(offenseDiscard(o, [], 'A')).toBe('wind-east-1');
  expect(offenseDiscard(o, [], 'C')).toBe('wind-east-1');
});
it('changes only the tied 13-copy one-away discard, and keeps A for short walls or a wind streak', () => {
  const g = fourFlowers('12345667/6/1237/1'),
    o = createAiObservation(g);
  const a = offenseDiscard(o, [], 'A'),
    c = offenseDiscard(o, [], 'C');
  expect(a).toBe('wind-east-1');
  expect(c).toBe('tiao-6-1');
  const rows = evaluateDiscards(o);
  for (const id of [a, c])
    expect(rows.find((r) => r.tileId === id)).toMatchObject({ shanten: 1, effectiveTileCount: 13 });
  expect(offenseTurns('C').discard(g, () => 0, true).attack).toMatchObject({
    baseline: a,
    report: { chosen: c },
  });
  expect(offenseDiscard(o, ['south', 'west'], 'C')).toBe(a);
  expect(offenseDiscard(o, ['south', 'west'], 'D')).toBe(a);
  expect(offenseTurns('D').discard(g, () => 0, true).attack?.baseline).toBe(c);
  expect(offenseDiscard({ ...o, wallCount: 23 }, [], 'C')).toBe(a);
  const pick = () =>
    offenseTurns('C').discard(
      g,
      () => {
        throw Error('unexpected RNG');
      },
      true,
    );
  const before = pick();
  const wall = [...g.wall];
  g.players[1] = { ...g.players[1]!, hand: [wall.pop() as OrdinaryHandTile] };
  g.wall = wall;
  const observed = pick();
  const hidden = g.players[1]!.hand[0]!;
  g.players[1] = { ...g.players[1]!, hand: [g.wall[0] as OrdinaryHandTile] };
  g.wall = [hidden, ...g.wall.slice(1)].reverse();
  expect(observed.attack?.baseline).not.toBe(observed.attack?.report.chosen);
  expect(observed.action).toEqual(before.action);
  expect(pick()).toEqual(observed);
});
it.each([
  ['23/2333455678/67/', 5, 20],
  ['223445566778/5/3/', 4, 48],
] as const)('keeps A when the full search for %s exceeds either budget', (pattern, n, f) => {
  const o = createAiObservation(fourFlowers(pattern)),
    rows = evaluateDiscards(o),
    a = offenseDiscard(o, [], 'A');
  const row = rows.find((r) => r.tileId === a)!;
  const options = rows.filter(
    (r) => r.shanten === 1 && r.effectiveTileCount >= row.effectiveTileCount,
  );
  expect(options.length).toBe(n);
  expect(options.reduce((s, c) => s + c.effectiveFaceCount, 0)).toBe(f);
  expect(offenseDiscard(o, [], 'C')).toBe(a);
  expect(offenseDiscard(o, [], 'D')).toBe(a);
});

it.each([
  ['11222336799//24/1', 1, 'wind-east-1', 'wan-2-1', 12],
  ['128/279/11234558/', 2, 'wan-8-1', 'tong-8-1', 12],
  ['1359/2334569/458/', 3, 'wan-9-1', 'tiao-9-1', 70],
] as const)(
  'counts real non-progress draws and preserves current stage for %s',
  (pattern, stage, c, d, e) => {
    const g = fourFlowers(pattern),
      o = createAiObservation(g),
      rows = evaluateDiscards(o);
    expect(offenseDiscard(o, [], 'C')).toBe(c);
    expect(offenseDiscard(o, [], 'D')).toBe(d);
    expect(offenseDiscard(o, [], 'D1')).toBe(stage === 1 ? d : c);
    expect(offenseDiscard({ ...o, wallCount: 31 + 20 - o.visibleFlowers }, [], 'D')).toBe(c);
    const pick = () =>
      offenseTurns('D').discard(
        g,
        () => {
          throw Error('unexpected RNG');
        },
        true,
      );
    expect(pick().attack).toMatchObject({ baseline: c, report: { chosen: d } });
    g.wall = [...g.wall].reverse();
    expect(pick().action).toEqual({ type: 'DISCARD_TILE', tileId: d });
    const gains = [c, d].map((id) => {
      const row = rows.find((r) => r.tileId === id)!;
      expect(row).toMatchObject({ shanten: stage, effectiveTileCount: e });
      const hand = o.hand.filter((t) => t.id !== id),
        effective = new Set(row.effectiveFaces.map((f) => f.index));
      const imp = improvement({ ...o, hand }, effective);
      // Independent entity-level oracle: on this fixture only the initial hand is publicly known.
      const unseen = createNanjingMahjongDeck().filter(
        (t): t is OrdinaryHandTile => t.category !== 'flower' && !o.hand.some((h) => t.id === h.id),
      );
      let sum = 0;
      for (const draw of unseen) {
        const index = faceIndex(draw);
        if (effective.has(index)) continue;
        const next = [...hand, draw],
          known = [...o.knownCounts];
        known[index]!++;
        const after = evaluateDiscards({
          ...o,
          hand: next,
          legalDiscards: next,
          knownCounts: known,
          wallCount: o.wallCount - 1,
        }).filter((r) => r.shanten === stage);
        const unchanged = after.find(
          (r) => faceIndex(next.find((t) => t.id === r.tileId)!) === index,
        )!.effectiveTileCount;
        sum += Math.max(...after.map((r) => r.effectiveTileCount)) - unchanged;
      }
      expect(imp.branches.every((b) => !effective.has(b.index) && b.unknown > 0)).toBe(true);
      expect(imp.U).toBe(unseen.length);
      expect(imp.M).toBeCloseTo(sum / unseen.length, 12);
      return imp.M;
    });
    expect(gains[1]!).toBeGreaterThan(gains[0]!);
  },
);

it('does not search four away or broken men-qing under four flowers', () => {
  const distant = createAiObservation(fourFlowers('147/147/147/11234'));
  expect(evaluateDiscards(distant)[0]!.shanten).toBeGreaterThanOrEqual(4);
  expect(offenseDiscard(distant, [], 'D')).toBe(offenseDiscard(distant, [], 'C'));
  const g = fourFlowers('128/279/11558/'),
    tiles = game('///111').players[0]!.hand;
  g.players[0] = {
    ...g.players[0]!,
    flowers: g.players[0]!.flowers.slice(0, 3),
    melds: [{ type: 'peng', id: 'p', tiles, claimedTileId: tiles[0]!.id, fromPlayerIndex: 1 }],
  };
  const o = createAiObservation(g);
  expect([2, 3]).toContain(evaluateDiscards(o)[0]!.shanten);
  expect(offenseDiscard(o, [], 'D')).toBe(offenseDiscard(o, [], 'C'));
});

describe('V1.4.2 offline ablations', () => {
  it('enumerates both successful draws and unchanged-shanten improvements without replacement', () => {
    const g = fourFlowers('12344788/246799//');
    const o = {
      ...createAiObservation(g),
      wallCount: 51,
      visibleFlowers: 16,
      knownCounts: [
        2, 2, 2, 2, 0, 0, 3, 2, 3, 2, 1, 1, 1, 0, 1, 1, 0, 2, 0, 2, 0, 0, 1, 1, 0, 2, 2, 2, 2, 0, 1,
      ],
    };
    const rows = evaluateDiscards(o),
      c = rows.find((r) => r.tileId.startsWith('wan-8-'))!;
    expect(c.effectiveTileCount).toBe(20);
    const near = rows.filter((r) => r.shanten === 2 && r.effectiveTileCount >= 19);
    expect(near.length).toBe(6);
    const u = o.knownCounts.reduce((n, k) => n + 4 - k, 0);
    const tally = near.map((r) => {
      const t = o.hand.find((t) => t.id === r.tileId)!;
      const standing = { ...o, hand: o.hand.filter((h) => h.id !== t.id) };
      let expected = 0;
      for (const [index, k] of o.knownCounts.entries()) {
        if (k === 4) continue;
        const next = projectOrdinaryDraw(standing, index, t),
          after = evaluateDiscards(next)[0]!;
        expected += (4 - k) * ((2 - after.shanten) * (u - 1) + after.effectiveTileCount);
      }
      expect(twoDrawAdvances(o, t, r)).toBe(expected);
      return expected;
    });
    const chosen = choose142('T', g, o, rows, c);
    expect(tally[near.indexOf(chosen)]).toBe(Math.max(...tally));
    expect(chosen).not.toBe(c);
    expect(choose142('S', g, o, rows, c)).toBe(c);
    expect(choose142('TS', g, o, rows, c)).toBe(chosen);
    expect(choose142('T', g, { ...o, wallCount: 15 }, rows, c)).toBe(c);
  });
  it('follows only a just-passed discard on an equivalent live wait (#44), never a stale/claimed river', () => {
    const g = game('12567/4567/88/444');
    const draw = g.players[0]!.hand.find((t) => t.id.startsWith('tiao-4-'))!;
    const latest = createNanjingMahjongDeck().find(
      (t): t is OrdinaryHandTile => t.id === 'tiao-4-3',
    )!;
    g.selfDrawProvenance = { playerIndex: 0, tileId: draw.id, source: 'wall-head' };
    g.players[3] = { ...g.players[3]!, discardPile: [{ tile: latest }] };
    const follow = {
      initiatorPlayerIndex: 3,
      expectedPlayerIndex: 0,
      tileFace: latest,
      followerCount: 0,
    };
    g.specialDiscardTracking = { ...g.specialDiscardTracking, followDiscard: follow };
    const o = createAiObservation(g),
      rows = evaluateDiscards(o),
      c = rows.find((r) => r.tileId.startsWith('tiao-7-'))!;
    expect(c.legalUnknown).toBe(4);
    const select = () => choose142('S', g, o, rows, c);
    expect(select().tileId).toBe(draw.id);
    expect(choose142('TS', g, o, rows, c).tileId).toBe(draw.id);
    expect(choose142('T', g, o, rows, c)).toBe(c);
    g.players[3] = { ...g.players[3]!, discardPile: [{ tile: latest, claimedByMeldId: 'p' }] };
    expect(select()).toBe(c);
    g.players[3] = { ...g.players[3]!, discardPile: [{ tile: latest }] };
    g.specialDiscardTracking = {
      ...g.specialDiscardTracking,
      followDiscard: { ...follow, expectedPlayerIndex: 2 },
    };
    expect(select()).toBe(c);
    g.specialDiscardTracking = {
      ...g.specialDiscardTracking,
      followDiscard: { ...follow, followerCount: 2 },
    };
    expect(select()).toBe(c);
    g.specialDiscardTracking = { ...g.specialDiscardTracking, followDiscard: follow };
    g.selfDrawProvenance = {
      ...g.selfDrawProvenance,
      source: 'flower-replacement',
      formedFlowerKongDuringReplacement: false,
    };
    expect(select()).toBe(c);
    g.selfDrawProvenance = {
      playerIndex: 0,
      tileId: g.players[0]!.hand.find((t) => t.id.startsWith('wan-1-'))!.id,
      source: 'wall-head',
    };
    expect(select()).toBe(c);
  });
});

it.each([
  ['222456/33456678//', 'wan-6-1', 'wan-4-1'],
  ['55/222234456666//', 'tiao-3-1', 'tiao-5-1'],
])(
  'does not follow an equally wide but different or differently priced wait: %s',
  (pattern, oldId, newId) => {
    const g = game(pattern),
      hand = g.players[0]!.hand;
    const fresh = hand.find((t) => t.id === newId)!;
    const top = createNanjingMahjongDeck().find(
      (t): t is OrdinaryHandTile =>
        t.category !== 'flower' &&
        faceIndex(t) === faceIndex(fresh) &&
        !hand.some((h) => h.id === t.id),
    )!;
    g.players[3] = { ...g.players[3]!, discardPile: [{ tile: top }] };
    g.selfDrawProvenance = { source: 'wall-head', playerIndex: 0, tileId: fresh.id };
    g.specialDiscardTracking = {
      ...g.specialDiscardTracking,
      followDiscard: {
        initiatorPlayerIndex: 3,
        expectedPlayerIndex: 0,
        tileFace: top,
        followerCount: 0,
      },
    };
    const obs = createAiObservation(g);
    // Equalize visible copies of the two potential discards with an earlier public copy of the original choice.
    const old = hand.find((t) => t.id === oldId)!;
    const counts = [...obs.knownCounts];
    counts[faceIndex(old)]!++;
    const o = { ...obs, knownCounts: counts },
      rows = evaluateDiscards(o),
      c = rows.find((r) => r.tileId === oldId)!,
      other = rows.find((r) => r.tileId === newId)!;
    expect(c.legalUnknown).toBeGreaterThan(0);
    expect(other.legalUnknown).toBe(c.legalUnknown);
    expect(choose142('S', g, o, rows, c)).toBe(c);
  },
);
