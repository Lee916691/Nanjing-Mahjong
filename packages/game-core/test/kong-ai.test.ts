import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  createNanjingMahjongDeck,
  getAvailableAnGangs,
  getAvailableBuGangs,
  getAvailableDiHuDecision,
  getAvailableSelfDrawHu,
  getDiscardCandidates,
  getRoomBot,
  getWinningTileFaces,
  NANJING_OPEN_RULE_SET,
} from '../src/index.js';
import type { GameAction, GameState, MahjongTile, Meld, OrdinaryHandTile } from '../src/index.js';
import { decideV12DiHu, decideV12Discard, decideV12Reaction } from '../src/ai/kong.js';
import { createAiObservation } from '../src/ai/observation.js';
import { chooseRoute, routeTurns } from '../src/ai/tingfeng/routes.js';
import { expectationTurns } from '../src/ai/tingfeng-expectation.js';
import { noRetreatTurns, searchTurns } from '../src/ai/tingfeng-search.js';
import { speedTurns } from '../src/ai/tingfeng-speed.js';
import { tingfengTurns } from '../src/ai/tingfeng.js';

const deck = createNanjingMahjongDeck();
const tile = (id: string) => deck.find((t) => t.id === id)!;
const ordinary = (id: string) => tile(id) as OrdinaryHandTile;
const wan1 = { category: 'number', suit: 'wan', rank: 1 } as const;
function hand(pattern: string) {
  const copies = new Map<string, number>();
  return pattern.split('/').flatMap((part, group) =>
    [...part].map((rank) => {
      const face =
        group === 3
          ? `wind-${['east', 'south', 'west', 'north'][+rank - 1]}`
          : `${['wan', 'tiao', 'tong'][group]}-${rank}`;
      const copy = (copies.get(face) ?? 0) + 1;
      copies.set(face, copy);
      return ordinary(`${face}-${copy}`);
    }),
  );
}
function turn(
  tiles: OrdinaryHandTile[],
  wallCount = 60,
  seat = 0,
  melds: Meld[] = [],
  draw = tiles.at(-1)!,
): GameState {
  const initial = createGame();
  const used = new Set<string>([...tiles, ...melds.flatMap((m) => m.tiles)].map((t) => t.id));
  const wall = deck.filter((t) => !used.has(t.id)).slice(0, wallCount);
  const players = initial.players.map((p, i) => (i === seat ? { ...p, hand: tiles, melds } : p));
  return {
    ...initial,
    players,
    wall,
    phase: 'playing',
    currentPlayerIndex: seat,
    nextMeldSequence: melds.length + 10,
    turnStage: 'waiting-for-discard',
    pendingAction: { type: 'discard', playerIndex: seat, seat: players[seat]!.seat },
    selfDrawProvenance: draw
      ? { playerIndex: seat, source: 'wall-head', tileId: draw.id }
      : undefined,
  };
}
function setTail(game: GameState, ...fromTail: MahjongTile[]) {
  const ids = new Set(fromTail.map((t) => t.id));
  return {
    ...game,
    wall: [
      ...game.wall.filter((t) => !ids.has(t.id)).slice(0, game.wall.length - fromTail.length),
      ...fromTail.reverse(),
    ],
  };
}
function reaction(
  pattern: string,
  discarded = ordinary('wan-1-4'),
  wallCount = 60,
  declared = false,
) {
  const game = turn(hand(pattern), wallCount, 1);
  const source = turn([discarded], wallCount);
  game.players[0] = source.players[0]!;
  if (declared) {
    game.diHuDeclarations = {
      status: 'closed',
      declarations: [
        {
          playerIndex: 1,
          winningTileFaces: getWinningTileFaces({
            concealedTiles: game.players[1]!.hand,
            melds: [],
          })!,
        },
      ],
    };
  }
  return apply(
    {
      ...game,
      currentPlayerIndex: 0,
      pendingAction: source.pendingAction,
      selfDrawProvenance: undefined,
      wall: game.wall.filter((t) => t.id !== discarded.id),
    },
    { type: 'DISCARD_TILE', tileId: discarded.id },
  );
}
function apply(game: GameState, action: GameAction) {
  const next = applyAction(game, action);
  expect(next, JSON.stringify(action)).not.toBe(game);
  return next;
}
function resolve(game: GameState, action: GameAction) {
  let state = apply(game, action);
  while (state.pendingAction.type === 'reaction') {
    state = apply(state, {
      type: 'SUBMIT_REACTION',
      playerIndex: state.pendingAction.playerIndex!,
      responseType: 'pass',
    });
  }
  return apply(state, { type: 'RESOLVE_REACTION_WINDOW' });
}
function ownResponses(game: GameState, seat = 1) {
  return game.reactionWindow?.availableReactions.find((r) => r.playerIndex === seat)?.responseTypes;
}
function assertClaim(game: GameState, type: 'ming-gang' | 'peng' | 'hu' | 'pass') {
  const decision = decideV12Reaction(game, 1, Math.random, true);
  expect(decision.action, JSON.stringify(decision.analysis)).toEqual({
    type: 'SUBMIT_REACTION',
    playerIndex: 1,
    responseType: type,
  });
  const submitted = apply(game, decision.action);
  expect(submitted.reactionWindow?.responses.at(-1)).toMatchObject({ type, playerIndex: 1 });
  return { decision, after: resolve(game, decision.action) };
}

