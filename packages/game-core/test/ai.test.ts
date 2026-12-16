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
import { projectOrdinaryDraw } from '../src/ai/peng.js';
import { expectationStrategy, estimateWinTurns } from '../src/ai/tingfeng-expectation.js';
import { isolatedValue, noRetreatStrategy, searchStrategy } from '../src/ai/tingfeng-search.js';
import { speedStrategy, twoStepSpeed } from '../src/ai/tingfeng-speed.js';
import { tingfengStrategy } from '../src/ai/tingfeng.js';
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

describe('听风 V1.0', () => {
  const noRandom = () => {
    throw Error('Unexpected random choice');
  };

  it('passes a lone peng opportunity through the shared policy entry point', () => {
    const result = decideBot(tingfengStrategy, {
      type: 'reaction',
      playerIndex: 1,
      responses: ['peng', 'pass'],
    });
    expect(result.action).toMatchObject({ type: 'SUBMIT_REACTION', responseType: 'pass' });
  });

  it('keeps minimum distance, then counts unseen copies before faces', () => {
    const o = observe(turn(hand('24/134/136679/333')));
    const result = decideBot(tingfengStrategy, { type: 'discard', observation: o }, noRandom, true);
    expect(result.action).toEqual({ type: 'DISCARD_TILE', tileId: 'tiao-1-1' });
    expect(result.analysis).toMatchObject({ chosen: 'tiao-1-1', reason: '有效进张张数更多' });
    const rows = tingfengStrategy.analyze(o);
    expect(rows[0]!.priorities).toEqual([-2, 20, 5]);
    expect(rows[1]!.priorities).toEqual([-2, 16, 4]);
    expect(rows.some((r) => r.shanten > 2 && r.effectiveTileCount > 20)).toBe(true);
  });

  it('counts an overlapping seven-pairs and standard wait once across both win sources', () => {
    const o = observe(turn(hand('1122334455667///1')));
    const best = tingfengStrategy.analyze(o)[0]!;
    expect(best).toMatchObject({
      tileId: 'wind-east-1',
      shanten: 0,
      standard: 0,
      sevenPairs: 0,
      legalUnknown: 7,
    });
    expect(best.priorities.slice(1)).toEqual([7, 3]);
    expect(best.legalWaits.map((w) => w.index)).toEqual([0, 3, 6]);
    expect(best.discardWaits.map((w) => w.index)).toEqual([0, 3, 6]);
  });

  it('breaks equal live counts by distinct live faces and ignores exhausted waits', () => {
    const o = observe(turn(hand('123456/123/4567/1')));
    const knownCounts = [...o.knownCounts];
    knownCounts[21] = 3;
    knownCounts[24] = 2;
    const rows = tingfengStrategy.analyze({ ...o, knownCounts });
    expect(rows[0]!.tileId).toBe('wind-east-1');
    expect(rows[0]!.priorities.slice(1)).toEqual([3, 2]);
    expect(rows[1]!.priorities.slice(1)).toEqual([3, 1]);
    knownCounts[21] = 4;
    const fewer = tingfengStrategy.analyze({ ...o, knownCounts });
    expect(fewer[0]!.tileId).toBe('tong-4-1');
    expect(fewer.find((r) => r.tileId === 'wind-east-1')!.priorities.slice(1)).toEqual([2, 1]);
  });

  it('only credits ordinary legal waits after discarding, including the four-flower gate', () => {
    const waits = (n: number) => {
      const o = observe(turn(hand('12355/456/78/2'), [meld(27)], n));
      return tingfengStrategy
        .analyze({ ...o, passHu: true })
        .find((r) => r.tileId === 'wind-south-1')!;
    };
    expect(waits(3).priorities.slice(1)).toEqual([0, 0]);
    expect(waits(4).priorities.slice(1)).toEqual([8, 2]);
  });

  it('resolves a pure tie in legal order even when the old policy favors another suit', () => {
    const game = turn(hand('234569/11249/189/'));
    const o = observe(game);
    expect(chooseDiscard(o)).toBe('tiao-9-1');
    expect(tingfengStrategy.choose(o)).toBe('wan-9-1');
    const debug = decideDiscardTurn(game, tingfengStrategy, noRandom, true);
    expect(debug.analysis?.reason).toBe('完全平分，按手牌顺序');
    expect(debug.action).toEqual({ type: 'DISCARD_TILE', tileId: 'wan-9-1' });
    const only = o.hand.find((t) => t.id === 'tiao-1-2')!;
    expect(tingfengStrategy.choose({ ...o, legalDiscards: [only] })).toBe(only.id);
    expect(() => tingfengStrategy.choose({ ...o, legalDiscards: [] })).toThrow('No legal discard');
  });
});

