import { describe, expect, it } from 'vitest';
import {
  applyAction,
  startGame,
  decideBot,
  decideDiscardTurn,
  practiceStrategy,
  createGame,
  createAiObservation as observe,
  createNanjingMahjongDeck,
  getDiscardCandidates,
  getWinningTileFaces,
  ordinaryTileFace,
} from '../src/index.js';
import { faceIndex, countFaces, createHandEvaluator } from '../src/ai/shanten.js';
import { evaluateDiscards, chooseDiscard, standingShape } from '../src/ai/discard.js';
import { legacyDiscard } from '../src/ai/legacy.js';
import { evaluateDiscards as evaluateV1 } from '../src/ai/discard-v1.js';
import type { Meld, OrdinaryHandTile } from '../src/index.js';

const deck = createNanjingMahjongDeck();
const ordinary = deck.filter((tile) => tile.category !== 'flower');
const flowers = deck.filter((tile) => tile.category === 'flower');
// Each group uses ranks 1–9 or winds 1–4, in wan/tiao/tong/wind order.
function hand(shape: string) {
  return shape.split('/').flatMap((group, suit) => {
    const copies = new Map<number, number>();
    return [...group].map((digit) => {
      const index = suit * 9 + Number(digit) - 1;
      const copy = (copies.get(index) ?? 0) + 1;
      copies.set(index, copy);
      return ordinary.find((tile) => faceIndex(tile) === index && tile.copy === copy)!;
    });
  });
}
function meld(index: number, type: Meld['type'] = 'peng'): Meld {
  const tiles = ordinary.filter((t) => faceIndex(t) === index).slice(0, type === 'peng' ? 3 : 4);
  return {
    id: 'meld-' + index,
    type,
    tiles,
    ...(type === 'an-gang' ? {} : { claimedTileId: tiles[0]!.id, fromPlayerIndex: 3 }),
  };
}
function turn(tiles: OrdinaryHandTile[], melds: Meld[] = [], hardFlowers = 0) {
  const game = createGame({ dealerIndex: 0 });
  game.phase = 'playing';
  game.turnStage = 'waiting-for-discard';
  game.currentPlayerIndex = 1;
  game.pendingAction = { type: 'discard', playerIndex: 1, seat: 'south' };
  game.players[1] = {
    ...game.players[1]!,
    hand: tiles,
    melds,
    flowers: flowers.slice(0, hardFlowers),
  };
  return game;
}
const distance = (shape: string, melds: Meld[] = []) =>
  createHandEvaluator(melds)(countFaces(hand(shape)));

describe('practice hand distance', () => {
  it('encodes the 124 ordinary entities as four copies of each of 31 ordered faces', () => {
    expect(ordinary).toHaveLength(124);
    expect(countFaces(ordinary)).toEqual(Array(31).fill(4));
    expect(hand('19/19/19/1234').map(faceIndex)).toEqual([0, 8, 9, 17, 18, 26, 27, 28, 29, 30]);
    expect(() => countFaces([...ordinary, ordinary[0]!])).toThrow();
    // @ts-expect-error Flowers are excluded at both the type and runtime boundaries.
    expect(() => faceIndex(flowers[0]!)).toThrow();
  });
  it.each([
    ['123456/123/456/11', -1],
    ['123456/123/45/11', 0],
    ['123456/123/4/112', 1],
    ['123456/123/4/123', 2],
    ['12345689/1//1122', 1],
    ['123456/123//1234', 2],
  ] as const)('finds standard distance for %s', (shape, expected) => {
    expect(distance(shape).standard).toBe(expected);
  });
  it('counts a concealed quad as two pairs, and a meld as a single completed group', () => {
    expect(distance('1122/3344/56/123').sevenPairs).toBe(2);
    expect(distance('111122/3344/55/12')).toMatchObject({ sevenPairs: 0, shanten: 0 });
    expect(distance('111122/3344/55/11').sevenPairs).toBe(-1);
    expect(distance('123/456/78/11', [meld(8, 'an-gang')])).toMatchObject({
      standard: 0,
      sevenPairs: Infinity,
    });
  });
  it('disallows targets that would require a fifth copy, including fixed meld tiles', () => {
    expect(distance('1111/234/456/111').standard).toBe(1);
    expect(distance('9///', [meld(8), meld(9), meld(18), meld(27)]).standard).toBe(1);
  });
});