function upgrade(wall: number) {
  const tiles = hand('123/456/5/1122');
  const fourth = ordinary('tong-5-4');
  const meld: Meld = {
    id: 'peng-5',
    type: 'peng',
    tiles: [1, 2, 3].map((i) => ordinary(`tong-5-${i}`)),
    claimedTileId: 'tong-5-1',
    fromPlayerIndex: 1,
  };
  const game = turn(
    tiles.map((t) => (t.id === 'tong-5-1' ? fourth : t)),
    wall,
    0,
    [meld],
    fourth,
  );
  game.players[0] = {
    ...game.players[0]!,
    buGangDrawProvenance: [{ targetMeldId: meld.id, tileId: fourth.id }],
  };
  return game;
}

describe.each([
  ['V1.0', tingfengTurns],
  ['V1.1', speedTurns],
  ['V1.2', searchTurns],
  ['V1.2.1', noRetreatTurns],
  ['V1.3', expectationTurns],
] as const)('听风 %s 门清', (_version, turns) => {
  it('passes a peng but takes a legal direct kong and retains a zero-flower win', () => {
    const pair = reaction('11/12345/123/112');
    expect(ownResponses(pair)).toEqual(['pass', 'peng']);
    expect(turns.reaction(pair, 1).action).toMatchObject({ responseType: 'pass' });
    const triple = setTail(reaction('111/12345/123/11'), ordinary('tiao-6-1'));
    const claim = turns.reaction(triple, 1).action;
    expect(claim).toMatchObject({ responseType: 'ming-gang' });
    const after = resolve(triple, claim);
    expect(after.players[1]!.flowers).toHaveLength(0);
    expect(turns.discard(after).action.type).toBe('DECLARE_SELF_DRAW_HU');
  });

  it('takes zero-flower wins before an available kong on either turn', () => {
    const other = reaction('11123/123/123/11');
    expect(ownResponses(other)).toEqual(['pass', 'hu', 'peng', 'ming-gang']);
    expect(turns.reaction(other, 1).action).toMatchObject({ responseType: 'hu' });
    const self = turn(hand('111123/123/123/11'));
    expect(getAvailableAnGangs(self, 0)).toEqual([wan1]);
    expect(turns.discard(self).action.type).toBe('DECLARE_SELF_DRAW_HU');
  });

  it('takes successive legal concealed kongs even near seven pairs and stops at an empty wall', () => {
    const tiles = hand('111122/333/4455/1');
    const game = setTail(turn(tiles, 2), ordinary('tiao-3-4'), ordinary('tong-9-4'));
    const first = turns.discard(game).action;
    expect(first).toMatchObject({ type: 'DECLARE_AN_GANG', tileFace: wan1 });
    const after = apply(game, first);
    const second = turns.discard(after).action;
    expect(second).toMatchObject({ type: 'DECLARE_AN_GANG', tileFace: { suit: 'tiao', rank: 3 } });
    expect(apply(after, second).players[0]!.melds).toHaveLength(2);
    expect(turns.discard(turn(tiles, 0)).action.type).toBe('DISCARD_TILE');
  });

  it('takes a legal upgrade if given an existing peng', () => {
    expect(turns.discard(upgrade(8)).action).toEqual({
      type: 'DECLARE_BU_GANG',
      playerIndex: 0,
      meldId: 'peng-5',
    });
  });
});

