import { describe, expect, it } from 'vitest';
import {
  createGame,
  applyAction,
  decideDiscardTurn,
  decideReactionTurn,
  createNanjingMahjongDeck,
  getRoomBot,
  decideBot,
  practiceStrategy,
} from '../src/index.js';
import { flowerChance, analyzePeng, pengStrategy } from '../src/ai/peng.js';
import { yuque151Strategy } from '../src/ai/yuque-151.js';
import { targetRoutes } from '../src/ai/peng-routes.js';
import { countFaces, faceIndex } from '../src/ai/shanten.js';
import type { Meld } from '../src/meld.js';
import { evaluateDiscards } from '../src/ai/discard.js';

const deck = createNanjingMahjongDeck();
const tiles = deck.filter((t) => t.category !== 'flower');
const flowers = deck.filter((t) => t.category === 'flower');
function hand(shape: string) {
  return shape
    .split('/')
    .flatMap((ranks, suit) =>
      [...ranks].map(
        (rank, i) =>
          tiles.filter((t) => faceIndex(t) === suit * 9 + Number(rank) - 1)[
            [...ranks.slice(0, i)].filter((r) => r === rank).length
          ]!,
      ),
    );
}
function meld(face: number, fromPlayerIndex = 0): Meld {
  const group = tiles.filter((t) => faceIndex(t) === face).slice(0, 3);
  return {
    id: 'meld-' + face,
    type: 'peng',
    tiles: group,
    fromPlayerIndex,
    claimedTileId: group[0]!.id,
  };
}
function example(shape: string, face: number, hard = 4, melds: Meld[] = [], source = 0) {
  const own = hand(shape);
  const tile = tiles.filter((t) => faceIndex(t) === face).at(-1)!;
  const knownCounts = countFaces([...own, ...melds.flatMap((m) => m.tiles), tile]);
  return {
    hand: own,
    melds,
    allMelds: melds,
    legalDiscards: [],
    playerIndex: 1,
    dealerIndex: 0,
    flowers: flowers.slice(0, hard),
    knownCounts,
    wallCount: 64,
    opponentHandCount: 39,
    visibleFlowers: 10,
    tile,
    source,
  };
}

