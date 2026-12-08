import { describe, expect, it } from 'vitest';
import {
  createAiObservation,
  createGame,
  createNanjingMahjongDeck,
  evaluateDiscards,
  getRoomBot,
  roomBotOptions,
} from '../src/index.js';
import type { Meld, OrdinaryHandTile } from '../src/index.js';
import {
  balancedStrategy,
  balancedTurns,
  classifyOneAway,
  defendBalanced,
  oneAwayQuality,
  sameWaits,
} from '../src/ai/balanced-defense.js';
import { defendDiscard, publicThreats } from '../src/ai/defense.js';
import { decideV12DiHu } from '../src/ai/kong.js';

const deck = createNanjingMahjongDeck();
const tile = (face: string, copy = 1) =>
  deck.find((t) => t.id === `${face}-${copy}`) as OrdinaryHandTile;
function meld(f: string, source = 0, type: Meld['type'] = 'peng'): Meld {
  return {
    id: f,
    type,
    tiles: [1, 2, 3, 4].slice(0, type === 'peng' ? 3 : 4).map((i) => tile(f, i)),
    ...(type === 'an-gang' ? {} : { fromPlayerIndex: source, claimedTileId: tile(f).id }),
  };
}
function game(pattern: string, open = false) {
  const g = createGame();
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', playerIndex: 0, seat: 'east' };
  const counts = new Map<string, number>();
  const hand = pattern.split('/').flatMap((s, i) =>
    Array.from(s, (r) => {
      const f =
        i === 3
          ? 'wind-' + ['east', 'south', 'west', 'north'][Number(r) - 1]
          : ['wan', 'tiao', 'tong'][i] + '-' + r;
      const n = (counts.get(f) ?? 0) + 1;
      counts.set(f, n);
      return tile(f, n);
    }),
  );
  g.players[0] = {
    ...g.players[0]!,
    hand,
    flowers: deck.filter((t) => t.category === 'flower').slice(0, 1),
    melds: open ? [meld('wan-8', 2)] : [],
  };
  g.players[1] = { ...g.players[1]!, melds: [meld('wind-west'), meld('wind-north')] };
  const known = new Set(
    g.players.flatMap((p) =>
      [...p.hand, ...p.flowers, ...p.melds.flatMap((m) => m.tiles)].map((t) => t.id),
    ),
  );
  g.wall = deck.filter((t) => !known.has(t.id)).slice(0, 50);
  return g;
}
function river(g: ReturnType<typeof game>, tiles: OrdinaryHandTile[]) {
  g.players[2] = { ...g.players[2]!, discardPile: tiles.map((tile) => ({ tile })) };
}
function inspect(g: ReturnType<typeof game>, preferred?: string) {
  const o = createAiObservation(g),
    threats = publicThreats(g, 0),
    ranked = evaluateDiscards(o);
  const old = defendDiscard(o, threats, preferred),
    decision = defendBalanced(o, threats, preferred);
  const base = ranked.find((c) => c.tileId === old.baseline)!;
  return { o, threats, ranked, base, old, decision };
}
const ready = '123/12356/456/112',
  good = '12345/2348/568/11',
  seven = '1122/3344/5578/12';