describe('听风 V1.4 胡杠与碰后计划', () => {
  it('wins before claiming and preserves five pairs before a kong', () => {
    expect(routeTurns.reaction(reaction('11123/123/123/11'), 1).action).toMatchObject({
      responseType: 'hu',
    });
    expect(routeTurns.discard(turn(hand('111123/123/123/11'))).action.type).toBe(
      'DECLARE_SELF_DRAW_HU',
    );
    expect(routeTurns.discard(turn(hand('111122/333/4455/1'))).action.type).toBe('DISCARD_TILE');
    expect(routeTurns.reaction(reaction('111/3344/5566/12'), 1).action).toMatchObject({
      responseType: 'pass',
    });
  });
  it('ignores concealed opponent tiles and wall order', () => {
    const a = turn(hand('11234567/15/7/223'));
    const b = { ...a, wall: [...a.wall].reverse(), players: [...a.players] };
    const hidden = a.wall.filter((t): t is OrdinaryHandTile => t.category !== 'flower');
    a.players[1] = { ...a.players[1]!, hand: hidden.slice(0, 13) };
    b.players[1] = { ...b.players[1]!, hand: hidden.slice(13, 26) };
    a.wall = a.wall.filter((t) => !a.players[1]!.hand.some((h) => h.id === t.id));
    b.wall = b.wall.filter((t) => !b.players[1]!.hand.some((h) => h.id === t.id));
    expect(routeTurns.discard(a).action).toEqual(routeTurns.discard(b).action);
  });
  it('executes the exact planned discard on a successful claim', () => {
    const game = reaction('11/8833/446/1234');
    const claim = routeTurns.reaction(game, 1);
    expect(claim.action).toMatchObject({ responseType: 'peng' });
    expect(claim.plan).toBeDefined();
    const after = resolve(game, claim.action);
    const discard = routeTurns.discard(after, Math.random, true, claim.plan);
    expect(discard.action).toEqual({ type: 'DISCARD_TILE', tileId: claim.plan!.tileId });
    expect(discard).toMatchObject({ analysis: { matchesPlan: true } });
    const next = apply(after, discard.action);
    expect(chooseRoute(createAiObservation(next, 1)).kind).toBe('all-pungs');
  });
});