describe('听风 V1.1 多步纯牌效', () => {
  it('counts two successive advances within the available draws even for equal rates', () => {
    expect(twoStepSpeed(0.5, 0.5, 1)).toBe(0);
    expect(twoStepSpeed(0.5, 0.5, 3)).toBe(0.5);
    expect(twoStepSpeed(0.2, 0.3, 2)).toBeCloseTo(0.06);
    expect(twoStepSpeed(1, 1, 10)).toBe(1);
    expect(twoStepSpeed(0, 1, 10)).toBe(0);
    expect(twoStepSpeed(1, 0, 10)).toBe(0);
  });

  it('can trade immediate copies for a faster two-step path, but not at the end of the wall', () => {
    const o = observe(turn(hand('26/335/1344569/44')));
    const input = structuredClone(o);
    expect(tingfengStrategy.choose(o)).toBe('tong-1-1');
    const best = speedStrategy.analyze(o)[0]!;
    expect(best).toMatchObject({ tileId: 'wan-2-1', shanten: 3, effectiveTileCount: 75 });
    expect(best.lookahead!.nextWidth).toBeCloseTo(2239 / 75);
    expect(best.lookahead!.speed).toBeCloseTo(0.9319083233152627, 12);
    for (const wallCount of [20, 24, 27]) {
      expect(speedStrategy.choose({ ...o, wallCount })).toBe('tong-1-1');
    }
    expect(o).toEqual(input);
  });

  it('uses weighted improvements to resolve equal speed and direct waits', () => {
    const o = observe(turn(hand('2236699/13357/58/')));
    const rows = speedStrategy.analyze(o);
    const best = rows[0]!;
    const old = rows.find((r) => r.tileId === tingfengStrategy.choose(o))!;
    expect(old.tileId).toBe('wan-3-1');
    expect(best.tileId).toBe('tong-5-1');
    expect(best.lookahead!.speed).toBe(old.lookahead!.speed);
    expect(best.lookahead!.meanGain).toBeCloseTo(544 / 110);
    expect(old.lookahead!.meanGain).toBeCloseTo(256 / 110);
    expect(best.lookahead!.improvements).toContainEqual({ draw: 5, copies: 2, width: 39 });
    // Eight circles also ties five circles. Isolate the comparison with V1.0's choice.
    expect(rows[1]!.priorities).toEqual(best.priorities);
    const legalDiscards = o.hand.filter((t) => t.id === old.tileId || t.id === best.tileId);
    const result = decideBot(
      speedStrategy,
      { type: 'discard', observation: { ...o, legalDiscards } },
      Math.random,
      true,
    );
    expect(result.analysis).toMatchObject({ chosen: best.tileId, reason: '同向听改良更多' });
    expect(speedStrategy.analyze(o, false)).toEqual(rows);
  });

  it('prefers wider legal waits after reaching tenpai with two fewer immediate outs', () => {
    const o = observe(turn(hand('12235779/123456')));
    const rows = speedStrategy.analyze(o);
    const best = rows[0]!;
    const old = rows.find((r) => r.tileId === tingfengStrategy.choose(o))!;
    expect(old).toMatchObject({ tileId: 'wan-2-1', shanten: 1, effectiveTileCount: 23 });
    expect(best).toMatchObject({ tileId: 'wan-9-1', shanten: 1, effectiveTileCount: 21 });
    expect(old.lookahead!.nextWidth).toBeCloseTo(114 / 23);
    expect(best.lookahead!.nextWidth).toBeCloseTo(116 / 21);
    expect(best.lookahead!.speed).toBeGreaterThan(old.lookahead!.speed);
  });

  it('matches exhaustive draw/discard widths using the local win evaluator', () => {
    for (const game of [
      turn(hand('123456/123/4/1123')),
      turn(hand('1122334455667///1')),
      turn(hand('12355/46/78/23'), [meld(27)], 3),
      turn(hand('12355/46/78/23'), [meld(27)], 4),
    ]) {
      const o = observe(game);
      const best = speedStrategy.analyze(o)[0]!;
      const cut = o.hand.find((t) => t.id === best.tileId)!;
      const standing = { ...o, hand: o.hand.filter((t) => t !== cut) };
      const direct = best.shanten
        ? best.effectiveFaces
        : [...best.legalWaits, ...best.discardWaits];
      const advances = [],
        improvements = [];
      for (const [draw, seen] of o.knownCounts.entries()) {
        if (seen === 4) continue;
        const hit = direct.some((w) => w.index === draw);
        if (hit && !best.shanten) continue;
        const next = projectOrdinaryDraw(standing, draw, cut);
        const rows = evaluateDiscards(next).filter((r) => r.shanten === best.shanten - Number(hit));
        const width = Math.max(
          ...rows.map((r) => (r.shanten ? r.effectiveTileCount : r.legalUnknown)),
        );
        const branch = { draw, copies: 4 - seen, width };
        if (hit) advances.push(branch);
        else if (width > best.priorities[2]!) improvements.push(branch);
      }
      expect(best.lookahead!.advances).toEqual(advances);
      expect(best.lookahead!.improvements).toEqual(improvements);
    }
  });

  it('does not count exhausted faces or invent gains out of an empty pool', () => {
    const o = observe(turn(hand('234569/11249/189/')));
    const dead = { ...o, knownCounts: Array(31).fill(4) };
    expect(speedStrategy.analyze(dead)[0]!.lookahead).toMatchObject({
      speed: 0,
      nextWidth: 0,
      meanGain: 0,
      advances: [],
      improvements: [],
    });
    expect(() => speedStrategy.choose({ ...o, legalDiscards: [] })).toThrow('No legal discard');
  });
});

