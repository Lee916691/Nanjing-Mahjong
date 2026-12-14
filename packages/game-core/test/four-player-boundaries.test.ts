import { describe, expect, it } from 'vitest';
import {
  applyAction,
  completeCurrentHand,
  createGame,
  createMatch,
  createNanjingMahjongDeck,
  getAvailableSelfDrawHu,
  getWinningTileFaces,
  settlePendingScoringEvents,
  type GameState,
  type Meld,
  type OrdinaryHandTile,
  type ReactionResponseType,
} from '../src/index.js';

const deck = createNanjingMahjongDeck();
function tile(id: string) {
  const t = deck.find((t) => t.id === id);
  if (!t || t.category === 'flower') throw Error(id);
  return t;
}
function suit(ranks: string, family = 'wan') {
  return [...ranks].map((r, i) => tile(`${family}-${r}-${ranks.slice(0, i).split(r).length}`));
}
function melds(faces: string[], type: 'peng' | 'ming-gang' = 'peng', locked = false): Meld[] {
  return faces.map((face, i) => ({
    type,
    id: `meld-${i + 1}`,
    tiles: [1, 2, 3, ...(type === 'peng' ? [] : [4])].map((n) => tile(`${face}-${n}`)),
    fromPlayerIndex: locked ? 0 : [0, 2, 3][i]!,
    claimedTileId: tile(`${face}-1`).id,
  }));
}
function setup(
  hand: OrdinaryHandTile[],
  target: OrdinaryHandTile,
  groups: Meld[] = [],
  active = false,
): GameState {
  const s = createGame();
  return {
    ...s,
    nextMeldSequence: groups.length + 1,
    phase: 'playing',
    turnStage: 'waiting-for-discard',
    pendingAction: { type: 'discard', playerIndex: 0, seat: 'east' },
    wall: [tile('tiao-8-4')],
    players: s.players.map((p, i) =>
      i === 1 ? { ...p, hand, melds: groups } : i === 0 ? { ...p, hand: [target] } : p,
    ),
    threeMouthState: s.threeMouthState.map((p, i) =>
      i !== 1 ? p : active ? { status: 'active', payerPlayerIndex: 0 } : { status: 'invalid' },
    ),
  };
}
function discard(s: GameState) {
  return applyAction(s, { type: 'DISCARD_TILE', tileId: s.players[0]!.hand[0]!.id });
}
function resolve(
  s: GameState,
  first: ReactionResponseType = 'hu',
  second: ReactionResponseType = 'pass',
) {
  for (const playerIndex of [1, 2, 3]) {
    const next = applyAction(s, {
      type: 'SUBMIT_REACTION',
      playerIndex,
      responseType: playerIndex === 1 ? first : playerIndex === 2 ? second : 'pass',
    });
    expect(next).not.toBe(s);
    s = next;
  }
  return applyAction(s, { type: 'RESOLVE_REACTION_WINDOW' });
}
function match(currentHand: GameState) {
  return {
    ...createMatch(),
    status: 'playing' as const,
    currentHandStatus: 'playing' as const,
    currentHand,
    effectiveDealerTurn: 16,
    isFinalDealerTurn: true,
  };
}
function hu(s: GameState) {
  const ended = resolve(discard(s));
  const event = ended.pendingScoringEvents.at(-1);
  if (event?.type !== 'hu-resolved') throw Error('expected hu');
  completeCurrentHand(match(ended));
  return event;
}
function declare(s: GameState) {
  const p = s.players[1]!;
  const winningTileFaces = getWinningTileFaces({ concealedTiles: p.hand, melds: p.melds })!;
  expect(winningTileFaces.length).toBeGreaterThan(0);
  s.diHuDeclarations = { status: 'closed', declarations: [{ playerIndex: 1, winningTileFaces }] };
}
function winds(s: GameState) {
  s.specialDiscardTracking = {
    followDiscard: null,
    windSequences: s.specialDiscardTracking.windSequences.map((seq, i) =>
      i === 0 ? { ...seq, winds: ['east', 'south', 'west'] } : seq,
    ),
  };
  return s;
}
const north = tile('wind-north-4');
describe('four-player V1.0.17', () => {
  it.each([0, 3, 4])(
    'selects all-pungs over the first sequence split with %i hard flowers',
    (n) => {
      const s = setup(suit('1112223334'), tile('wan-4-2'), melds(['tong-9']));
      s.players[1] = {
        ...s.players[1]!,
        flowers: deck.filter((t) => t.category === 'flower').slice(0, n),
      };
      const event = hu(s);
      expect(event.evaluation.patterns).toContain('all-pungs');
      if (n === 4) expect(event.transfers[0]?.amount).toBe(100);
    },
  );
  it.each([
    ['11223344556677', 'seven-pairs'],
    ['11122233344455', 'all-pungs'],
    ['11112233445566', 'seven-pairs'],
    ['11122334455661', 'dragon-seven-pairs'],
  ])('chooses %s as %s', (shape, pattern) => {
    const hand = suit(shape!);
    const target = hand.pop()!;
    expect(hu(setup(hand, target)).evaluation.patterns).toContain(pattern);
  });
  it('selects seven pairs across three suits', () => {
    expect(
      hu(
        setup(
          [...suit('112233'), ...suit('778899', 'tiao'), ...suit('3', 'tong')],
          tile('tong-3-2'),
        ),
      ).evaluation.patterns,
    ).toContain('seven-pairs');
  });
  it.each([
    ['1223333444556', '6', 3],
    ['4556667777889', '4', 4],
  ] as const)(
    'denies a disputed single-wait flower regardless of split order: %s',
    (hand, win, pair) => {
      const s = setup(suit(hand), tile(`wan-${win}-2`));
      expect(getWinningTileFaces({ concealedTiles: s.players[1]!.hand, melds: [] })).toEqual([
        { category: 'number', suit: 'wan', rank: Number(win) },
      ]);
      const event = hu(s);
      expect(event.evaluation.structure).toMatchObject({ pair: { rank: pair } });
      expect(event.evaluation.softFlowerItems).toEqual([]);
      expect(event.evaluation.softFlowerCount).toBe(0);
      expect(event.transfers[0]?.amount).toBe(180);
    },
  );
  it.each([
    ['1112222333347', 'wan-7-2', 'single-wait'],
    ['1112223333566', 'wan-4-1', 'closed-wait'],
    ['1112223334489', 'wan-7-1', 'edge-wait'],
  ] as const)('keeps one undisputed wait flower across multiple splits: %s', (hand, win, kind) => {
    const event = hu(setup(suit(hand), tile(win)));
    expect(event.evaluation.softFlowerItems).toEqual([{ kind, count: 1 }]);
    expect(event.evaluation.softFlowerCount).toBe(1);
    expect(event.transfers[0]?.amount).toBe(185);
  });
  it('keeps the original kong payer until a pending fourth wind is confirmed', () => {
    const s = winds(setup([tile('wind-north-1'), tile('wind-north-2'), tile('wan-7-1')], north));
    const m = { ...melds(['tong-9'], 'ming-gang')[0]!, fromPlayerIndex: 2 };
    s.players[0] = { ...s.players[0]!, melds: [m] };
    s.gangPackage = {
      status: 'active',
      payerPlayerIndex: 2,
      beneficiaryPlayerIndex: 0,
      source: 'ming-gang',
      establishedByMeldId: m.id,
    };
    const open = discard({ ...s, nextMeldSequence: 2 });
    expect(open.gangPackage).toEqual({ status: 'none' });
    expect(open.pendingScoringEvents).toEqual([]);
    const end = resolve(structuredClone(open), 'peng');
    expect(settlePendingScoringEvents(match(end)).cumulativeScores).toEqual([
      1030, 1000, 970, 1000,
    ]);
  });
  it('does not pay or continue turn 16 on a fourth wind won by a small hand', () => {
    const s = winds(
      setup(
        [...suit('123456'), ...suit('123', 'tiao'), ...suit('123', 'tong'), tile('wind-north-1')],
        north,
      ),
    );
    s.players[1] = {
      ...s.players[1]!,
      flowers: deck.filter((t) => t.category === 'flower').slice(0, 1),
    };
    const open = discard(s);
    expect(open.pendingScoringEvents).toEqual([]);
    expect(open.handProgressFacts.fourWindsGatheredCount).toBe(0);
    const end = resolve(JSON.parse(JSON.stringify(open)));
    expect(completeCurrentHand(match(end)).status).toBe('completed');
    expect(end.pendingScoringEvents).toHaveLength(1);
    const pass = resolve(structuredClone(open), 'pass');
    expect(pass.handProgressFacts.fourWindsGatheredCount).toBe(1);
    expect(settlePendingScoringEvents(match(pass)).cumulativeScores).toEqual([1030, 990, 990, 990]);
  });
  it.each(['peng', 'ming-gang'] as const)('confirms winds once on %s', (claim) => {
    const s = winds(
      setup(
        [1, 2, 3].map((n) => tile(`wind-north-${n}`)),
        north,
      ),
    );
    const end = resolve(discard(s), claim);
    expect(end.handProgressFacts.fourWindsGatheredCount).toBe(1);
    expect(end.pendingScoringEvents[0]).toMatchObject({ source: 'four-winds-gathered' });
    expect(end.players[1]?.melds[0]?.type).toBe(claim);
  });
  it.each(['follow', 'identical'])('cancels %s on a double win by sequence', (kind) => {
    const s = setup(
      [...suit('12'), ...suit('123456', 'tiao'), ...suit('123', 'tong'), ...suit('99')],
      tile('wan-3-4'),
    );
    s.players[2] = {
      ...s.players[2]!,
      hand: [
        'wan-1-2',
        'wan-2-2',
        'tiao-1-2',
        'tiao-2-2',
        'tiao-3-2',
        'tiao-4-2',
        'tiao-5-2',
        'tiao-6-2',
        'tong-1-2',
        'tong-2-2',
        'tong-3-2',
        'tong-9-1',
        'tong-9-2',
      ].map(tile),
    };
    if (kind === 'follow')
      s.specialDiscardTracking = {
        ...s.specialDiscardTracking,
        followDiscard: {
          initiatorPlayerIndex: 1,
          expectedPlayerIndex: 0,
          followerCount: 2,
          tileFace: { category: 'number', suit: 'wan', rank: 3 },
        },
      };
    else s.players[0] = { ...s.players[0]!, discardPile: suit('333').map((tile) => ({ tile })) };
    const open = discard(s);
    expect(open.pendingScoringEvents).toEqual([]);
    const end = resolve(open, 'hu', 'hu');
    expect(end.pendingScoringEvents.map((e) => e.type)).toEqual(['hu-resolved', 'hu-resolved']);
    expect(end.handProgressFacts).toMatchObject({
      followDiscardPenaltyCount: 0,
      fourIdenticalDiscardsPenaltyCount: 0,
    });
    expect(resolve(open, 'pass').pendingScoringEvents).toHaveLength(1);
  });
  it.each(['1119', '1112', '1223'])('keeps di-hu for three-mouth special %s', (shape) => {
    const s = setup(
      suit(shape),
      tile(shape === '1223' ? 'wan-2-4' : 'wan-1-4'),
      melds(['wind-east', 'tong-9', 'tiao-9'], 'ming-gang', true),
      true,
    );
    declare(s);
    s.wall = [];
    const event = hu(s);
    expect(event.threeMouthResolution).toBeDefined();
    expect(event.evaluation.patterns).toContain('di-hu');
  });
  it('keeps di-hu on the last self-drawn fourth copy, even outside the wait', () => {
    const s = setup(
      suit('1119'),
      tile('wan-1-4'),
      melds(['wind-east', 'tong-9', 'tiao-9'], 'ming-gang', true),
      true,
    );
    declare(s);
    s.players[0] = { ...s.players[0]!, hand: [] };
    s.currentPlayerIndex = 1;
    s.pendingAction = { playerIndex: 1, seat: 'south', type: 'draw' };
    s.turnStage = 'waiting-for-draw';
    s.wall = [tile('wan-1-4')];
    const drawn = applyAction(s, { type: 'DRAW_TILE' });
    expect(getAvailableSelfDrawHu(drawn, 1)?.evaluation.patterns).toEqual(
      expect.arrayContaining(['global-single-wait', 'di-hu']),
    );
  });
  it('allows di-hu plus three-pure on last discard outside original wait', () => {
    const s = setup(suit('5578'), tile('wan-5-4'), melds(['wan-1', 'wan-2', 'wan-3'], 'ming-gang'));
    declare(s);
    s.wall = [];
    const event = hu(s);
    expect(event.packageKind).toBe('three-pure');
    expect(event.evaluation.patterns).toContain('di-hu');
  });
  it.each([true, false])('wind three-pure is not automatic on a natural pair (wind=%s)', (wind) => {
    const s = setup(
      [...suit('123'), tile(wind ? 'wind-north-1' : 'wan-7-1')],
      wind ? north : tile('wan-7-2'),
      melds(['wind-east', 'wind-south', 'wind-west']),
    );
    const event = hu(s);
    expect(event.packageKind).toBeUndefined();
    expect(event.evaluation.patterns).toEqual(['mixed-one-suit', 'no-flower']);
    expect(event.transfers).toHaveLength(1);
  });
});