describe('AI V1.2 authoritative choices', () => {
  it('always takes a legal self-draw even with a legal an-gang', () => {
    const game = turn(hand('111123/123/123/11'));
    expect(getAvailableSelfDrawHu(game, 0)).not.toBeNull();
    expect(getAvailableAnGangs(game, 0)).toEqual([wan1]);
    expect(decideV12Discard(game).action).toEqual({ type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
  });

  it('normally takes ming-gang ahead of peng and submits the selected response', () => {
    const game = setTail(reaction('111/12345/123/11'), ordinary('tong-9-1'));
    expect(ownResponses(game)).toEqual(['pass', 'peng', 'ming-gang']);
    const { after } = assertClaim(game, 'ming-gang');
    expect(after.players[1]!.melds.at(-1)?.type).toBe('ming-gang');
    expect(after.gangPackage).toMatchObject({ payerPlayerIndex: 0, beneficiaryPlayerIndex: 1 });
    expect(after.pendingScoringEvents.at(-1)?.transfers).toEqual([
      { fromPlayerIndex: 0, toPlayerIndex: 1, amount: 20 },
    ]);
    expect(getDiscardCandidates(after)).toEqual(after.players[1]!.hand);
  });

  it('compares the actual point-win against a live vs dead post-kong wait', () => {
    const game = reaction('11123/123/123/11');
    const flower = deck.find((t) => t.category === 'flower')!;
    game.players[1] = { ...game.players[1]!, flowers: [flower] };
    expect(ownResponses(game)).toEqual(['pass', 'hu', 'peng', 'ming-gang']);
    assertClaim(game, 'ming-gang');
    const dead = structuredClone(game);
    dead.players[2] = {
      ...dead.players[2]!,
      discardPile: [1, 2, 3, 4].map((i) => ({ tile: ordinary(`wan-4-${i}`) })),
    };
    dead.wall = dead.wall.filter(
      (t) => !dead.players[2]!.discardPile.some((d) => d.tile.id === t.id),
    );
    expect(assertClaim(dead, 'hu').after.result?.type).toBe('win');
  });

  it('takes an unchanged an-gang and genuinely runs the flower replacement chain', () => {
    const tiles = hand('1111/12345/123/11');
    const flowers = deck.filter((t) => t.category === 'flower');
    const game = setTail(
      turn(tiles, 60, 0, [], ordinary('wan-1-4')),
      flowers[0]!,
      flowers[1]!,
      ordinary('wan-9-1'),
    );
    const action = decideV12Discard(game).action;
    expect(action).toEqual({ type: 'DECLARE_AN_GANG', playerIndex: 0, tileFace: wan1 });
    const after = apply(game, action);
    expect(after.players[0]!.flowers).toEqual(flowers.slice(0, 2));
    expect(after.selfDrawProvenance).toMatchObject({
      source: 'flower-replacement',
      tileId: 'wan-9-1',
    });
    expect(after.pendingScoringEvents[0]?.transfers.map((t) => t.amount)).toEqual([10, 10, 10]);
    const discard = decideV12Discard(after).action;
    expect(discard).toHaveProperty('type', 'DISCARD_TILE');
    const afterDiscard = apply(after, discard);
    expect(
      getWinningTileFaces({
        concealedTiles: afterDiscard.players[0]!.hand,
        melds: afterDiscard.players[0]!.melds,
      }),
    ).toEqual(
      getWinningTileFaces({ concealedTiles: tiles.filter((t) => t.id !== 'wan-1-4'), melds: [] }),
    );
  });

  it('protects the near-seven-pairs route with four copies counted as two pairs', () => {
    const game = turn(hand('111122/3344/556/1'));
    expect(getAvailableAnGangs(game, 0)).toEqual([wan1]);
    expect(decideV12Discard(game).action.type).toBe('DISCARD_TILE');
  });

  it('upgrades early but declines the specified five-tong upgrade with eight tiles left', () => {
    const early = setTail(upgrade(60), ordinary('tong-9-4'));
    const late = upgrade(8);
    expect(getAvailableBuGangs(late, 0)).toHaveLength(1);
    const action = decideV12Discard(early).action;
    expect(action).toEqual({ type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: 'peng-5' });
    const after = resolve(early, action);
    expect(after.players[0]!.melds[0]?.type).toBe('bu-gang');
    expect(after.pendingScoringEvents.at(-1)?.transfers).toEqual([
      { fromPlayerIndex: 1, toPlayerIndex: 0, amount: 20 },
    ]);
    expect(after.threeMouthState).toEqual(early.threeMouthState);
    expect(decideV12Discard(late).action.type).toBe('DISCARD_TILE');
  });

  it('always declares an eligible initial di-hu without exposing its snapshot or queue', () => {
    const game: GameState = {
      ...turn([]),
      turnStage: 'waiting-for-di-hu-decision',
      pendingAction: { type: 'di-hu-decision', playerIndex: 1, seat: 'south' },
      diHuDeclarations: { status: 'collecting', declarations: [], pendingPlayerIndices: [1] },
    };
    game.players[1] = { ...game.players[1]!, hand: hand('111/12345/123/11') };
    expect(getAvailableDiHuDecision(game, 1)).not.toBeNull();
    const decision = decideV12DiHu(game, 1);
    expect(decision.action).toEqual({
      type: 'SUBMIT_DI_HU_DECISION',
      playerIndex: 1,
      decision: 'declare',
    });
    expect(
      apply(game, decision.action).diHuDeclarations?.declarations[0]?.winningTileFaces,
    ).toHaveLength(2);
    expect(() => decideV12DiHu(game, 0)).toThrow();
  });

  it('keeps the older experimental policies out of the public bot registry', () => {
    expect(getRoomBot('1.0.1')).toMatchObject({ strategy: { name: 'AI_V1_0_1' } });
    expect(getRoomBot('1.1')).toBeUndefined();
    expect(getRoomBot('1.2')).toBeUndefined();
  });

  it('can peng into live tenpai without a comparable ming-gang continuation', () => {
    const game = reaction('111238/123/123/1');
    game.players[1] = {
      ...game.players[1]!,
      flowers: deck.filter((t) => t.category === 'flower').slice(8, 12),
    };
    const { decision, after } = assertClaim(game, 'peng');
    expect(decision.plan?.tileId).toBe('wan-8-1');
    const submitted = decideV12Discard(after, Math.random, true, decision.plan).action;
    expect(submitted).toEqual({ type: 'DISCARD_TILE', tileId: decision.plan?.tileId });
    const remaining = apply(after, submitted);
    expect(
      getWinningTileFaces({
        concealedTiles: remaining.players[1]!.hand,
        melds: remaining.players[1]!.melds,
      }),
    ).toEqual([{ category: 'wind', wind: 'east' }]);
  });

  it('can peng and discard the off-color tile to keep a mixed-one-suit route', () => {
    const game = reaction('11123456789//8/1');
    const { decision } = assertClaim(game, 'peng');
    expect(decision.plan?.tileId).toBe('tong-8-1');
  });

  it('takes a neutral an-gang even before tenpai', () => {
    const game = turn(hand('1111/12458/235/12'), 60, 0, [], ordinary('wan-1-4'));
    expect(decideV12Discard(game).action).toEqual({
      type: 'DECLARE_AN_GANG',
      playerIndex: 0,
      tileFace: wan1,
    });
  });

  it('can decline an an-gang that gives up the existing shape and viable waits', () => {
    const game = turn(hand('111123/123/123/12'));
    expect(getAvailableAnGangs(game, 0)).toEqual([wan1]);
    expect(decideV12Discard(game).action.type).toBe('DISCARD_TILE');
  });

  it('only takes an equal-wait di-hu ming-gang and exactly tail-discards afterward', () => {
    const ordinaryTail = ordinary('tong-9-1');
    const flower = deck.find((t) => t.category === 'flower')!;
    const game = setTail(reaction('111/12345/123/11', undefined, 60, true), flower, ordinaryTail);
    expect(ownResponses(game)).toEqual(['pass', 'ming-gang']);
    const { after } = assertClaim(game, 'ming-gang');
    expect(after.diHuDeclarations).toEqual(game.diHuDeclarations);
    expect(getDiscardCandidates(after)).toEqual([ordinaryTail]);
    expect(decideV12Discard(after).action).toEqual({
      type: 'DISCARD_TILE',
      tileId: ordinaryTail.id,
    });
    const changing = reaction('11123/123/123/11', undefined, 60, true);
    expect(ownResponses(changing)).toEqual(['pass', 'hu']);
    assertClaim(changing, 'hu');
  });

  it('takes only the exact-wait di-hu an-gang, with bu-gang unavailable', () => {
    const snapshot = (game: GameState, draw: string) => {
      const player = game.players[game.currentPlayerIndex]!;
      return {
        status: 'closed',
        declarations: [
          {
            playerIndex: game.currentPlayerIndex,
            winningTileFaces: getWinningTileFaces({
              concealedTiles: player.hand.filter((t) => t.id !== draw),
              melds: player.melds,
            })!,
          },
        ],
      } as const;
    };
    const game = setTail(
      turn(hand('1111/12345/123/11'), 60, 1, [], ordinary('wan-1-4')),
      ordinary('tong-9-1'),
    );
    game.diHuDeclarations = snapshot(game, 'wan-1-4');
    const action = decideV12Discard(game).action;
    expect(action).toEqual({ type: 'DECLARE_AN_GANG', playerIndex: 1, tileFace: wan1 });
    const after = apply(game, action);
    expect(after.diHuDeclarations).toEqual(game.diHuDeclarations);
    expect(decideV12Discard(after).action).toEqual({ type: 'DISCARD_TILE', tileId: 'tong-9-1' });
    const changing = turn(hand('111123/123/123/12'), 60, 1, [], ordinary('wind-south-1'));
    changing.diHuDeclarations = snapshot(changing, 'wind-south-1');
    expect(getAvailableAnGangs(changing, 1)).toEqual([]);
    expect(decideV12Discard(changing).action).toEqual({
      type: 'DISCARD_TILE',
      tileId: 'wind-south-1',
    });
    const upgradeTurn = { ...upgrade(60), dealerIndex: 1 };
    upgradeTurn.diHuDeclarations = snapshot(upgradeTurn, 'tong-5-4');
    expect(getAvailableBuGangs(upgradeTurn, 0)).toEqual([]);
    expect(decideV12Discard(upgradeTurn).action).toEqual({
      type: 'DISCARD_TILE',
      tileId: 'tong-5-4',
    });
  });

  it('uses real wind an-gang soft flowers and actual gang-package payments', () => {
    const game = setTail(
      turn(hand('123/12345//111122'), 60, 0, [], ordinary('wind-east-4')),
      ordinary('tiao-6-1'),
    );
    const action = decideV12Discard(game).action;
    expect(action).toMatchObject({
      type: 'DECLARE_AN_GANG',
      tileFace: { category: 'wind', wind: 'east' },
    });
    const afterAn = apply(game, action);
    const ev = getAvailableSelfDrawHu(afterAn, 0)?.evaluation;
    expect(ev?.hardFlowerCount).toBe(0);
    expect(ev?.softFlowerCount).toBeGreaterThanOrEqual(3);
    expect(ev?.softFlowerItems?.map((entry) => entry.count)).toEqual(
      expect.arrayContaining([2, 1]),
    );
    expect(ev?.patterns).toContain('men-qing');

    const ming = assertClaim(
      setTail(reaction('111/12345/123/11'), ordinary('tiao-6-1')),
      'ming-gang',
    ).after;
    const hu = decideV12Discard(ming).action;
    expect(hu.type).toBe('DECLARE_SELF_DRAW_HU');
    const result = apply(ming, hu);
    const event = result.pendingScoringEvents.at(-1);
    expect(event).toMatchObject({
      type: 'hu-resolved',
      source: 'self-draw',
      evaluation: { hardFlowerCount: 0 },
    });
    expect(event?.transfers).toHaveLength(1);
    expect(event?.transfers.every((t) => t.fromPlayerIndex === 0 && t.toPlayerIndex === 1)).toBe(
      true,
    );
  });

  it('restores men-qing after the last successful upgrade and leaves robbing to the referee', () => {
    const normal = setTail(upgrade(60), ordinary('wind-east-3'));
    const action = decideV12Discard(normal).action;
    const after = resolve(normal, action);
    const ev = getAvailableSelfDrawHu(after, 0)?.evaluation;
    expect(ev?.patterns).toContain('men-qing');
    expect(ev?.softFlowerItems).toContainEqual({ kind: 'exposed-kong', count: 1 });

    const robbed = structuredClone(normal);
    robbed.players[1] = { ...robbed.players[1]!, hand: hand('777/999/46678/33') };
    const hidden = new Set<string>(robbed.players[1]!.hand.map((t) => t.id));
    const refill = deck.filter(
      (t) =>
        !hidden.has(t.id) &&
        !robbed.players[0]!.hand.some((h) => h.id === t.id) &&
        !robbed.players[0]!.melds[0]!.tiles.some((m) => m.id === t.id),
    );
    robbed.wall = refill.slice(0, 60);
    expect(decideV12Discard(robbed).action).toEqual(action);
    let pending = apply(robbed, action);
    expect(ownResponses(pending)).toContain('hu');
    pending = apply(pending, { type: 'SUBMIT_REACTION', playerIndex: 1, responseType: 'hu' });
    const end = resolve(pending, { type: 'SUBMIT_REACTION', playerIndex: 2, responseType: 'pass' });
    expect(end.wall).toEqual(robbed.wall);
    expect(end.players[0]!.melds[0]?.type).toBe('peng');
    expect(end.pendingScoringEvents.map((e) => e.type)).not.toContain('bu-gang-created');
    const robbery = end.pendingScoringEvents.at(-1);
    expect(robbery).toMatchObject({
      type: 'hu-resolved',
      source: 'rob-bu-gang',
      evaluation: { patterns: expect.arrayContaining(['pressure-absolute']) },
    });
    if (robbery?.type !== 'hu-resolved') throw Error('Missing rob-bu-gang settlement');
    expect(robbery.transfers).toEqual(
      NANJING_OPEN_RULE_SET.getHuScoreTransfers({
        source: 'rob-bu-gang',
        winnerPlayerIndex: 1,
        payerPlayerIndex: 0,
        playerCount: 4,
        evaluation: robbery.evaluation,
      }),
    );
  });

  it('does not read wall entities, other hidden hands or other seats’ reactions in previews', () => {
    const game = reaction('111/12345/123/11');
    const expected = decideV12Reaction(game, 1, Math.random, true);
    const protectedGame = {
      ...game,
      wall: new Proxy(game.wall, {
        get: (target, key) => {
          if (key === 'length') return target.length;
          throw Error('read hidden wall');
        },
      }),
    };
    protectedGame.players = game.players.map((p, i) =>
      i === 1
        ? p
        : {
            ...p,
            get hand(): never {
              throw Error('read hidden hand');
            },
          },
    );
    const w = game.reactionWindow!;
    protectedGame.reactionWindow = {
      ...w,
      availableReactions: w.availableReactions.map((entry) =>
        entry.playerIndex === 1
          ? entry
          : {
              ...entry,
              get responseTypes(): never {
                throw Error('read hidden reaction');
              },
            },
      ),
      get responses(): never {
        throw Error('read hidden responses');
      },
    };
    expect(decideV12Reaction(protectedGame, 1, Math.random, true)).toEqual(expected);
  });

  it('does not spend soft flowers toward the four-hard-flower plain-hu gate', () => {
    const existing: Meld = {
      id: 'open',
      type: 'peng',
      tiles: hand('999///'),
      fromPlayerIndex: 1,
      claimedTileId: 'wan-9-1',
    };
    const flowers = deck.filter((t) => t.category === 'flower').slice(8, 12);
    const game = setTail(
      turn(hand('1111/123/12/11'), 60, 0, [existing], ordinary('wan-1-4')),
      ordinary('tong-3-1'),
    );
    game.players[0] = { ...game.players[0]!, flowers: flowers.slice(0, 3) };
    const action = decideV12Discard(game).action;
    expect(action.type).toBe('DECLARE_AN_GANG');
    const after = apply(game, action);
    expect(getAvailableSelfDrawHu(after, 0)).toBeNull();
    expect(decideV12Discard(after).action.type).toBe('DISCARD_TILE');
    after.players[0] = { ...after.players[0]!, flowers };
    expect(getAvailableSelfDrawHu(after, 0)?.evaluation).toMatchObject({
      hardFlowerCount: 4,
      softFlowerItems: expect.arrayContaining([{ kind: 'concealed-kong', count: 2 }]),
    });
  });

  it('takes a late wind bu-gang and counts both exposed-kong and wind soft flowers', () => {
    const meld: Meld = {
      id: 'east-peng',
      type: 'peng',
      tiles: hand('///111'),
      claimedTileId: 'wind-east-1',
      fromPlayerIndex: 1,
    };
    const fourth = ordinary('wind-east-4');
    const tiles = hand('123/456/77/22');
    const game = setTail(turn([...tiles, fourth], 8, 0, [meld], fourth), ordinary('tong-7-3'));
    game.players[0] = {
      ...game.players[0]!,
      buGangDrawProvenance: [{ targetMeldId: meld.id, tileId: fourth.id }],
    };
    const action = decideV12Discard(game).action;
    expect(action).toEqual({ type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: meld.id });
    const after = resolve(game, action);
    expect(getAvailableSelfDrawHu(after, 0)?.evaluation.softFlowerItems).toEqual(
      expect.arrayContaining([
        { kind: 'exposed-kong', count: 1 },
        { kind: 'wind-triplet', count: 1 },
      ]),
    );
  });

  it('submits ming-gang unchanged when another seat has a higher-priority hu', () => {
    const game = reaction('111/12345/123/11');
    const opponent = hand('23/789/789/22233');
    const source = turn([ordinary('wan-1-4')]);
    const discard = source.players[0]!.hand[0]!;
    const before: GameState = {
      ...game,
      players: [
        source.players[0]!,
        game.players[1]!,
        { ...game.players[2]!, hand: opponent },
        game.players[3]!,
      ],
      wall: game.wall.filter((t) => !opponent.some((h) => h.id === t.id)),
      lastDiscard: undefined,
      reactionWindow: undefined,
      turnStage: 'waiting-for-discard',
      currentPlayerIndex: 0,
      pendingAction: source.pendingAction,
    };
    const offered = apply(before, { type: 'DISCARD_TILE', tileId: discard.id });
    expect(ownResponses(offered, 2)).toContain('hu');
    const submit = decideV12Reaction(offered, 1).action;
    expect(submit).toMatchObject({ type: 'SUBMIT_REACTION', responseType: 'ming-gang' });
    const pending = apply(offered, submit);
    expect(pending.reactionWindow?.responses.at(-1)?.type).toBe('ming-gang');
    const won = resolve(pending, { type: 'SUBMIT_REACTION', playerIndex: 2, responseType: 'hu' });
    expect(won.result).toMatchObject({
      type: 'win',
      source: 'discard',
      winners: [{ playerIndex: 2 }],
    });
    expect(won.players[1]!.melds).toEqual([]);
    expect(won.wall).toEqual(offered.wall);
  });

  it('takes the special hu instead of a fourth three-pure ming-gang', () => {
    const melds: Meld[] = [4, 5, 6].map((rank, i) => ({
      id: `open-${i}`,
      type: 'peng',
      tiles: [1, 2, 3].map((copy) => ordinary(`wan-${rank}-${copy}`)),
      claimedTileId: ordinary(`wan-${rank}-1`).id,
      fromPlayerIndex: [0, 2, 3][i]!,
    }));
    const held = turn(hand('1119///'), 60, 1, melds);
    const source = turn([ordinary('wan-1-4')]);
    const offered = apply(
      {
        ...held,
        players: [source.players[0]!, ...held.players.slice(1)],
        wall: held.wall.filter((t) => t.id !== 'wan-1-4'),
        currentPlayerIndex: 0,
        pendingAction: source.pendingAction,
        selfDrawProvenance: undefined,
      },
      { type: 'DISCARD_TILE', tileId: 'wan-1-4' },
    );
    const { after } = assertClaim(offered, 'hu');
    expect(after.wall).toEqual(offered.wall);
    expect(after.pendingScoringEvents).toMatchObject([
      { type: 'hu-resolved', packageKind: 'three-pure' },
    ]);
  });
});