describe('internal V1.1 peng', () => {
  it('uses physical capacity and fixed melds for target distances', () => {
    const o = example('11123///11', 27, 2, [meld(7), meld(8)]);
    const routes = targetRoutes(o);
    expect(routes.find((r) => r.name === 'mixed-one-suit')?.shanten).toBe(0);
    expect(routes.find((r) => r.name === 'all-pungs')!.shanten).toBeGreaterThan(0);
    expect(
      targetRoutes(example('11123///11', 27, 2, [meld(7), meld(10)])).some((r) =>
        r.name.includes('one-suit'),
      ),
    ).toBe(false);
  });
  it('handles consecutive flowers and finite opportunities', () => {
    expect(flowerChance(4, 0, 0, 0)).toBe(1);
    expect(flowerChance(3, 0, 8, 1)).toBe(0);
    expect(flowerChance(1, 2, 8, 4)).toBe(0);
    expect(flowerChance(2, 2, 4, 1)).toBeCloseTo(1 / 6);
    expect(flowerChance(3, 2, 4, 2)).toBeCloseTo(5 / 6);
    expect(flowerChance(3, 2, 4, 0)).toBe(0);
  });
  it('compares every discard without changing the hand or double counting the claim', () => {
    const o = example('11234/456/45/112', 0);
    const snapshot = structuredClone(o);
    const result = analyzePeng(o);
    expect(o).toEqual(snapshot);
    expect(result.candidates.length).toBe(
      new Set(o.hand.filter((t) => faceIndex(t) !== 0).map(faceIndex)).size,
    );
    expect(result.peng!.shanten).toBe(0);
    expect(result.peng!.legalUnknown).toBeGreaterThan(0);
    expect(result).toEqual(analyzePeng(o));
  });
  it('derives relative turns from draw order across seat zero', () => {
    const o = example('11234/456/45/112', 0);
    const outcomes = [0, 3, 2].map((source) => analyzePeng({ ...o, source }));
    expect(outcomes.map((r) => r.skippedOpponents)).toEqual([0, 1, 2]);
    expect(outcomes[0]!.pass.draws).toBeGreaterThanOrEqual(outcomes[2]!.pass.draws);
    const gains = outcomes.map((r) => r.pengValue - r.pass.value);
    expect(gains[0]).toBeLessThan(gains[1]!);
    expect(gains[1]).toBeLessThan(gains[2]!);
  });
  it('checks all one-step successors against the normal discard policy and weights by copies', () => {
    const o = example('11234/456/45/112', 0);
    const { pass, peng, chosen, plannedDiscard } = analyzePeng(o);
    expect(chosen).toBe('peng');
    expect(plannedDiscard).toBe('wind-south-1');
    expect(peng?.legalWaits.map((w) => [w.index, w.unknown])).toEqual([
      [20, 4],
      [23, 4],
    ]);
    expect(pass.second.branches.map((b) => [b.index, b.unknown])).toEqual(
      pass.effective.map((f) => [f.index, f.unknown]),
    );
    let weighted = 0;
    for (const branch of pass.second.branches) {
      const draw = tiles.find((t) => faceIndex(t) === branch.index && !o.hand.includes(t))!;
      const hand = [...o.hand, draw];
      const knownCounts = [...o.knownCounts];
      knownCounts[branch.index]!++;
      const expected = evaluateDiscards({
        ...o,
        hand,
        knownCounts,
        legalDiscards: hand,
        wallCount: o.wallCount - 1,
      })[0]!;
      expect([branch.discard, branch.shanten, branch.effective, branch.legalUnknown]).toEqual([
        expected.tileId,
        expected.shanten,
        expected.effectiveTileCount,
        expected.legalUnknown,
      ]);
      weighted += branch.unknown * branch.value;
    }
    expect(pass.second.value).toBeCloseTo(weighted / pass.effectiveTileCount);
  });
  it('compares a flexible one-away hand to the available single wait', () => {
    const o = example('11/123456/123/12', 0);
    const r = analyzePeng(o);
    expect(r.pass.shanten).toBe(1);
    // 56 per payer: a normal self-draw earns 3 × 60, not the packaged 170.
    expect(r.pass.routes.find((route) => route.name === 'standard')?.reward).toBeCloseTo(
      (3 * 60 + 3 * 0.25 * 60) / (1 + 3 * 0.25),
    );
    expect(r.pass.second.branches.length).toBeGreaterThan(1);
    const singleWait = r.candidates.find((candidate) => candidate.shanten === 0)!;
    expect(singleWait.legalWaits).toHaveLength(1);
    expect(singleWait.legalUnknown).toBe(3);
    expect(r.peng?.shanten).toBe(1);
    expect(r.peng!.value).toBeGreaterThan(singleWait.value);
    expect(r.drivers[0]?.metric).toBeTruthy();
  });
  it('prices the four-flower gate separately from closed, seven-pair and exempt routes', () => {
    const o = example('11234/456/45/112', 0, 3);
    const early = analyzePeng(o),
      late = analyzePeng({ ...o, wallCount: 4, visibleFlowers: 20 });
    const ready = early.peng!;
    expect(ready).toMatchObject({ shanten: 0, legalUnknown: 0 });
    expect(ready.flowerChance).toBeGreaterThan(late.peng!.flowerChance);
    expect(ready.outcomes.every((w) => w.conditional)).toBe(true);
    expect(ready.routes.find((r) => r.name === 'standard')!.gate).toBeCloseTo(ready.flowerChance);
    expect(early.pass.routes.every((r) => r.gate === 1)).toBe(true);
    expect(early.pengValue - early.pass.value).toBeGreaterThan(late.pengValue - late.pass.value);
    const pairs = analyzePeng({ ...o, flowers: flowers.slice(0, 2) });
    expect(pairs.pass.standard).toBeLessThan(
      pairs.pass.routes.find((r) => r.name === 'all-pungs')!.shanten,
    );
    const none = analyzePeng({ ...o, flowers: [] });
    expect(none.pass.routes.find((r) => r.name === 'standard')!.reward).toBeGreaterThan(
      pairs.pass.routes.find((r) => r.name === 'standard')!.reward,
    );
    expect(none.pass.value - none.pengValue).toBeGreaterThan(pairs.pass.value - pairs.pengValue);
  });
  it('scores legal overlapping pung and suit patterns on the same wait only once', () => {
    const melds = [meld(5), meld(8, 2)];
    for (const [shape, suit] of [
      ['11223///11', 'mixed-one-suit'],
      ['1155788', 'pure-one-suit'],
    ] as const) {
      const result = analyzePeng(example(shape, 0, 0, melds));
      const candidate = result.candidates.find((c) =>
        c.outcomes.some((w) => w.patterns.includes(suit) && w.patterns.includes('all-pungs')),
      )!;
      expect(candidate.legalUnknown).toBeGreaterThan(0);
      expect(candidate.routes.find((r) => r.name === suit)).toMatchObject({ shanten: 0, gate: 1 });
      expect(candidate.routes.find((r) => r.name === 'all-pungs')).toMatchObject({
        shanten: 0,
        gate: 1,
      });
      expect(new Set(candidate.outcomes.map((w) => w.index)).size).toBe(candidate.outcomes.length);
      expect(candidate.outcomes.every((w) => !w.conditional)).toBe(true);
      expect(candidate.natural).toBeGreaterThanOrEqual(candidate.ability * candidate.reward - 1e-8);
    }
    const dragon = analyzePeng(example('11122/3344/55/11', 1, 0));
    expect(
      dragon.pass.legalWaits.some(
        (w) => w.patterns.includes('dragon-seven-pairs') && w.patterns.includes('no-flower'),
      ),
    ).toBe(true);
    expect(dragon.peng!.sevenPairs).toBeNull();
  });
  it('tracks source lock, conflicting claims, same-shanten improvements and conditional package income', () => {
    const o = example('112/34/56/', 0, 2, [meld(7), meld(20)]);
    const same = analyzePeng(o),
      other = analyzePeng({ ...o, source: 2 });
    const p = same.peng!;
    expect(p.special.mouth).toEqual({ status: 'active', payerPlayerIndex: 0 });
    expect(other.peng!.special.mouth).toEqual({ status: 'invalid' });
    expect(other.peng!.special.mouthChance).toBe(0);
    expect(p.shanten).toBe(same.pass.shanten);
    expect(p.effectiveTileCount).toBeGreaterThan(same.pass.effectiveTileCount);
    expect(p.special.chance).toBeGreaterThan(0);
    expect(p.special.chance).toBeLessThan(1);
    expect(p.value).toBeCloseTo((1 - p.special.chance) * p.natural + p.special.value);
    expect(same.chosen).toBe('peng');
    expect(other.chosen).toBe('pass');
    expect(p.special.upgrades.every((u) => !u.restoresMenQing && u.realizedValue === 0)).toBe(true);
    const first = analyzePeng(example('11234/456/45/112', 0)).peng!;
    expect(first.special.upgrades[0]).toMatchObject({ restoresMenQing: true, realizedValue: 0 });
  });
  it('distinguishes formation, invalidation, and immediate fourth matching three-pure claim', () => {
    const forming = analyzePeng(example('11234/56//', 0, 3, [meld(7), meld(8, 2)]));
    expect(forming.peng?.special.pure).toBe('wan');
    expect(forming.terminal).toBe(false);
    const melds = [meld(5), meld(6, 2), meld(7, 3)];
    const forced = analyzePeng(example('1169///', 0, 4, melds));
    expect(forced.terminal).toBe(true);
    expect(forced.plannedDiscard).toBeUndefined();
    expect(forced.pengValue).toBe(830); // 276 × 3 = 828 → 830
    const broken = analyzePeng(example('2/11/3/', 9, 4, melds));
    expect(broken.pass.special.pure).toBe('wan');
    expect(broken.peng!.special.pure).toBeNull();
  });
  it('values only live global waits and applies rack coverage to discard payments', () => {
    const o = example('11/23//', 0, 4, [meld(7), meld(20, 2), meld(12, 3)]);
    const live = analyzePeng(o);
    expect(live.chosen).toBe('peng');
    const p = live.peng!;
    expect(p.legalWaits[0]!.patterns).toContain('global-single-wait');
    expect(p.legalWaits[0]!.patterns).not.toContain('all-pungs');
    expect(p.special.chance).toBe(0);
    // 196 per payer: ordinary self-draw is 3 × 200, a covered discard is 588 → 590.
    expect(p.outcomes[0]!.points / p.outcomes[0]!.mass).toBe((600 + 3 * 0.25 * 590) / 1.75);
    const depleted = o.knownCounts.slice();
    depleted[10] = depleted[11] = 4;
    const dead = analyzePeng({ ...o, knownCounts: depleted });
    expect(dead.candidates.every((c) => c.legalUnknown === 0 && c.outcomes.length === 0)).toBe(
      true,
    );
    expect(dead.pengValue).toBeLessThan(live.pengValue);
  });
  it('matches an independent triplet/sequence and pair oracle with three fixed melds', () => {
    const melds = [meld(4), meld(5, 2), meld(6, 3)];
    for (const shape of ['19//1/1', '223//1/', '23///12', '999///1', '11///11']) {
      const o = example(shape, 0, 3, melds),
        own = countFaces(o.hand);
      const best = new Map<string, { missing: number; bits: number }>();
      for (let head = 0; head < 31; head++)
        for (let f = 0; f < 31; f++) {
          const groups = [[f, f, f]];
          if (f < 27 && f % 9 < 7) groups.push([f, f + 1, f + 2]);
          for (const g of groups) {
            const target = [...g, head, head],
              counts = Array<number>(31).fill(0);
            for (const i of target) counts[i]!++;
            if (counts.some((n, i) => n + o.knownCounts[i]! - own[i]! > 4)) continue;
            const d = counts.map((n, i) => Math.max(0, n - own[i]!));
            const missing = d.reduce((a, b) => a + b, 0),
              bits = d.reduce((a, n, i) => a | (n ? 1 << i : 0), 0);
            const names = [];
            if (g[0] === g[1]) names.push('all-pungs');
            if (target.every((i) => i < 9 || i >= 27))
              names.push(target.some((i) => i >= 27) ? 'mixed-one-suit' : 'pure-one-suit');
            for (const name of names) {
              const old = best.get(name);
              if (!old || missing < old.missing) best.set(name, { missing, bits });
              else if (missing === old.missing) old.bits |= bits;
            }
          }
        }
      for (const r of targetRoutes(o))
        expect([r.shanten, r.improving]).toEqual([
          best.get(r.name)!.missing - 1,
          best.get(r.name)!.bits,
        ]);
      expect(targetRoutes(o)).toHaveLength(best.size);
    }
  });
  it('uses only public inputs, then executes the selected entity through the reducer', () => {
    const o = example('11234/456/45/112', 0);
    const game = createGame();
    game.phase = 'playing';
    game.turnStage = 'waiting-for-discard';
    game.pendingAction = { type: 'discard', playerIndex: 0, seat: 'east' };
    // Partition all 144 entities so the wall length and known/unknown pools agree.
    const remaining = tiles.filter((t) => !o.hand.includes(t) && t !== o.tile);
    for (const [i, p] of game.players.entries()) {
      game.players[i] = {
        ...p,
        hand: i === 1 ? o.hand : [...remaining.splice(0, 13), ...(i === 0 ? [o.tile] : [])],
        flowers: i === 1 ? o.flowers : [],
      };
    }
    game.wall = [...remaining, ...flowers.slice(o.flowers.length)];
    const opened = applyAction(game, { type: 'DISCARD_TILE', tileId: o.tile.id });
    const decision = decideReactionTurn(opened, pengStrategy, 1, Math.random, true);
    expect(decision.action).toMatchObject({ responseType: 'peng' });
    const plan = decision.plan!;
    const hidden = structuredClone(opened);
    hidden.wall.reverse();
    hidden.players = hidden.players.map((p, i) =>
      i >= 2 ? { ...p, hand: opened.players[5 - i]!.hand } : p,
    );
    Object.defineProperty(hidden, 'threeMouthState', {
      get() {
        throw Error('Private adjudication state');
      },
    });
    expect(decideReactionTurn(hidden, pengStrategy, 1, Math.random, true)).toEqual(decision);
    let gameAfter = opened;
    for (const r of opened.reactionWindow!.responderOrder)
      gameAfter = applyAction(
        gameAfter,
        r.playerIndex === 1
          ? decision.action
          : { type: 'SUBMIT_REACTION', playerIndex: r.playerIndex, responseType: 'pass' },
      );
    gameAfter = applyAction(gameAfter, { type: 'RESOLVE_REACTION_WINDOW' });
    const played = decideDiscardTurn(gameAfter, pengStrategy, Math.random, true, plan);
    expect(played.action).toEqual({ type: 'DISCARD_TILE', tileId: plan.tileId });
    expect(played.analysis).toMatchObject({ matchesPlan: true });
    expect(applyAction(gameAfter, played.action)).not.toBe(gameAfter);
    expect(decideDiscardTurn(gameAfter, practiceStrategy).action).toEqual(
      decideDiscardTurn(gameAfter, pengStrategy).action,
    );
  });
  it('keeps room and historical strategies independent and prioritizes special hu and kong', () => {
    expect(getRoomBot('1.1')).toBeUndefined();
    expect(getRoomBot('1.0.1')).toMatchObject({ strategy: practiceStrategy });
    const observation = example('11234/456/45/112', 0, 0);
    const options = {
      type: 'reaction',
      playerIndex: 1,
      responses: ['peng', 'pass'],
      observation,
    } as const;
    expect(decideBot(practiceStrategy, options).action).toMatchObject({ responseType: 'peng' });
    expect(decideBot(pengStrategy, options).action).toMatchObject({ responseType: 'pass' });
    for (const strategy of [practiceStrategy, pengStrategy]) {
      for (const first of ['hu', 'ming-gang'] as const)
        expect(
          decideBot(strategy, {
            type: 'reaction',
            playerIndex: 1,
            responses: [first, 'peng', 'pass'],
          }).action,
        ).toMatchObject({ responseType: first });
    }
  });
  it('executes the rules engine offer for either priority when the fourth meld matches three-pure', () => {
    for (const active of [true, false]) {
      const o = example('1169///', 0, 4, [meld(4), meld(6, active ? 0 : 2), meld(7)]);
      const game = createGame();
      game.phase = 'playing';
      game.turnStage = 'waiting-for-discard';
      game.pendingAction = { type: 'discard', playerIndex: 0, seat: 'east' };
      game.players = game.players.map((p, i) =>
        i === 1
          ? { ...p, hand: o.hand, melds: o.melds, flowers: o.flowers }
          : i === 0
            ? { ...p, hand: [o.tile] }
            : p,
      );
      game.threeMouthState = game.threeMouthState.map((s, i) =>
        i !== 1 ? s : active ? { status: 'active', payerPlayerIndex: 0 } : { status: 'invalid' },
      );
      const opened = applyAction(game, { type: 'DISCARD_TILE', tileId: o.tile.id });
      const { action, analysis, plan } = decideReactionTurn(
        opened,
        pengStrategy,
        1,
        Math.random,
        true,
      );
      expect(action).toMatchObject({ responseType: 'hu' });
      expect(plan).toBeUndefined();
      let next = opened;
      for (const r of opened.reactionWindow!.responderOrder)
        next = applyAction(
          next,
          r.playerIndex === 1
            ? action
            : { type: 'SUBMIT_REACTION', playerIndex: r.playerIndex, responseType: 'pass' },
        );
      next = applyAction(next, { type: 'RESOLVE_REACTION_WINDOW' });
      expect(next.phase).toBe('ended');
      expect(next.players[1]!.melds.length).toBe(3);
      expect(analysis).toBeUndefined();
      expect(next.pendingScoringEvents[0]).toMatchObject(
        active ? { threeMouthResolution: { payerPlayerIndex: 0 } } : { packageKind: 'three-pure' },
      );
    }
  });
});

describe('雨雀 V1.5.1 碰牌', () => {
  it('keeps Yuque terminal and big-hand plans rather than applying the ordinary flower gate', () => {
    const terminal = example('1169///', 0, 3, [meld(5), meld(6, 2), meld(7, 3)]);
    expect(yuque151Strategy.peng(terminal)).toMatchObject({
      chosen: 'peng',
      plannedDiscard: undefined,
    });
    const big = example('1155788', 0, 2, [meld(5), meld(8, 2)]);
    const old = analyzePeng(big);
    expect(old.chosen).toBe('peng');
    expect(yuque151Strategy.peng(big)).toMatchObject({
      chosen: old.chosen,
      plannedDiscard: old.plannedDiscard,
    });
  });
  it('requires four flowers and a speed gain on a plain hand', () => {
    for (const hard of [3, 4]) {
      const offer = example('11/34567/123/224', 0, hard);
      const reply = yuque151Strategy.peng(offer);
      expect(reply.chosen).toBe(hard === 4 ? 'peng' : 'pass');
      if (hard === 4) expect(reply.plannedDiscard).toBe('wind-north-1');
    }
    expect(yuque151Strategy.peng(example('444569/2223445//', 12)).chosen).toBe('pass');
  });
});