describe('听风 V1.2 递归牌效', () => {
  it('values only live, in-suit connections and treats wind singles as pair-only', () => {
    const tiles = hand('159/1//1');
    const counts = countFaces(tiles);
    const known = [...counts];
    expect(isolatedValue(0, counts, known)).toBe(11);
    expect(isolatedValue(4, counts, known)).toBe(27);
    expect(isolatedValue(8, counts, known)).toBe(11);
    expect(isolatedValue(9, counts, known)).toBe(11);
    expect(isolatedValue(27, counts, known)).toBe(3);
    known[27] = 4;
    known[3] = 4;
    expect(isolatedValue(27, counts, known)).toBe(0);
    expect(isolatedValue(4, counts, known)).toBe(19);
    counts[6] = 1;
    counts[9] = 2;
    expect(isolatedValue(8, counts, known)).toBeNull();
    expect(isolatedValue(9, counts, known)).toBeNull();
  });

  it('matches an exhaustive three-draw path count down to legal waits', () => {
    const o = { ...observe(turn(hand('234569/11249/189/'))), wallCount: 32 };
    const before = structuredClone(o);
    const base = searchStrategy.analyze(o).find((r) => r.tileId === 'wan-9-1')!;
    expect(base.shanten).toBe(2);
    const cut = o.hand.find((t) => t.id === base.tileId)!;
    const standing = { ...o, hand: o.hand.filter((t) => t !== cut) };
    let total = 0;
    for (const first of base.effectiveFaces) {
      const next = projectOrdinaryDraw(standing, first.index, cut);
      let best = 0;
      for (const row of evaluateDiscards(next).filter((r) => r.shanten === 1)) {
        const secondCut = next.hand.find((t) => t.id === row.tileId)!;
        const waiting = { ...next, hand: next.hand.filter((t) => t !== secondCut) };
        let value = 0;
        for (const second of row.effectiveFaces) {
          const last = projectOrdinaryDraw(waiting, second.index, secondCut);
          value += second.unknown * Math.max(...evaluateDiscards(last).map((r) => r.legalUnknown));
        }
        best = Math.max(best, value);
      }
      total += first.unknown * best;
    }
    expect(total).toBeGreaterThan(0);
    expect(base.searchScore).toBeCloseTo(total / (110 * 109 * 108), 13);
    expect(searchStrategy.analyze(o, false)).toEqual(searchStrategy.analyze(o));
    expect(o).toEqual(before);
  });

  it('counts the seven-pairs path without replacement and holds at exactly nine outs', () => {
    const o = observe(turn(hand('1199/1199/159/123')));
    const best = searchStrategy.analyze({ ...o, wallCount: 32 })[0]!;
    expect(best).toMatchObject({ standard: 4, sevenPairs: 2, effectiveTileCount: 15 });
    // Pair one of five singles, then one of three, then the last single.
    expect(best.searchScore).toBeCloseTo((15 * 9 * 3) / (110 * 109 * 108), 13);
    const narrow = observe(turn(hand('1199/1199/115/123')));
    const rows = searchStrategy.analyze(narrow);
    expect(rows[0]).toMatchObject({ shanten: 1, effectiveTileCount: 9 });
    expect(rows.some((row) => row.retreat)).toBe(false);
  });

  it('changes a two-away choice when the narrower route leads to better final waits', () => {
    const o = observe(turn(hand('313152/1782/8878/')));
    const previous = speedStrategy.analyze(o)[0]!;
    const rows = searchStrategy.analyze(o);
    const chosen = rows[0]!;
    const old = rows.find((r) => r.tileId === previous.tileId)!;
    expect(old).toMatchObject({ tileId: 'tong-7-1', effectiveTileCount: 38 });
    expect(chosen).toMatchObject({ tileId: 'tiao-1-1', effectiveTileCount: 34, retreat: false });
    expect(chosen.searchScore!).toBeGreaterThan(old.searchScore!);
    expect(chosen.lookahead!.speed).toBeLessThan(old.lookahead!.speed);
  });

  it('retreats only early from a narrow one-away route and pays for the extra draw', () => {
    const o = observe(turn(hand('9828956448/995/2/')));
    const previous = speedStrategy.analyze(o)[0]!;
    expect(previous).toMatchObject({ shanten: 1, effectiveTileCount: 8 });
    const rows = searchStrategy.analyze({ ...o, ownDiscardCount: 8 });
    expect(rows[0]).toMatchObject({ tileId: 'wan-2-1', shanten: 2, retreat: true });
    expect(rows[0]!.searchScore!).toBeGreaterThan(previous.lookahead!.speed);
    expect(rows[1]).toMatchObject({ searchScore: previous.lookahead!.speed, retreat: false });
    for (const override of [
      { ownDiscardCount: 9 },
      { ownDiscardCount: undefined },
      { wallCount: 31 },
    ]) {
      const kept = searchStrategy.analyze({ ...o, ...override });
      expect(kept[0]!.shanten).toBe(1);
      expect(kept.some((r) => r.retreat)).toBe(false);
    }
    const short = searchStrategy.analyze({ ...o, wallCount: 32 });
    expect(short.some((r) => r.retreat)).toBe(true);
    expect(short[0]!.shanten).toBe(1);
    const wide = observe(turn(hand('12235779/123456')));
    expect(searchStrategy.analyze(wide).some((r) => r.retreat)).toBe(false);
  });

  it('breaks a full two-away tie by discarding a wind before an isolated one', () => {
    const o = observe(turn(hand('41489/6548/32/313')));
    const [best, other] = searchStrategy.analyze(o);
    expect(speedStrategy.choose(o)).toBe('wan-1-1');
    expect(best).toMatchObject({ tileId: 'wind-east-1', isolation: 3 });
    expect(other).toMatchObject({ tileId: 'wan-1-1', isolation: 11 });
    expect(best!.priorities.slice(0, -1)).toEqual(other!.priorities.slice(0, -1));
    const debug = decideBot(searchStrategy, { type: 'discard', observation: o }, Math.random, true);
    expect(debug.analysis?.reason).toBe('孤张连接价值更低');
  });

  it('counts a claimed discard toward the early-turn limit', () => {
    const game = turn(hand('9828956448/995/2/'));
    const group = meld(29);
    game.players[2] = { ...game.players[2]!, melds: [group] };
    game.players[1] = {
      ...game.players[1]!,
      discardPile: [{ tile: group.tiles[0]!, claimedByMeldId: group.id }],
    };
    const o = observe(game);
    expect(o.ownDiscardCount).toBe(1);
    expect(o.knownCounts[29]).toBe(3);
  });

  it('keeps ready hands and short horizons, handles zero stock and rejects no legal choice', () => {
    const o = observe(turn(hand('1122334455667///1')));
    expect(searchStrategy.choose(o)).toBe(speedStrategy.choose(o));
    const late = { ...observe(turn(hand('234569/11249/189/'))), wallCount: 24 };
    expect(searchStrategy.choose(late)).toBe(speedStrategy.choose(late));
    const dead = { ...late, wallCount: 80, knownCounts: Array(31).fill(4) };
    expect(searchStrategy.analyze(dead)[0]!.searchScore).toBe(0);
    expect(() => searchStrategy.choose({ ...o, legalDiscards: [] })).toThrow('No legal discard');
  });

  it('uses fixed kongs for recursive search and keeps the original open-hand policy', () => {
    const g = turn(hand('12346/246/57/2'), [meld(27, 'an-gang')]);
    const o = observe(g);
    expect(searchStrategy.analyze(o).every((r) => r.sevenPairs === null)).toBe(true);
    expect(searchStrategy.analyze(o)[0]!.searchScore).toBeGreaterThan(0);
    const open = observe(turn(hand('12355/46/78/23'), [meld(27)]));
    expect(searchStrategy.choose(open)).toBe(speedStrategy.choose(open));
  });
});

