import { describe, it, expect, vi } from 'vitest';
import { createGame } from '../src/index.js';
import { createAiObservation } from '../src/ai/observation.js';
import { yuque142Turns } from '../src/ai/offense.js';
import { extend as b } from '../src/ai/v15/b.js';
import { extend, compare, routes } from '../src/ai/v15/c.js';
const previous = b(yuque142Turns()),
  c = extend(previous),
  random = () => 0.5;
function fixture(shape: string, flowers = 4, meldCount = 2) {
  const g = createGame({ ruleSetId: 'nanjing-open' }),
    pool = [...g.wall];
  function take(r: string) {
    const prefix =
      r === 'E'
        ? 'wind-east'
        : r === 'W'
          ? 'wind-west'
          : Number(r)
            ? `tong-${r}`
            : `wan-${r.charCodeAt(0) - 96}`;
    const i = pool.findIndex((t) => t.id.startsWith(prefix + '-'));
    if (i < 0) throw Error(prefix);
    const tile = pool.splice(i, 1)[0]!;
    if (tile.category === 'flower') throw Error(prefix);
    return tile;
  }
  const melds = ['9', '7'].slice(0, meldCount).map((r, i) => {
    const tiles = [take(r), take(r), take(r)];
    return {
      type: 'peng' as const,
      id: `meld-${i + 1}`,
      tiles,
      fromPlayerIndex: i + 1,
      claimedTileId: tiles[0]!.id,
    };
  });
  const hand = [...shape].map(take),
    blooms = pool.filter((t) => t.category === 'flower'),
    ordinary = pool.filter((t) => t.category !== 'flower');
  g.players[0] = { ...g.players[0]!, hand, melds, flowers: blooms.splice(0, flowers) };
  for (const i of [1, 2, 3])
    g.players[i] = { ...g.players[i]!, hand: ordinary.splice(0, 13), flowers: blooms.splice(0, 3) };
  g.wall = [...ordinary, ...blooms];
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.currentPlayerIndex = 0;
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: g.players[0]!.seat };
  g.selfDrawProvenance = { source: 'wall-head', tileId: hand.at(-1)!.id, playerIndex: 0 };
  return g;
}
function report(shape = '1122EEef', flowers = 4, meldCount = 2) {
  const o = createAiObservation(fixture(shape, flowers, meldCount));
  const result = compare(o, 'tong-1-1');
  if (!('rows' in result)) throw Error(result.reason);
  return result;
}
const discard = (tileId: string) => ({ type: 'DISCARD_TILE', tileId });
describe('C development', () => {
  it.each<[string, number, string, string]>([
    ['112244EEabW556', 0, 'wan-1-1', 'wind-west-1'],
    ['1122EEef444', 1, 'tong-1-1', 'wan-5-1'],
    ['1122EEef', 2, 'tong-1-1', 'wan-5-1'],
  ])('changes a real legal discard for %s', (shape, n, before, after) => {
    const g = fixture(shape, 4, n);
    const legal = createAiObservation(g).legalDiscards;
    expect(previous.discard(g, random).action).toEqual(discard(before));
    const result = c.discard(g, random, true);
    expect(result.action).toEqual(discard(after));
    expect(result.fallback).toBeFalsy();
    expect(legal.some((t) => t.id === after)).toBe(true);
    expect(result.analysis).toMatchObject({
      baseline: before,
      chosen: after,
      reason: 'development',
      distance: 1,
    });
  });
  it('compares fewer live draws and prices overlapping wind/pung and mixed routes just once', () => {
    const r = report();
    const base = r.rows[0]!,
      chosen = r.rows.find((x) => x.tileId === r.chosen)!;
    expect(
      [base, chosen].map((x) =>
        x.branches.reduce((n, b) => n + (b.kind === 'structure' ? b.unknown : 0), 0),
      ),
    ).toEqual([16, 10]);
    expect(chosen.targets).toEqual(
      expect.arrayContaining(
        ['mixed-one-suit', 'all-pungs'].map((name) =>
          expect.objectContaining({ name, shanten: 1 }),
        ),
      ),
    );
    for (const row of r.rows)
      for (const branch of row.branches) expect(branch.discard).not.toBe(row.tileId);
    const draws = chosen.branches.filter((x) => x.index === 18);
    expect(draws).toHaveLength(1);
    expect(draws[0]).toMatchObject({
      unknown: 2,
      discard: 'wan-6-1',
      waits: [
        { index: 19, unknown: 2 },
        { index: 27, unknown: 2 },
      ],
    });
    expect(draws[0]!.value).toBeCloseTo((4 * (480 + 3 * 0.35 * 160)) / 1000);
    expect(base.branches.find((x) => x.index === 4)).toMatchObject({
      kind: 'conversion',
      unknown: 3,
      discard: 'wan-6-1',
      width: 6,
      value: 0.15,
    });
  });
  it('rejects small waits without four flowers, preserving a qualifying alternative', () => {
    const full = report(),
      short = report('1122EEef', 0);
    expect(full.rows[0]!.branches.find((x) => x.index === 3)!.value).toBeGreaterThan(0);
    expect(short.rows[0]!.branches.find((x) => x.index === 3)!.value).toBe(0);
    expect(
      short.rows.find((x) => x.tileId === short.chosen)!.branches.find((x) => x.index === 18)!
        .value,
    ).toBeGreaterThan(0);
    expect(c.discard(fixture('145EE68e', 4), random).action).toEqual(discard('tong-8-1'));
    expect(c.discard(fixture('145EE68e', 0), random).action).toEqual(discard('wan-5-1'));
  });
  it('backs off when east runs out or the wall turns late', () => {
    const o = createAiObservation(fixture('1122EEef')),
      id = 'tong-1-1';
    const dead = compare(
      { ...o, knownCounts: o.knownCounts.map((n, i) => (i === 27 ? 4 : n)) },
      id,
    );
    expect(dead).toMatchObject({ chosen: id, reason: 'retain' });
    if (!('rows' in dead)) throw Error(dead.reason);
    expect(dead.rows.every((x) => x.branches.every((b) => b.index !== 27))).toBe(true);
    for (const left of [0, 15, 16])
      expect(compare({ ...o, wallCount: 20 - o.visibleFlowers + left }, id).chosen).toBe(
        left < 16 ? id : 'wan-5-1',
      );
  });
  it('projects two-away branches without crediting a terminal receipt', () => {
    for (const flowers of [0, 4]) {
      const o = createAiObservation(fixture('1122E58a', flowers, 2));
      const r = compare(o, 'wind-east-1');
      if (!('rows' in r)) throw Error(r.reason);
      expect(r).toMatchObject({ distance: 2, quotes: 0, restricted: flowers === 0 });
      const values = r.rows.flatMap((x) => x.branches.map((b) => b.value));
      expect(values).toContain(1.6);
      expect(values).toContain(flowers ? 1 : 0.4);
    }
  });
  it('counts a quad as two pairs but not an exhausted singleton', () => {
    const o = createAiObservation(fixture('1111446688EEab', 0, 0));
    const after = { ...o, hand: o.hand.slice(0, -1) };
    expect(routes(after)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'seven-pairs', shanten: 0, improving: 1 }),
        expect.objectContaining({ name: 'mixed-one-suit', shanten: 1 }),
      ]),
    );
    expect(
      routes({ ...after, knownCounts: o.knownCounts.map((n, i) => (i === 0 ? 4 : n)) }).find(
        (r) => r.name === 'seven-pairs',
      )?.shanten,
    ).toBe(1);
  });
  it('skips the entire comparison when over budget, preserves a sole entity and rejects illegal input', () => {
    const o = createAiObservation(fixture('112244EEabW58d', 4, 0)),
      id = 'wind-west-1';
    expect(compare(o, id)).toEqual({ chosen: id, reason: 'budget' });
    expect(compare({ ...o, legalDiscards: [o.hand[1]!] }, o.hand[1]!.id).chosen).toBe(
      o.hand[1]!.id,
    );
    expect(() => compare(o, 'missing')).toThrow('Illegal C baseline');
  });
  it('ignores hidden permutations and enumeration order; calls previous once without extra randomness', () => {
    const g = fixture('1122EEef'),
      o = createAiObservation(g);
    expect(compare({ ...o, legalDiscards: [...o.legalDiscards].reverse() }, 'tong-1-1')).toEqual(
      report(),
    );
    const spy = vi.fn(previous.discard),
      turns = extend({ ...previous, discard: spy });
    expect(turns.reaction).toBe(previous.reaction);
    const rng = vi.fn(random),
      control = vi.fn(random);
    previous.discard(g, control);
    const regular = turns.discard(g, rng);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(rng.mock.calls).toEqual(control.mock.calls);
    const debug = c.discard(g, random, true);
    expect(regular.action).toEqual(debug.action);
    const p = g.players[1]!;
    g.players[1] = { ...p, hand: [...p.hand].reverse() };
    g.wall = [...g.wall].reverse();
    expect(c.discard(g, random, true).analysis).toEqual(debug.analysis);
  });
  it('leaves a legal win and B ready decisions intact', () => {
    const win = fixture('123456EE');
    expect(c.discard(win, random).action.type).toBe('DECLARE_SELF_DRAW_HU');
    const ready = fixture('123456Ee');
    expect(c.discard(ready, random, true)).toEqual(previous.discard(ready, random, true));
  });
});
