import { describe, expect, it } from 'vitest';
import { createNanjingMahjongDeck } from '../src/index.js';
import { countFaces, faceIndex } from '../src/ai/shanten.js';
import { expectationStrategy } from '../src/ai/tingfeng-expectation.js';
import {
  plainPace,
  plainStrategy,
  paceStrategy,
  pacePeng,
  estimatePace,
} from '../src/ai/tingfeng/pace.js';
import { chooseRoute, routePeng, routeStrategy } from '../src/ai/tingfeng/routes.js';
import type { AiObservation } from '../src/ai/observation.js';

const deck = createNanjingMahjongDeck();
const flowers = deck.filter((t) => t.category === 'flower');
const tiles = deck.filter((t) => t.category !== 'flower');
const copies = (index: number) => tiles.filter((t) => faceIndex(t) === index);
function observe(shape: string, hard = 0): AiObservation {
  const hand = shape
    .split('/')
    .flatMap((s, g) =>
      [...s].map(
        (r, i) => copies(9 * g + Number(r) - 1)[[...s.slice(0, i)].filter((x) => x === r).length]!,
      ),
    );
  return {
    hand,
    legalDiscards: hand,
    flowers: flowers.slice(0, hard),
    melds: [],
    allMelds: [],
    playerIndex: 1,
    dealerIndex: 0,
    knownCounts: countFaces(hand),
    wallCount: 60,
    visibleFlowers: 8,
    opponentHandCount: 39,
  };
}
function offer(o: AiObservation, i: number) {
  const knownCounts = o.knownCounts.slice();
  knownCounts[i]!++;
  return { ...o, knownCounts, legalDiscards: [], tile: copies(i).at(-1)!, source: 0 };
}
describe('听风 V1.4 做牌', () => {
  it.each([
    ['1122/3344/558/12', 'seven-pairs'],
    ['1111/3344/558/12', 'seven-pairs'],
    ['111/3344/667/123', 'all-pungs'],
    ['111/334/567/1234', 'ordinary'],
    ['22/8833/446/1234', 'all-pungs'],
    ['55/993/4467/1123', 'all-pungs'],
    ['55/9933/446/1234', 'seven-pairs'],
    ['12345678/34/79/1', 'ordinary'],
    ['12345678/34/7/12', 'one-suit'],
    ['1234567899/34/7/', 'one-suit'],
  ])('%s chooses %s', (shape, kind) => {
    expect(chooseRoute(observe(shape)).kind).toBe(kind);
  });
  it('excludes exhausted edge pairs and keeps seven pairs ahead of a flush', () => {
    const o = observe('22/8833/446/1234');
    const knownCounts = o.knownCounts.slice();
    knownCounts[1] = 4;
    expect(chooseRoute({ ...o, knownCounts }).kind).toBe('seven-pairs');
    expect(chooseRoute(observe('1122334455/6/7/1')).kind).toBe('seven-pairs');
    expect(routePeng(offer(observe('1122334455/6/7/1', 4), 0)).chosen).toBe('pass');
  });
  it('can sacrifice ordinary shanten for pungs with four pairs', () => {
    const rows = routeStrategy.analyze(observe('11337799/456/234/'));
    expect(Math.min(...rows.map((r) => r.standard))).toBe(1);
    expect(rows[0]).toMatchObject({
      route: { kind: 'all-pungs' },
      standard: 2,
      targetShanten: 4,
      rawOuts: 23,
      weightedOuts: 47,
    });
    expect(rows[0]!.outs.filter((f) => f.weight === 4)).toHaveLength(4);
  });
  it('keeps a legal live wait even if it would rather pursue pairs', () => {
    const rows = routeStrategy.analyze(observe('112233/44556/789/'));
    expect(rows[0]!.legalUnknown).toBeGreaterThan(0);
  });
  it('uses the threshold for ordinary advances and refuses a non-advance', () => {
    const h = '11/34567/123/224';
    expect(routePeng(offer(observe(h, 3), 0)).chosen).toBe('pass');
    const p = routePeng(offer(observe(h, 4), 0));
    expect(p.chosen).toBe('peng');
    expect(p.after).toBeLessThan(p.before);
    expect(p.plannedDiscard).toBeDefined();
    expect(routePeng(offer(observe('1123/45678/123/4', 4), 0)).chosen).toBe('pass');
  });
  it('claims for a zero-flower flush or pungs but refuses an off-suit meld', () => {
    expect(routePeng(offer(observe('11234789/4//2234'), 0)).chosen).toBe('peng');
    expect(routePeng(offer(observe('12345789/44//123', 4), 12)).chosen).toBe('pass');
    expect(routePeng(offer(observe('22/8833/446/1234'), 1)).chosen).toBe('peng');
    const o = observe('22/8833/446/1234');
    const knownCounts = o.knownCounts.slice();
    knownCounts[1] = 3;
    expect(routePeng(offer({ ...o, knownCounts }, 1)).chosen).toBe('peng');
  });
  it('passes when every post-claim wait is exhausted and protects live waits', () => {
    const o = observe('11/34567/123/224', 4);
    const knownCounts = o.knownCounts.slice();
    for (const rank of [2, 5, 8]) knownCounts[9 + rank - 1] = 4;
    expect(routePeng(offer({ ...o, knownCounts }, 0)).chosen).toBe('pass');
    expect(routePeng(offer(observe('11/345678/123/22', 4), 0)).chosen).toBe('pass');
  });
  it('uses callable advances on both a flush and an all-pungs hand', () => {
    for (const shape of ['11234567/15/7/223', '22/8833/4467/1234']) {
      const o = observe(shape);
      const best = routeStrategy.analyze(o)[0]!;
      expect(best.weightedOuts).toBeGreaterThan(best.rawOuts);
      const hand = o.hand.filter((t) => t.id !== best.tileId);
      for (const f of best.outs.filter((f) => f.weight === 4)) {
        expect(routePeng(offer({ ...o, hand }, f.index)).chosen).toBe('peng');
      }
    }
  });
  it('counts a callable pair four times and keeps the original physical counts', () => {
    const h = '11/34567/123/2234';
    for (const hard of [3, 4]) {
      const o = observe(h, hard);
      const row = routeStrategy.analyze(o).find((r) => r.tileId === o.hand.at(-1)!.id)!;
      expect(row.outs.find((f) => f.index === 0)).toMatchObject({
        copies: 2,
        weight: hard === 4 ? 4 : 1,
      });
      expect(row.weightedOuts).toBe(
        row.rawOuts + 3 * row.outs.filter((f) => f.weight === 4).reduce((n, f) => n + f.copies, 0),
      );
      expect(routeStrategy.choose(o)).toBe(routeStrategy.analyze(o, false)[0]!.tileId);
    }
  });
});