describe('V1.0.1 review', () => {
  it('does not expose real opponent meld IDs or hidden declaration snapshots through analysis', () => {
    const game = turn(hand('123456/123/456/12'));
    const kong = meld(8, 'an-gang');
    const publicOnly = kong.tiles.map(
      (t) =>
        new Proxy(t, {
          get(target, key, receiver) {
            if (key === 'id' || key === 'copy') throw Error('Hidden copy read');
            return Reflect.get(target, key, receiver);
          },
        }),
    );
    game.players[2] = { ...game.players[2]!, melds: [{ ...kong, tiles: publicOnly }] };
    game.diHuDeclarations = {
      status: 'closed',
      declarations: [
        {
          playerIndex: 3,
          get winningTileFaces(): never {
            throw Error('Hidden declaration read');
          },
        },
      ],
    };
    const o = observe(game);
    expect(o.allMelds[0]?.id).toBe('public-2-0');
    expect(o.knownCounts[8]).toBe(4);
    expect(o.diHuDeclaration).toBeUndefined();
    expect(evaluateDiscards(o)).toEqual(evaluateDiscards(o, false));
    const debug = decideBot(
      practiceStrategy,
      { type: 'discard', observation: o },
      Math.random,
      true,
    );
    expect(debug.analysis?.chosen).toBe(chooseDiscard(o));
  });

  it('keeps the historical first minimum and its pair, triplet and quad weights', () => {
    expect(legacyDiscard(hand('123///21')).id).toBe('wind-south-1');
    expect(legacyDiscard(hand('111122///111')).id).toBe('wan-1-1');
    expect(legacyDiscard(hand('19')).id).toBe('wan-1-1');
  });

  it('matches an exhaustive one-meld plus pair target oracle at all distances', () => {
    const fixed = [meld(2), meld(10, 'ming-gang'), meld(27, 'bu-gang')];
    const fixedCounts = countFaces(fixed.flatMap((m) => m.tiles));
    const targets = [];
    for (let head = 0; head < 31; head++)
      for (let face = 0; face < 31; face++) {
        const sets = [[face, face, face]];
        if (face < 27 && face % 9 < 7) sets.push([face, face + 1, face + 2]);
        for (const group of sets) {
          const target = Array<number>(31).fill(0);
          for (const index of [...group, head, head]) target[index] = target[index]! + 1;
          if (target.every((n, i) => n + fixedCounts[i]! <= 4)) targets.push(target);
        }
      }
    const cached = createHandEvaluator(fixed),
      cold = createHandEvaluator(fixed, false);
    let seed = 937;
    for (let trial = 0; trial < 100; trial++) {
      const pool = ordinary.filter((t) => !fixed.some((m) => m.tiles.some((x) => x.id === t.id)));
      const counts = countFaces(
        Array.from({ length: 4 + (trial % 2) }, () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return pool.splice(seed % pool.length, 1)[0]!;
        }),
      );
      const expected =
        Math.min(...targets.map((t) => t.reduce((s, n, i) => s + Math.max(0, n - counts[i]!), 0))) -
        1;
      expect(cached(counts).standard).toBe(expected);
      expect(cached(counts)).toEqual(cold(counts));
    }
  });

  it('separates ordinary self-draw, discard after passing Hu, and future flower eligibility', () => {
    const game = turn(hand('123/456/789/1'), [meld(7)]);
    const blocked = standingShape(observe(game));
    expect(blocked.structuralWaits).toEqual([27]);
    expect(blocked.legalWaits).toEqual([]);
    expect(blocked.discardWaits).toEqual([]);
    game.players[1] = { ...game.players[1]!, flowers: flowers.slice(0, 4), passHu: true };
    const waiting = standingShape(observe(game));
    expect(waiting.legalWaits.map((w) => w.index)).toEqual([27]);
    expect(waiting.discardWaits).toEqual([]);
  });

  it('keeps debug and real actions identical after a legal swap of hidden entities', () => {
    let game = startGame(createGame());
    while (game.turnStage === 'waiting-for-di-hu-decision') {
      game = applyAction(game, {
        type: 'SUBMIT_DI_HU_DECISION',
        playerIndex: game.pendingAction.playerIndex!,
        decision: 'pass',
      });
    }
    expect(game.turnStage).toBe('waiting-for-discard');
    const seat = game.currentPlayerIndex,
      other = (seat + 1) % 4;
    const player = game.players[other]!;
    const i = game.wall.findIndex((t) => t.category !== 'flower');
    const hidden = game.wall[i]! as OrdinaryHandTile;
    const wall = game.wall.slice();
    wall[i] = player.hand[0]!;
    const altered = {
      ...game,
      wall: wall.reverse(),
      players: game.players.map((p, s) =>
        s === other ? { ...p, hand: [hidden, ...p.hand.slice(1)] } : p,
      ),
    };
    expect(observe(altered)).toEqual(observe(game));
    expect(decideDiscardTurn(altered).action).toEqual(decideDiscardTurn(game).action);
    const o = observe(turn(hand('123456/123/456/12')));
    const debug = decideBot(
      practiceStrategy,
      { type: 'discard', observation: o },
      Math.random,
      true,
    );
    expect(debug.action).toEqual(
      decideBot(practiceStrategy, { type: 'discard', observation: o }).action,
    );
    expect(debug.analysis?.chosen).toBe(chooseDiscard(o));
    expect(debug.analysis?.reason).toBeTruthy();
  });

  it.each(['1111223344556', '1111222233445', '1111222233334'])(
    'counts six pairs including concealed quads in %s',
    (shape) => {
      expect(distance(shape).sevenPairs).toBe(0);
      expect(distance(shape + shape.at(-1)).sevenPairs).toBe(-1);
    },
  );

  it('matches the core wait set across overlapping runs and all fixed meld types', () => {
    let seed = 4321;
    for (const type of ['peng', 'ming-gang', 'an-gang', 'bu-gang'] as const) {
      const fixed = [meld(27, type)];
      for (let trial = 0; trial < 80; trial++) {
        const pool = ordinary.filter((t) => faceIndex(t) < 9);
        const tiles = Array.from({ length: 10 }, () => {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          return pool.splice(seed % pool.length, 1)[0]!;
        });
        const result = createHandEvaluator(fixed)(countFaces(tiles));
        const waits = getWinningTileFaces({ concealedTiles: tiles, melds: fixed })!.map(faceIndex);
        expect(result.standard === 0).toBe(waits.length > 0);
        if (waits.length) expect(result.improving).toBe(waits.reduce((m, i) => m | (1 << i), 0));
      }
    }
  });

  it('prefers live legal entities even when an ineligible shape has more improvements', () => {
    const game = turn(hand('11123'), [meld(8), meld(9), meld(18)]);
    game.players[0] = {
      ...game.players[0]!,
      discardPile: ['wan-3-2', 'wan-3-3'].map((id) => ({
        tile: ordinary.find((t) => t.id === id)!,
      })),
    };
    const options = evaluateDiscards(observe(game));
    const best = options[0]!;
    const weaker = options.find((c) => c.tileId === 'wan-1-1')!;
    expect(best.legalUnknown).toBeGreaterThan(0);
    expect(weaker.legalUnknown).toBe(0);
    expect(weaker.effectiveTileCount).toBeGreaterThan(best.effectiveTileCount);
    expect(best.discardWaits.length).toBeGreaterThan(0);
  });
});