describe('听风 V1.2.1 保持最低向听', () => {
  it('keeps a narrow one-away hand without evaluating retreats at any discard count', () => {
    const o = observe(turn(hand('9828956448/995/2/')));
    expect(searchStrategy.analyze(o)[0]!.retreat).toBe(true);
    const rows = noRetreatStrategy.analyze(o);
    expect(rows[0]).toMatchObject({ shanten: 1, effectiveTileCount: 8, tileId: 'tong-2-1' });
    expect(rows.every((r) => !r.retreat && r.searchScore === null)).toBe(true);
    for (const ownDiscardCount of [8, 9, undefined]) {
      expect(noRetreatStrategy.analyze({ ...o, ownDiscardCount })).toEqual(rows);
    }
    expect(() => noRetreatStrategy.choose({ ...o, legalDiscards: [] })).toThrow('No legal discard');
  });

  it('preserves two-away search, isolation ties and ready hands', () => {
    for (const shape of ['313152/1782/8878/', '41489/6548/32/313', '1122334455667///1']) {
      const o = observe(turn(hand(shape)));
      expect(noRetreatStrategy.analyze(o)).toEqual(searchStrategy.analyze(o));
    }
  });
});

describe('听风 V1.3 一向听最小期望巡数', () => {
  it('weights the waiting time of each live branch and applies four chances only after tenpai', () => {
    const branches = [
      { copies: 2, width: 1 },
      { copies: 6, width: 6 },
      { copies: 4, width: 0 },
    ];
    expect(estimateWinTurns(81, branches)).toEqual({
      liveOuts: 8,
      beforeReady: 81 / 8,
      afterReady: (2 * 20 + 6 * (20 / 6)) / 8,
      total: 81 / 8 + 7.5,
    });
    expect(estimateWinTurns(1, branches)).toBeNull();
    expect(estimateWinTurns(80, [])).toBeNull();
    expect(estimateWinTurns(80, [{ copies: 2, width: 0 }])).toBeNull();
  });

  it('switches to a faster tenpai when three opponents can also deal in', () => {
    const o = observe(turn(hand('14566889/123456')));
    const snapshot = structuredClone(o);
    expect(noRetreatStrategy.choose(o)).toBe('wan-1-1');
    const rows = expectationStrategy.analyze(o);
    const best = rows[0]!;
    const previous = rows.find((r) => r.tileId === 'wan-1-1')!.expectation!;
    expect(best).toMatchObject({
      tileId: 'wan-9-1',
      shanten: 1,
      expectation: { liveOuts: 25, beforeReady: 110 / 25 },
    });
    const chosen = best.expectation!;
    expect(chosen.afterReady).toBeCloseTo(
      (109 / (4 * 25)) * (11 / 4 + 3 / 3 + 5 / 7 + 4 / 5 + 2 / 10),
      12,
    );
    expect(chosen.total).toBeCloseTo(10.356071428571429, 12);
    expect(previous.total).toBeCloseTo(10.569661753590324, 12);
    expect(chosen.beforeReady + 4 * chosen.afterReady).toBeGreaterThan(
      previous.beforeReady + 4 * previous.afterReady,
    );
    const debug = decideBot(
      expectationStrategy,
      { type: 'discard', observation: o },
      Math.random,
      true,
    );
    expect(debug.analysis).toMatchObject({ chosen: best.tileId, reason: '预计胡牌巡数更少' });
    expect(expectationStrategy.analyze(o, false)).toEqual(rows);
    expect(o).toEqual(snapshot);
  });

  it('checks legal live widths by independent draw and discard enumeration', () => {
    for (const game of [
      turn(hand('12235779/123456')),
      turn(hand('1199/1199/115/123')),
      turn(hand('12355/46/78/23'), [meld(27)], 3),
    ]) {
      const o = observe(game);
      const best = expectationStrategy.analyze(o)[0]!;
      expect(best.shanten).toBe(1);
      const cut = o.hand.find((t) => t.id === best.tileId)!;
      const standing = { ...o, hand: o.hand.filter((t) => t !== cut) };
      const pool = o.knownCounts.reduce((n, k) => n + 4 - k, 0);
      let live = 0,
        sum = 0;
      for (const { index, unknown } of best.effectiveFaces) {
        const next = projectOrdinaryDraw(standing, index, cut);
        const width = Math.max(...evaluateDiscards(next).map((r) => r.legalUnknown));
        if (width) {
          live += unknown;
          sum += (unknown * (pool - 1)) / (4 * width);
        }
      }
      if (live) expect(best.expectation!.total).toBeCloseTo((pool + sum) / live, 11);
      else expect(best.expectation).toBeNull();
    }
  });

  it('never retreats, handles the last draw and falls back safely when there are no live outs', () => {
    const o = observe(turn(hand('9828956448/995/2/')));
    expect(expectationStrategy.analyze(o)[0]).toMatchObject({
      shanten: 1,
      retreat: false,
      expectation: { liveOuts: 8 },
    });
    expect(expectationStrategy.choose(o)).toBe(noRetreatStrategy.choose(o));
    expect(expectationStrategy.analyze({ ...o, wallCount: 24 })[0]!.expectation).not.toBeNull();
    for (const state of [
      { ...o, wallCount: 20 },
      { ...o, knownCounts: Array(31).fill(4) },
      observe(turn(hand('313152/1782/8878/'))),
      observe(turn(hand('1122334455667///1'))),
    ]) {
      const rows = expectationStrategy.analyze(state);
      expect(rows.every((r) => r.expectation === null && r.priorities.every(Number.isFinite))).toBe(
        true,
      );
      expect(rows.map((r) => r.tileId)).toEqual(
        noRetreatStrategy.analyze(state).map((r) => r.tileId),
      );
    }
    expect(() => expectationStrategy.choose({ ...o, legalDiscards: [] })).toThrow(
      'No legal discard',
    );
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
    expect(expectationStrategy.analyze(observe(altered))).toEqual(
      expectationStrategy.analyze(observe(game)),
    );
    expect(noRetreatStrategy.analyze(observe(altered))).toEqual(
      noRetreatStrategy.analyze(observe(game)),
    );
    expect(searchStrategy.analyze(observe(altered))).toEqual(searchStrategy.analyze(observe(game)));
    expect(speedStrategy.analyze(observe(altered))).toEqual(speedStrategy.analyze(observe(game)));
    expect(decideDiscardTurn(altered, tingfengStrategy).action).toEqual(
      decideDiscardTurn(game, tingfengStrategy, Math.random, true).action,
    );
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