describe('AI_V1_3_1 locked third mouth', () => {
  it('publishes the exact benchmark decision entry points for the same version', () => {
    const bot = getRoomBot('1.3.1');
    expect(bot && 'turns' in bot && bot.turns.reaction).toBe(balancedTurns.reaction);
    expect(bot && 'turns' in bot && bot.turns.discard).toBe(balancedTurns.discard);
    expect(bot && 'turns' in bot && bot.turns.diHu).toBe(decideV12DiHu);
    expect(roomBotOptions().map(({ version }) => version)).toEqual(['1.0.1', '1.3.1']);
    expect(roomBotOptions('off').map(({ version }) => version)).toEqual(['1.0.1']);
    expect(roomBotOptions('only').map(({ version }) => version)).toEqual(['1.3.1']);
  });
  it('keeps the actual offensive discard when the only lower risk discard breaks a legal live wait', () => {
    const g = game(ready);
    const { base, old, decision } = inspect(g);
    expect(base.legalUnknown).toBe(8);
    expect(old.chosen).not.toBe(base.tileId);
    expect(decision.chosen).toBe(base.tileId);
    expect(decision.risk.third).toBeGreaterThan(old.risk.third);
    expect(balancedTurns.discard(g).action).toEqual({ type: 'DISCARD_TILE', tileId: base.tileId });
  });
  it.each([
    [ready, ['locked-two', 'live-wait']],
    [good, ['locked-two', 'evaluated-one-away', 'good-one-away']],
  ] as const)(
    'observes existing defense branches without changing the decision for %s',
    (pattern, expected) => {
      const g = game(pattern);
      const branches: string[] = [];
      const actual = balancedTurns.discard(g, undefined, false, undefined, (branch) =>
        branches.push(branch),
      );
      expect(actual).toEqual(balancedTurns.discard(g));
      expect(branches).toEqual(expect.arrayContaining([...expected]));
    },
  );
  it('finds an equivalent safer alternative even when the safest discard is not equivalent', () => {
    const g = game('1234/12356/456/11');
    river(g, [tile('wan-4', 2), tile('wind-east', 3)]);
    const { ranked, base, decision, old } = inspect(g, 'wan-1-1');
    expect(old.chosen).toBe('wind-east-1');
    expect(decision.chosen).toBe('wan-4-1');
    expect(
      sameWaits(
        base,
        ranked.find((c) => c.tileId === decision.chosen)!,
      ),
    ).toBe(true);
    expect(decision.risk.third).toBe(1);
  });
  it('rejects fewer legal waits, fewer copies, and loss of discard-only eligibility', () => {
    const g = game('111234/3345/678/1');
    const { base, ranked, decision } = inspect(g);
    const shrunk = ranked.find((c) => c.tileId === 'tiao-3-1')!;
    expect(shrunk.legalUnknown).toBeGreaterThan(0);
    expect(shrunk.legalUnknown).toBeLessThan(base.legalUnknown);
    expect(decision.chosen).toBe(base.tileId);
    expect(sameWaits(base, shrunk)).toBe(false);
    expect(
      sameWaits(base, {
        ...base,
        legalWaits: base.legalWaits.map((w) => ({ ...w, unknown: w.unknown - 1 })),
      }),
    ).toBe(false);
    expect(sameWaits(base, { ...base, discardWaits: [] })).toBe(false);
  });
  it('open small hand is not protected at one hard flower but is at four', () => {
    const g = game('/12356/456/112', true);
    const before = inspect(g);
    expect(before.base).toMatchObject({ shanten: 0, legalUnknown: 0 });
    expect(before.decision.chosen).toBe(before.old.chosen);
    expect(before.old.chosen).not.toBe(before.base.tileId);
    g.players[0] = {
      ...g.players[0]!,
      flowers: deck.filter((t) => t.category === 'flower').slice(0, 4),
    };
    const after = inspect(g);
    expect(after.base.legalUnknown).toBeGreaterThan(0);
    expect(after.decision.chosen).toBe(after.base.tileId);
  });
  it('known exhausted legal waits do not protect structural tenpai', () => {
    const g = game(ready);
    river(
      g,
      ['tiao-4', 'tiao-7'].flatMap((f) => [1, 2, 3, 4].map((i) => tile(f, i))),
    );
    const { base, old, decision } = inspect(g, 'wind-south-1');
    expect(base.shanten).toBe(0);
    expect(base.legalUnknown).toBe(0);
    expect(base.legalWaits.length).toBeGreaterThan(0);
    expect(decision.chosen).toBe(old.chosen);
    expect(old.chosen).not.toBe(base.tileId);
  });
  it('attacks with high E and Q without requiring a big pattern', () => {
    const { o, base, old, decision } = inspect(game(good));
    const m = oneAwayQuality(o, base);
    expect(base.shanten).toBe(1);
    expect(m).toMatchObject({ E: 15, Q: 112 / 15, conversion: 1, bigShare: 0 });
    expect(old.chosen).not.toBe(base.tileId);
    expect(decision.chosen).toBe(base.tileId);
  });
  it('values seven pairs by its live branches and natural payment, not just its label', () => {
    const g = game(seven);
    const { o, base, old, decision } = inspect(g);
    expect(base.sevenPairs).toBe(1);
    expect(oneAwayQuality(o, base)).toEqual({
      E: 9,
      Q: 3,
      conversion: 1,
      bigShare: 1,
      receipt: 372,
    });
    expect(old.chosen).not.toBe(base.tileId);
    expect(decision.chosen).toBe(base.tileId);
    river(
      g,
      ['tong-8', 'wind-east', 'wind-south'].flatMap((f) => [2, 3].map((i) => tile(f, i))),
    );
    const poor = inspect(g, base.tileId);
    const m = oneAwayQuality(poor.o, poor.base);
    expect(poor.base.sevenPairs).toBe(1);
    expect(m.E).toBeLessThan(8);
    expect(m.Q).toBeLessThan(2);
    expect(classifyOneAway(m)).toBe('普通一向听');
    expect(poor.decision.chosen).toBe(poor.old.chosen);
  });
  it('keeps strong defense for a low-E low-Q ordinary hand', () => {
    const g = game('1237/1238/57/1122');
    river(g, [tile('wind-east', 3), tile('wind-south', 3), tile('tong-6')]);
    const { o, base, old, decision } = inspect(g);
    const m = oneAwayQuality(o, base);
    expect(base.shanten).toBe(1);
    expect(m.E).toBeLessThan(11);
    expect(m.Q).toBeLessThan(4);
    expect(m.bigShare).toBe(0);
    expect(old.chosen).not.toBe(base.tileId);
    expect(decision.chosen).toBe(old.chosen);
  });
  it.each(['1134569///1122', '11335577999///'])(
    'recognizes a realizable mixed/pure suit with one hard flower: %s',
    (s) => {
      const { o, base, decision, old } = inspect(game(s, true));
      const m = oneAwayQuality(o, base);
      expect(base.shanten).toBe(1);
      expect(m.bigShare).toBe(1);
      expect(classifyOneAway(m)).toBe('可信大牌一向听');
      expect(decision.chosen).toBe(base.tileId);
      expect(old.chosen).not.toBe(base.tileId);
    },
  );
  it('discounts an open all-pungs route: only its legal branches contribute quality', () => {
    const { o, base, decision, old } = inspect(game('111/33/5566/12', true));
    const m = oneAwayQuality(o, base);
    expect(m).toMatchObject({ E: 14, Q: 24 / 14, conversion: 6 / 14, bigShare: 1, receipt: 252 });
    expect(old.chosen).not.toBe(base.tileId);
    expect(decision.chosen).toBe(old.chosen);
  });
  it('keeps V1.3 on an empty wall even with a good one-away shape', () => {
    const g = game(good);
    g.wall = [];
    const { base, decision, old } = inspect(g);
    expect(old.chosen).not.toBe(base.tileId);
    expect(decision.chosen).toBe(old.chosen);
  });
  it('includes each threshold exactly and does not round up borderline cases', () => {
    const m = { E: 8, Q: 2, conversion: 0.5, bigShare: 0.5, receipt: 168 };
    expect(classifyOneAway(m)).toBe('可信大牌一向听');
    for (const k of ['E', 'Q', 'conversion', 'bigShare', 'receipt'] as const)
      expect(classifyOneAway({ ...m, [k]: m[k] - 0.01 })).toBe('普通一向听');
    const plain = { ...m, E: 11, Q: 4, bigShare: 0 };
    expect(classifyOneAway(plain)).toBe('好型一向听');
    expect(classifyOneAway({ ...plain, E: 10 })).toBe('普通一向听');
    expect(classifyOneAway({ ...plain, Q: 3.999 })).toBe('普通一向听');
  });
  it.each([
    ['1134/2256/7789/12', 2],
    ['1259/1259/1459/12', 5],
  ] as const)('retains full defense on %s', (s, shanten) => {
    const { base, old, decision } = inspect(game(s), 'wind-east-1');
    expect(base.shanten).toBe(shanten);
    expect(decision.chosen).toBe(old.chosen);
  });
  it('drops the targeted policy immediately on mixed sources; preserves ordinary risks', () => {
    const g = game(ready);
    expect(inspect(g).threats[0]?.lockedThird).toBe(true);
    g.players[1] = { ...g.players[1]!, melds: [...g.players[1]!.melds, meld('tong-9', 2)] };
    const after = inspect(g);
    expect(after.threats[0]).toMatchObject({
      lockedThird: false,
      third: false,
      fourth: false,
      pungs: true,
    });
    expect(after.decision.chosen).toBe(after.old.chosen);
  });
  it.each(['active', 'unassigned'] as const)('does not relax %s mouth defense', (status) => {
    const g = game(ready);
    g.players[1] = {
      ...g.players[1]!,
      melds:
        status === 'active'
          ? [...g.players[1]!.melds, meld('tong-9')]
          : [meld('wind-west', 0, 'an-gang'), meld('wind-north', 0, 'an-gang')],
    };
    const { base, threats, old, decision } = inspect(g);
    expect(threats[0]).toMatchObject({
      lockedThird: false,
      fourth: status === 'active',
      third: status === 'unassigned',
    });
    expect(decision.chosen).toBe(old.chosen);
    expect(decision.chosen).not.toBe(base.tileId);
  });
  it.each(['pure', 'rack'] as const)(
    'never bypasses independent %s even to preserve legal waits',
    (kind) => {
      const g = game('1234/12356/456/11');
      if (kind === 'pure')
        g.players[2] = {
          ...g.players[2]!,
          melds: ['wan-6', 'wan-7', 'wan-9'].map((f, i) => meld(f, i === 1 ? 3 : 1)),
        };
      else g.globalRacks = { 2: { active: true, tile: tile('wan-2'), wait: tile('tong-1') } };
      const { base, decision } = inspect(g, 'wan-1-1');
      expect(base.legalUnknown).toBe(8);
      expect(decision.chosen).not.toBe(base.tileId);
      expect(decision.risk.hard).toBe(0);
    },
  );
  it('uses only lengths of private opponent hands and wall when evaluating one away', () => {
    const g = game(good);
    const expected = balancedTurns.discard(g).action;
    const lengthOnly = <T>(arr: T[]) =>
      new Proxy(arr, {
        get: (a, k) => {
          if (k === 'length') return a.length;
          throw Error('private tile read');
        },
      });
    g.players = g.players.map((p, i) => (i ? { ...p, hand: lengthOnly([...p.hand]) } : p));
    g.wall = lengthOnly([...g.wall]);
    const o = balancedStrategy.observe(g);
    expect(balancedStrategy.choose(o)).toBe('tiao-8-1');
    expect(balancedTurns.discard(g).action).toEqual(expected);
  });
});
