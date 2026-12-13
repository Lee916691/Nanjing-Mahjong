import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  createMatch,
  threePure,
  completeCurrentHand,
  createNanjingMahjongDeck,
  type GameState,
  type Meld,
  type OrdinaryHandTile,
} from '../src/index.js';

const deck = createNanjingMahjongDeck();
const flowers = deck.filter((t) => t.category === 'flower').slice(0, 4);
function tile(id: string) {
  return deck.find((t) => t.id === id) as OrdinaryHandTile;
}
function peng(face: string, fromPlayerIndex: number): Meld {
  const tiles = [1, 2, 3].map((n) => tile(`${face}-${n}`));
  return { type: 'peng', id: `meld-${face}`, tiles, fromPlayerIndex, claimedTileId: tiles[0]!.id };
}
const three = [peng('tong-6', 0), peng('tong-7', 2), peng('tong-8', 3)];
function start(shape: string, rank: number, draw = false): GameState {
  const base = createGame();
  const winning = tile(`tong-${rank}-4`);
  const hand = [...shape].map((r, i) => tile(`tong-${r}-${shape.slice(0, i).split(r).length}`));
  const used = new Set(
    [winning, ...hand, ...flowers, ...three.flatMap((m) => m.tiles)].map((t) => t.id),
  );
  const others = deck
    .filter((t): t is OrdinaryHandTile => t.category !== 'flower' && !used.has(t.id))
    .slice(0, 39);
  for (const t of others) used.add(t.id);
  const wall = deck.filter((t) => !used.has(t.id));
  return {
    ...base,
    phase: 'playing',
    turnStage: draw ? 'waiting-for-draw' : 'waiting-for-discard',
    currentPlayerIndex: draw ? 1 : 0,
    pendingAction: draw
      ? { type: 'draw', playerIndex: 1, seat: 'south' }
      : { type: 'discard', playerIndex: 0, seat: 'east' },
    nextMeldSequence: 4,
    wall: draw ? [winning, ...wall] : wall,
    players: base.players.map((p, i) =>
      i === 1
        ? { ...p, hand, flowers, melds: three }
        : {
            ...p,
            hand:
              i === 0
                ? [...others.slice(0, 13), ...(draw ? [] : [winning])]
                : others.slice((i - 1) * 13, i * 13),
          },
    ),
    threeMouthState: base.threeMouthState.map((s, i) => (i === 1 ? { status: 'invalid' } : s)),
  };
}
function discard(game: GameState) {
  return applyAction(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand.at(-1)!.id });
}
function offers(game: GameState) {
  return game.reactionWindow!.availableReactions.find((a) => a.playerIndex === 1)!.responseTypes;
}
function resolve(game: GameState, winners = [1]) {
  for (const r of game.reactionWindow!.responderOrder) {
    const next = applyAction(game, {
      type: 'SUBMIT_REACTION',
      playerIndex: r.playerIndex,
      responseType: winners.includes(r.playerIndex) ? 'hu' : 'pass',
    });
    expect(next).not.toBe(game);
    game = next;
  }
  return applyAction(game, { type: 'RESOLVE_REACTION_WINDOW' });
}
function settle(game: GameState) {
  const match = completeCurrentHand({
    ...createMatch(),
    status: 'playing',
    currentHandStatus: 'playing',
    currentHand: game,
  });
  expect(match.cumulativeScores.reduce((a, b) => a + b, 0)).toBe(4000);
  return match;
}
describe('V1.0.15 三清第四组同类碰杠', () => {
  it.each([
    ['1223', 2, 'discard', 830],
    ['1223', 2, 'self-draw', 360],
    ['1123', 1, 'discard', 830],
    ['1123', 4, 'discard', 350],
    ['1123', 1, 'self-draw', 360],
    ['1123', 4, 'self-draw', 360],
  ] as const)('%s筒 + %i筒 %s 收入%i', (shape, rank, source, income) => {
    const draw = source === 'self-draw';
    const base = start(shape, rank, draw);
    const game = draw
      ? applyAction(applyAction(base, { type: 'DRAW_TILE' }), {
          type: 'DECLARE_SELF_DRAW_HU',
          playerIndex: 1,
        })
      : resolve(discard(base));
    expect(game.pendingScoringEvents).toMatchObject([
      { type: 'hu-resolved', source, winnerPlayerIndex: 1 },
    ]);
    const match = settle(game);
    expect(match.cumulativeScores).toEqual(
      draw
        ? [1000 - income / 3, 1000 + income, 1000 - income / 3, 1000 - income / 3]
        : [1000 - income, 1000 + income, 1000, 1000],
    );
    expect(game.handProgressFacts.packageSettlementCount).toBe(draw ? 0 : 1);
    if (!draw) expect(match.dealerIndex).toBe(0);
  });
  it.each(['1223', '2259', '2229'])(
    'replaces all same-suit claims for %s without a provisional meld, tail or flower',
    (shape) => {
      const base = start(shape, 2);
      const open = discard(base);
      expect(offers(open)).toEqual(['pass', 'hu']);
      for (const responseType of ['peng', 'ming-gang'] as const)
        expect(applyAction(open, { type: 'SUBMIT_REACTION', playerIndex: 1, responseType })).toBe(
          open,
        );
      const ended = resolve(open);
      expect(ended.pendingScoringEvents).toMatchObject([
        {
          type: 'hu-resolved',
          source: 'discard',
          packageKind: 'three-pure',
          evaluation: {
            structure: { type: 'three-pure-forced' },
            patterns: ['global-single-wait', 'pure-one-suit'],
            hardFlowerCount: 4,
            softFlowerItems: [],
            softFlowerCount: 0,
          },
          transfers: [{ fromPlayerIndex: 0, toPlayerIndex: 1, amount: 830 }],
        },
      ]);
      expect(ended.wall).toEqual(base.wall);
      expect(ended.players[1]).toEqual(base.players[1]);
      expect(ended.nextMeldSequence).toBe(4);
      expect(ended.gangPackage).toEqual({ status: 'none' });
      expect(ended.handProgressFacts).toMatchObject({
        packageSettlementCount: 1,
        successfulMingOrBuGangCount: 0,
      });
      expect(applyAction(ended, { type: 'RESOLVE_REACTION_WINDOW' })).toBe(ended);
      expect(settle(ended).cumulativeScores).toEqual([170, 1830, 1000, 1000]);
    },
  );
  it('records pass and blocks claims even during pass-hu', () => {
    const base = start('2229', 2);
    const passed = resolve(discard(base), []);
    expect(passed.players[1]!.passHu).toBe(true);
    expect(passed.pendingScoringEvents).toEqual([]);
    base.players[1] = { ...passed.players[1]! };
    const blocked = discard(base);
    expect(offers(blocked)).toEqual(['pass']);
    for (const responseType of ['peng', 'ming-gang', 'hu'] as const)
      expect(applyAction(blocked, { type: 'SUBMIT_REACTION', playerIndex: 1, responseType })).toBe(
        blocked,
      );
  });
  it('uses the locked three-mouth payer, not the discarder, exactly once', () => {
    const base = start('1223', 2);
    base.players[1] = {
      ...base.players[1]!,
      melds: three.map((m) => ({ ...m, fromPlayerIndex: 2 })),
    };
    base.threeMouthState = base.threeMouthState.map((s, i) =>
      i === 1 ? { status: 'active', payerPlayerIndex: 2 } : s,
    );
    const ended = resolve(discard(base));
    expect(ended.pendingScoringEvents).toMatchObject([
      {
        type: 'hu-resolved',
        threeMouthResolution: {
          payerPlayerIndex: 2,
          triggerPlayerIndex: 0,
          forcedBasePattern: 'all-pungs',
        },
      },
    ]);
    expect(ended.handProgressFacts.packageSettlementCount).toBe(1);
    expect(settle(ended).cumulativeScores).toEqual([1000, 1530, 470, 1000]);
  });
  it('forces pure global on winds and counts only existing wind triplets', () => {
    const base = start('2259', 2);
    base.players[0] = { ...base.players[0]!, hand: [tile('wind-north-4')] };
    base.players[1] = {
      ...base.players[1]!,
      hand: ['wind-north-1', 'wind-north-2', 'tong-5-1', 'tong-9-1'].map(tile),
      melds: [peng('wind-east', 0), peng('wind-south', 2), peng('wind-west', 3)],
    };
    const ended = resolve(discard(base));
    expect(ended.pendingScoringEvents).toMatchObject([
      {
        packageKind: 'three-pure',
        evaluation: {
          patterns: ['global-single-wait', 'pure-one-suit'],
          softFlowerItems: [{ kind: 'wind-triplet', count: 3 }],
        },
      },
    ]);
    expect(settle(ended).cumulativeScores[1]).toBe(1865);
  });
  it.each(['peng', 'ming-gang'] as const)(
    'actually forms an off-suit %s, invalidates three-pure and continues',
    (responseType) => {
      const game = start('2229', 2);
      game.players[1] = {
        ...game.players[1]!,
        melds: [peng('tiao-6', 0), peng('tiao-7', 2), peng('tiao-8', 3)],
      };
      game.wall = [tile('wind-east-4')];
      let next = discard(game);
      for (const { playerIndex } of next.reactionWindow!.responderOrder)
        next = applyAction(next, {
          type: 'SUBMIT_REACTION',
          playerIndex,
          responseType: playerIndex === 1 ? responseType : 'pass',
        });
      next = applyAction(next, { type: 'RESOLVE_REACTION_WINDOW' });
      expect(next.turnStage).toBe('waiting-for-discard');
      expect(next.players[1]!.melds[3]?.type).toBe(responseType);
      expect(threePure(next.players[1]!.melds)).toBeNull();
      expect(next.pendingScoringEvents.map((e) => e.type)).toEqual(
        responseType === 'peng' ? [] : ['ming-gang-created'],
      );
      expect(next.handProgressFacts.packageSettlementCount).toBe(0);
      expect(applyAction(next, { type: 'DISCARD_TILE', tileId: 'tong-9-1' }).turnStage).toBe(
        'waiting-for-reaction',
      );
    },
  );
  it('keeps ordinary off-suit and invalidated claims', () => {
    const game = start('2229', 2);
    game.players[1] = {
      ...game.players[1]!,
      melds: [peng('tiao-6', 0), peng('tiao-7', 2), peng('tiao-8', 3)],
    };
    expect(offers(discard(game))).toEqual(['pass', 'peng', 'ming-gang']);
    game.players[1] = { ...game.players[1]!, melds: [three[0]!, three[1]!, peng('tiao-8', 3)] };
    expect(offers(discard(game))).toEqual(['pass', 'peng', 'ming-gang']);
  });
  it('settles another natural winner independently on the same discard', () => {
    const base = start('2259', 2);
    base.players[2] = {
      ...base.players[2]!,
      hand: [
        'tong-1-1',
        'tong-3-1',
        'tiao-1-1',
        'tiao-2-1',
        'tiao-3-1',
        'tiao-4-1',
        'tiao-5-1',
        'tiao-6-1',
        'tiao-7-1',
        'tiao-8-1',
        'tiao-9-1',
        'wind-south-1',
        'wind-south-2',
      ].map(tile),
    };
    base.players[3] = { ...base.players[3]!, hand: [] };
    const ended = resolve(discard(base), [1, 2]);
    expect(ended.pendingScoringEvents).toMatchObject([
      { winnerPlayerIndex: 1, packageKind: 'three-pure' },
      { winnerPlayerIndex: 2, evaluation: { structure: { type: 'standard' } } },
    ]);
    expect(ended.handProgressFacts.packageSettlementCount).toBe(1);
    expect(settle(ended).cumulativeScores[1]).toBe(1830);
  });
});