describe('practice discard evaluation', () => {
  it('deduplicates claimed discards, including upgraded pungs, and keeps the simulated discard visible', () => {
    const game = turn(hand('123456/123/45/112'));
    const claimed = meld(23, 'bu-gang');
    const exposed = ordinary.find((t) => faceIndex(t) === 20 && t.copy === 4)!;
    game.players[2] = { ...game.players[2]!, melds: [claimed], hand: hand('789/789/789/3') };
    game.players[3] = {
      ...game.players[3]!,
      discardPile: [{ tile: claimed.tiles[0]!, claimedByMeldId: claimed.id }, { tile: exposed }],
    };
    const inPlay = new Set(
      [...game.players[1]!.hand, ...game.players[2]!.hand, ...claimed.tiles, exposed].map(
        (t) => t.id,
      ),
    );
    game.wall = deck.filter((t) => t.category === 'flower' || !inPlay.has(t.id));
    const observation = observe(game);
    expect(observation.knownCounts[23]).toBe(4);
    expect(observation.knownCounts[20]).toBe(1);
    expect(observation.knownCounts[28]).toBe(1);
    const choice = evaluateDiscards(observation).find((c) => c.tileId === 'wind-south-1')!;
    expect(choice.effectiveFaces).toEqual([
      { index: 20, unknown: 3, estimatedInWall: expect.any(Number) },
    ]);
    expect(choice.effectiveTileCount).toBe(3);
    expect(choice.effectiveFaceCount).toBe(1);
    expect(choice.effectiveFaces[0]!.estimatedInWall).toBeCloseTo((3 * 95) / 105);
    expect(choice.estimatedEffectiveInWall).toBeCloseTo((3 * 95) / 105);
    expect(choice.legalWaits.map(({ index, unknown }) => [index, unknown])).toEqual([
      [20, 3],
      [23, 0],
    ]);
  });
  it('matches effective draws to independent add-one calculations for all faces', () => {
    const game = turn(hand('113578/2246/59/13'));
    const observation = observe(game);
    const evaluate = createHandEvaluator([]);
    for (const candidate of evaluateDiscards(observation)) {
      const counts = countFaces(game.players[1]!.hand.filter((t) => t.id !== candidate.tileId));
      const expected = Array.from({ length: 31 }, (_, i) => i).filter((i) => {
        if (observation.knownCounts[i] === 4) return false;
        const drawn = counts.slice();
        drawn[i] = drawn[i]! + 1;
        return evaluate(drawn).shanten < candidate.shanten;
      });
      expect(candidate.effectiveFaces.map((f) => f.index)).toEqual(expected);
    }
  });
  it.each([
    ['123/456/789/12', [meld(7)], 3, null],
    ['123/456/789/12', [meld(7)], 4, 'ordinary'],
    ['123456/123/456/12', [], 0, 'men-qing'],
    ['123/456/789/12', [meld(7, 'bu-gang')], 0, 'men-qing'],
    ['111/222/333/12', [meld(7)], 0, 'all-pungs'],
    ['1231235679///2', [meld(3)], 0, 'pure-one-suit'],
    ['123123567///12', [meld(3)], 0, 'mixed-one-suit'],
    ['1122/3344/5566/12', [], 0, 'seven-pairs'],
    ['11122/3344/5566/2', [], 0, 'dragon-seven-pairs'],
    ['///12', [meld(0), meld(9), meld(18), meld(30)], 0, 'global-single-wait'],
  ] as const)(
    'delegates natural wait eligibility for %s (%s, %i flowers, %s)',
    (shape, melds, hard, pattern) => {
      const game = turn(hand(shape), [...melds], hard);
      const last = game.players[1]!.hand.at(-1)!;
      const kept = game.players[1]!.hand.slice(0, -1);
      expect(getWinningTileFaces({ concealedTiles: kept, melds })?.length).toBeGreaterThan(0);
      const choice = evaluateDiscards(observe(game)).find((c) => c.tileId === last.id)!;
      if (pattern === null) expect(choice.legalWaits).toEqual([]);
      else if (pattern === 'ordinary') expect(choice.legalWaits.length).toBeGreaterThan(0);
      else expect(choice.legalWaits.flatMap((w) => w.patterns)).toContain(pattern);
    },
  );
  it('ranks live improvements before structural ties and returns an owned entity', () => {
    const game = turn(hand('123456/123/456/12'));
    const east = ordinary.filter((t) => faceIndex(t) === 27 && t.copy !== 1);
    game.players[0] = { ...game.players[0]!, discardPile: east.map((tile) => ({ tile })) };
    expect(chooseDiscard(observe(game))).toBe('wind-east-1');
    const ranked = evaluateDiscards(observe(game));
    expect(ranked[0]).toMatchObject({ tileId: 'wind-east-1', shanten: 0, effectiveTileCount: 3 });
    expect(ranked.find((c) => c.tileId === 'wind-south-1')!.effectiveTileCount).toBe(0);
  });
  it('distinguishes an existing quad from winning on its fourth copy', () => {
    const game = turn(hand('111122/3344/55/12'));
    const waits = evaluateDiscards(observe(game)).find(
      (c) => c.tileId === 'wind-south-1',
    )!.legalWaits;
    expect(waits).toHaveLength(1);
    expect(waits[0]!.patterns).toContain('seven-pairs');
    expect(waits[0]!.patterns).not.toContain('dragon-seven-pairs');
  });
  it('uses the legal all-pungs wait to break an equal live-entity and face-count tie', () => {
    const game = turn(hand('11123'), [meld(8), meld(9), meld(18)]);
    game.players[0] = {
      ...game.players[0]!,
      discardPile: [{ tile: ordinary.find((t) => t.id === 'wan-3-2')! }],
    };
    const options = evaluateV1(observe(game));
    const legal = options.find((c) => c.tileId === 'wan-2-1')!;
    const ordinaryOnly = options.find((c) => c.tileId === 'wan-1-1')!;
    for (const choice of [legal, ordinaryOnly])
      expect(choice).toMatchObject({ shanten: 0, effectiveTileCount: 5, effectiveFaceCount: 2 });
    expect(legal.legalWaits.some((w) => w.patterns.includes('all-pungs'))).toBe(true);
    expect(ordinaryOnly.legalWaits).toEqual([]);
    expect(options[0]!.tileId).toBe(legal.tileId);
    const reviewed = evaluateDiscards(observe(game));
    expect(reviewed[0]!.tileId).toBe('wan-3-1');
    expect(reviewed.find((c) => c.tileId === legal.tileId)!.legalUnknown).toBeLessThan(
      reviewed[0]!.legalUnknown,
    );
    expect(reviewed.findIndex((c) => c.tileId === legal.tileId)).toBeLessThan(
      reviewed.findIndex((c) => c.tileId === ordinaryOnly.tileId),
    );
  });
  it('obeys the exact drawn entity under Di Hu, and evaluates only declared wait faces', () => {
    const game = turn(hand('123456/123/45/111'));
    const drawn = game.players[1]!.hand.at(-1)!;
    game.selfDrawProvenance = { playerIndex: 1, tileId: drawn.id, source: 'wall-head' };
    game.diHuDeclarations = {
      status: 'closed',
      declarations: [{ playerIndex: 1, winningTileFaces: [ordinaryTileFace(hand('//3')[0]!)] }],
    };
    expect(getDiscardCandidates(game).map((t) => t.id)).toEqual([drawn.id]);
    expect(chooseDiscard(observe(game))).toBe(drawn.id);
    expect(evaluateDiscards(observe(game))[0]!.legalWaits.map((w) => w.index)).toEqual([20]);
    expect(applyAction(game, { type: 'DISCARD_TILE', tileId: 'wind-east-1' })).toBe(game);
    expect(applyAction(game, { type: 'DISCARD_TILE', tileId: drawn.id })).not.toBe(game);
  });
  it('is invariant to opponent faces and wall order, and reads only their lengths', () => {
    const game = turn(hand('123456/123/456/12'));
    game.players[0] = { ...game.players[0]!, hand: hand('789') };
    const original = observe(game);
    const lengthsOnly = <T>(items: T[]) =>
      new Proxy(items, {
        get(target, key) {
          if (key !== 'length') throw Error('hidden read: ' + String(key));
          return target.length;
        },
      });
    game.players[0] = { ...game.players[0]!, hand: lengthsOnly(hand('///234')) };
    game.wall = lengthsOnly([...game.wall].reverse());
    expect(observe(game)).toEqual(original);
    expect(chooseDiscard(observe(game))).toBe(chooseDiscard(original));
  });
});