describe('听风 V1.4.1 可碰进张', () => {
  it('separates a draw from three optional calls, excluding slower and dead branches', () => {
    const result = estimatePace(100, [
      { index: 0, copies: 2, draw: 4, peng: 6 },
      { index: 1, copies: 2, draw: 8, peng: 30 },
      { index: 2, copies: 4, draw: null, peng: null },
    ]);
    expect(result.weightedOuts).toBe(10);
    expect(result.total).toBeCloseTo(10 + (2 * 4 + 2 * 8 + 6 * 6) / 10);
    expect(estimatePace(10, []).total).toBeNull();
  });

  it('changes the actual waiting time at four hard flowers', () => {
    const h = '11/34567/123/2234';
    for (const hard of [3, 4]) {
      const o = observe(h, hard);
      const row = paceStrategy.analyze(o).find((c) => c.tileId === o.hand.at(-2)!.id)!;
      const weight = hard === 4 ? 27 : 15;
      expect(row.pace?.weightedOuts).toBe(weight);
      expect(row.pace?.before).toBeCloseTo(110 / weight);
      expect(row.pace?.total).toBeCloseTo(
        110 / weight + (((weight - 11) * 109) / 44 + (11 * 109) / 16) / weight,
      );
      expect(row.rawOuts).toBe(15);
      expect(
        pacePeng(offer({ ...o, hand: o.hand.slice(0, -2).concat(o.hand.slice(-1)) }, 0)).chosen,
      ).toBe(hard === 4 ? 'peng' : 'pass');
    }
  });
  it('takes the faster line despite fewer immediately weighted outs', () => {
    const o = observe('345/678/5688/3344', 4);
    const [best, ...others] = paceStrategy.analyze(o);
    expect(routeStrategy.choose(o)).toBe('tong-5-1');
    expect(best!.tileId).toBe('tong-8-1');
    expect(best!.pace).toMatchObject({ weightedOuts: 24, total: 9.125 });
    const old = others.find((r) => r.tileId === 'tong-5-1')!;
    expect(old.pace!.weightedOuts).toBe(28);
    expect(old.pace!.total).toBeCloseTo(10.74107);
    expect(paceStrategy.analyze(o, false)[0]!.tileId).toBe(best!.tileId);
  });
  it('values the same tile as a six-out draw or a one-out peng and passes', () => {
    const o = observe('444569/2223445//4', 4);
    const best = paceStrategy.analyze(o)[0]!;
    const branch = best.pace!.branches.find((b) => b.index === 12)!;
    expect(branch.draw).toBeCloseTo(109 / 24);
    expect(branch.peng).toBeCloseTo(109 / 4);
    expect(branch.call).toBe(false);
    expect(best.pace!.weightedOuts).toBe(25);
    expect(best.baseline.weightedOuts).toBe(31);
    const reaction = offer(observe('444569/2223445//', 4), 12);
    expect(routePeng(reaction).chosen).toBe('peng');
    expect(pacePeng(reaction)).toMatchObject({
      chosen: 'pass',
      pengTurns: 27.5,
      plannedDiscard: undefined,
    });
  });
  it('discovers a new callable pair only after advancing from two away', () => {
    const o = observe('123/456/1567/1234', 4);
    const best = paceStrategy.analyze(o)[0]!;
    expect(best.targetShanten).toBe(2);
    expect(best.pace!.hasPeng).toBe(true);
    expect(best.pace!.branches.every((b) => b.peng === null)).toBe(true);
    expect(best.pace!.total).toBeCloseTo(20.92844);
  });
  it('accepts a terminal three-pure claim with no discard plan', () => {
    const o = observe('11/8/7/');
    const melds = [2, 3, 4].map((i) => ({
      id: 'group-' + i,
      type: 'peng' as const,
      tiles: copies(i).slice(0, 3),
      fromPlayerIndex: 0,
      claimedTileId: copies(i)[0]!.id,
    }));
    const knownCounts = countFaces([...o.hand, ...melds.flatMap((m) => m.tiles)]);
    const hand = { ...o, melds, allMelds: melds, knownCounts };
    expect(pacePeng(offer(hand, 0))).toMatchObject({ chosen: 'peng', plannedDiscard: undefined });
  });
  it('preserves seven pairs, live waits, the flower gate and strict advances', () => {
    for (const [h, hard] of [
      ['1122334455/6/7/1', 4],
      ['11/345678/123/22', 4],
      ['11/34567/123/224', 3],
      ['1123/45678/123/4', 4],
    ] as const) {
      expect(pacePeng(offer(observe(h, hard), 0)).chosen).toBe('pass');
    }
    const o = observe('112233/44556/789/');
    expect(paceStrategy.choose(o)).toBe(routeStrategy.choose(o));
  });
  it('uses the speed estimate on flushes and all pungs without a flower requirement', () => {
    for (const h of ['11234567/15/7/223', '22/8833/4467/1234']) {
      const o = observe(h);
      const rows = paceStrategy.analyze(o);
      const best = rows[0]!;
      expect(best.pace?.total).toBeGreaterThan(0);
      expect(best.pace?.weightedOuts).toBeGreaterThan(best.rawOuts);
      expect(best.pace?.total).toBe(
        Math.min(
          ...rows
            .filter((r) => r.targetShanten === best.targetShanten)
            .map((r) => r.pace?.total ?? Infinity),
        ),
      );
      expect(paceStrategy.choose(o)).toBe(best.tileId);
    }
  });
});

describe('听风平胡提速复建', () => {
  it('does not select a big route even when the full policy prefers it', () => {
    const o = observe('11234567/15/7/223', 4);
    expect(chooseRoute(o).kind).toBe('one-suit');
    expect(plainPace(o).every((r) => r.route.kind === 'ordinary')).toBe(true);
    const closed = observe('11234567/15/7/223', 3);
    expect(plainStrategy.choose(closed)).toBe(expectationStrategy.choose(closed));
  });
  it('uses the four-flower gate and compares both continuations even after receiving an offer', () => {
    for (const hard of [3, 4]) {
      const o = offer(observe('11/34567/123/224', hard), 0);
      const result = plainStrategy.peng(o);
      expect(result.chosen).toBe(hard === 4 ? 'peng' : 'pass');
      if (hard === 4) expect(o.hand.some((t) => t.id === result.plannedDiscard)).toBe(true);
    }
    expect(plainStrategy.peng(offer(observe('444569/2223445//', 4), 12)).chosen).toBe('pass');
    expect(plainStrategy.peng(offer(observe('11/345678/123/22', 4), 0)).chosen).toBe('pass');
  });
});
